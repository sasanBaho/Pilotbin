import {
  itemCostHistoryDocSchema,
  planItemAnalytics,
  stockMovementDocSchema,
  type BackfillCostEntry,
  type BackfillMovement,
  type PlannedMovementCost,
  type UsageMonthFields,
} from '@pilotbin/shared';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { itemMovementDocs } from '../repo/movement-repo';

/**
 * Re-planning one item's usage analytics (D-195): its `movementCosts` and `usageMonths` rebuilt
 * whole from its movements and cost history by `planItemAnalytics`, writing only what differs and
 * deleting what the plan lacks. The backfill command runs it for every item; `updateItem` runs it
 * for one item when a cost is added to an item that had none (the first-cost rule, 2026-11-16, via
 * cost-added.ts), so the changes made without a cost are priced at once. No logging here: the
 * operator bundle imports this module, and scripts/ has no functions logger.
 *
 * Cost documents are written in small transactions of blind writes; the months in one transaction that first checks the
 * item's `updatedAt` is what it was when its movements were read (else "changed meanwhile", and
 * the months are left as the live path wrote them).
 */

/** Writes per batch, well under Firestore's limit. */
const BATCH_SIZE = 400;

export interface ReplanTotals {
  items: number;
  priced: number;
  unpriced: number;
  costsWrite: number;
  costsDelete: number;
  costsSame: number;
  monthsWrite: number;
  monthsDelete: number;
  monthsSame: number;
  unreadable: number;
  changedMeanwhile: number;
}

export const emptyReplanTotals = (): ReplanTotals => ({
  items: 0,
  priced: 0,
  unpriced: 0,
  costsWrite: 0,
  costsDelete: 0,
  costsSame: 0,
  monthsWrite: 0,
  monthsDelete: 0,
  monthsSame: 0,
  unreadable: 0,
  changedMeanwhile: 0,
});

/** JSON with sorted keys, so two documents compare by content, not key order. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`;
}

const millis = (value: unknown): number | null =>
  value instanceof Timestamp ? value.toMillis() : null;

/** A stored cost document in the plan's shape (its time in ms), for comparing. */
function storedCost(data: Record<string, unknown>): Record<string, unknown> {
  const { at, ...rest } = data;
  return { ...rest, atMs: millis(at) };
}

/** A stored month in the plan's shape (without its write time), for comparing. */
function storedMonth(data: Record<string, unknown>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...data };
  delete rest['updatedAt'];
  return rest;
}

function costDoc(planned: PlannedMovementCost) {
  const { atMs, ...rest } = planned;
  return { ...rest, at: Timestamp.fromMillis(atMs) };
}

/** Blind writes (no reads), in chunks well under a commit's limit. */
async function commitInChunks(writes: Array<(tx: Transaction) => void>): Promise<void> {
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    await db().runTransaction(async (tx) => {
      for (const write of writes.slice(i, i + BATCH_SIZE)) write(tx);
      return Promise.resolve();
    });
  }
}

export async function replanItemAnalytics(
  company: DocumentReference,
  itemId: string,
  settings: { timezone: string; currency: BackfillCostEntry['currency'] },
  apply: boolean,
  totals: ReplanTotals,
): Promise<void> {
  const itemRef = company.collection('items').doc(itemId);
  const startedAt = millis((await itemRef.get()).get('updatedAt'));

  const movements: BackfillMovement[] = [];
  for (const doc of await itemMovementDocs(company, itemId)) {
    const parsed = stockMovementDocSchema.safeParse(doc.data());
    if (!parsed.success) {
      totals.unreadable += 1;
      continue;
    }
    const m = parsed.data;
    movements.push({
      id: doc.id,
      unit: m.unit,
      sourceType: m.source.type,
      correctsMovementId: m.correctsMovementId,
      usage:
        m.usage === undefined
          ? undefined
          : { atMs: m.usage.at.toMillis(), used: m.usage.used, received: m.usage.received },
      createdAtMs: m.createdAt.toMillis(),
    });
  }

  const history: BackfillCostEntry[] = [];
  const historySnap = await company
    .collection('itemCosts')
    .doc(itemId)
    .collection('costHistory')
    .get();
  for (const doc of historySnap.docs) {
    const parsed = itemCostHistoryDocSchema.safeParse(doc.data());
    if (!parsed.success) {
      totals.unreadable += 1;
      continue;
    }
    history.push({
      unitCostMinor: parsed.data.unitCostMinor,
      currency: parsed.data.currency,
      atMs: parsed.data.at.toMillis(),
    });
  }

  const plan = planItemAnalytics(itemId, movements, history, settings.timezone, settings.currency);
  totals.priced += plan.priced;
  totals.unpriced += plan.unpriced;

  // Cost documents: write what differs, delete what the plan doesn't have.
  const costsCollection = company.collection('movementCosts');
  const storedCosts = await costsCollection.where('itemId', '==', itemId).get();
  const costWrites: Array<(tx: Transaction) => void> = [];
  const seen = new Set<string>();
  for (const doc of storedCosts.docs) {
    seen.add(doc.id);
    const planned = plan.costs.get(doc.id);
    if (planned === undefined) {
      totals.costsDelete += 1;
      costWrites.push((tx) => tx.delete(doc.ref));
    } else if (canonical(storedCost(doc.data())) === canonical(planned)) {
      totals.costsSame += 1;
    } else {
      totals.costsWrite += 1;
      costWrites.push((tx) => tx.set(doc.ref, costDoc(planned)));
    }
  }
  for (const [movementId, planned] of plan.costs) {
    if (seen.has(movementId)) continue;
    totals.costsWrite += 1;
    costWrites.push((tx) => tx.set(costsCollection.doc(movementId), costDoc(planned)));
  }

  // Months: compared now, written in a transaction that checks the item didn't change.
  const monthsCollection = company.collection('usageMonths');
  const storedMonths = await monthsCollection.where('itemId', '==', itemId).get();
  const monthWrites: Array<{ ref: DocumentReference; data: UsageMonthFields | null }> = [];
  const seenMonths = new Set<string>();
  for (const doc of storedMonths.docs) {
    seenMonths.add(doc.id);
    const planned = plan.months.get(doc.id);
    if (planned === undefined) monthWrites.push({ ref: doc.ref, data: null });
    else if (canonical(storedMonth(doc.data())) !== canonical(planned)) {
      monthWrites.push({ ref: doc.ref, data: planned });
    } else totals.monthsSame += 1;
  }
  for (const [monthId, planned] of plan.months) {
    if (!seenMonths.has(monthId))
      monthWrites.push({ ref: monthsCollection.doc(monthId), data: planned });
  }
  for (const write of monthWrites) {
    if (write.data === null) totals.monthsDelete += 1;
    else totals.monthsWrite += 1;
  }

  if (!apply) return;
  await commitInChunks(costWrites);
  if (monthWrites.length === 0) return;
  const changed = await db().runTransaction(async (tx) => {
    const now = await tx.get(itemRef);
    if (millis(now.get('updatedAt')) !== startedAt) return true;
    const writeTime = Timestamp.now();
    for (const write of monthWrites) {
      if (write.data === null) tx.delete(write.ref);
      else tx.set(write.ref, { ...write.data, updatedAt: writeTime });
    }
    return false;
  });
  if (changed) totals.changedMeanwhile += 1;
}
