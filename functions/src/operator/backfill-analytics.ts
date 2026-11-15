import {
  companyDocSchema,
  isCompanyId,
  itemCostHistoryDocSchema,
  planItemAnalytics,
  stockMovementDocSchema,
  type BackfillCostEntry,
  type BackfillMovement,
  type CompanyId,
  type PlannedMovementCost,
  type UsageMonthFields,
} from '@pilotbin/shared';
import { Timestamp, type DocumentReference, type WriteBatch } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { jobCompanyCollection, jobCompanyDoc, jobCompanyIds } from '../core/repo';
import { checkTarget, confirmProject, Refusal, type Target } from './guards';

/**
 * The analytics backfill (D-195 commit 3, design/unit-cost-and-analytics.md §15):
 *
 *   pnpm backfill-analytics --project <id> [--company <cid>] [--apply]
 *
 * Rebuilds `movementCosts` and `usageMonths` from every movement that has usage and the item's
 * cost history, with the stock writers' own functions (`planItemAnalytics`). A dry run unless
 * `--apply`; then it writes only what differs, so a second run writes nothing.
 *
 * - **Cost documents** are facts about past movements: written in batches.
 * - **Months** are written in one transaction per item that first checks the item's `updatedAt`
 *   is what it was when the movements were read. A stock change meanwhile ("changed meanwhile")
 *   leaves that item's months as the live path wrote them: run the command again.
 * - **Prints counts only:** never an amount, an item, a name or a note.
 * - Dev and production by name; production's `--apply` asks for the project's name first.
 */

export const ANALYTICS_BACKFILL_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

const USAGE = 'Usage: pnpm backfill-analytics --project <id> [--company <cid>] [--apply]';

/** Writes per batch, well under Firestore's limit. */
const BATCH_SIZE = 400;

export interface BackfillAnalyticsIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  connect: (target: Target) => void;
  identity: (target: Target) => Promise<string>;
}

interface Args {
  project: string | undefined;
  companyId: CompanyId | undefined;
  apply: boolean;
}

export function parseBackfillArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const args: Args = { project: undefined, companyId: undefined, apply: false };
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply') {
      if (args.apply) throw new Refusal(USAGE);
      args.apply = true;
      continue;
    }
    const value = rest.shift();
    if (value === undefined) throw new Refusal(USAGE);
    if (flag === '--project' && args.project === undefined) args.project = value;
    else if (flag === '--company' && args.companyId === undefined) {
      if (!isCompanyId(value)) {
        throw new Refusal('--company needs a company ID (32 lowercase hex characters).');
      }
      args.companyId = value;
    } else throw new Refusal(USAGE);
  }
  return args;
}

export interface CompanyTotals {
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

const emptyTotals = (): CompanyTotals => ({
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

async function commitInBatches(writes: Array<(batch: WriteBatch) => void>): Promise<void> {
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = db().batch();
    for (const write of writes.slice(i, i + BATCH_SIZE)) write(batch);
    await batch.commit();
  }
}

async function backfillItem(
  companyId: CompanyId,
  itemId: string,
  company: { timezone: string; currency: BackfillCostEntry['currency'] },
  apply: boolean,
  totals: CompanyTotals,
): Promise<void> {
  const itemRef = jobCompanyCollection(companyId, 'items').doc(itemId);
  const startedAt = millis((await itemRef.get()).get('updatedAt'));

  const movements: BackfillMovement[] = [];
  const movementSnap = await jobCompanyCollection(companyId, 'stockMovements')
    .where('itemId', '==', itemId)
    .get();
  for (const doc of movementSnap.docs) {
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
  const historySnap = await jobCompanyCollection(companyId, 'itemCosts')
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

  const plan = planItemAnalytics(itemId, movements, history, company.timezone, company.currency);
  totals.priced += plan.priced;
  totals.unpriced += plan.unpriced;

  // Cost documents: write what differs, delete what the plan doesn't have.
  const costsCollection = jobCompanyCollection(companyId, 'movementCosts');
  const storedCosts = await costsCollection.where('itemId', '==', itemId).get();
  const costWrites: Array<(batch: WriteBatch) => void> = [];
  const seen = new Set<string>();
  for (const doc of storedCosts.docs) {
    seen.add(doc.id);
    const planned = plan.costs.get(doc.id);
    if (planned === undefined) {
      totals.costsDelete += 1;
      costWrites.push((batch) => batch.delete(doc.ref));
    } else if (canonical(storedCost(doc.data())) === canonical(planned)) {
      totals.costsSame += 1;
    } else {
      totals.costsWrite += 1;
      costWrites.push((batch) => batch.set(doc.ref, costDoc(planned)));
    }
  }
  for (const [movementId, planned] of plan.costs) {
    if (seen.has(movementId)) continue;
    totals.costsWrite += 1;
    costWrites.push((batch) => batch.set(costsCollection.doc(movementId), costDoc(planned)));
  }

  // Months: compared now, written in a transaction that checks the item didn't change.
  const monthsCollection = jobCompanyCollection(companyId, 'usageMonths');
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
  await commitInBatches(costWrites);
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

function summary(totals: CompanyTotals, apply: boolean): string {
  const verb = apply ? 'wrote' : 'would write';
  const del = apply ? 'deleted' : 'would delete';
  return [
    `${String(totals.items)} items`,
    `changes with usage: ${String(totals.priced)} priced, ${String(totals.unpriced)} unpriced`,
    `cost documents: ${verb} ${String(totals.costsWrite)}, ${del} ${String(totals.costsDelete)}, unchanged ${String(totals.costsSame)}`,
    `months: ${verb} ${String(totals.monthsWrite)}, ${del} ${String(totals.monthsDelete)}, unchanged ${String(totals.monthsSame)}`,
    `unreadable ${String(totals.unreadable)}`,
    `changed meanwhile ${String(totals.changedMeanwhile)}`,
  ].join('; ');
}

export async function runBackfillAnalytics(
  argv: readonly string[],
  io: BackfillAnalyticsIo,
): Promise<number> {
  try {
    const args = parseBackfillArgs(argv);
    const target = checkTarget(args.project, io.env, ANALYTICS_BACKFILL_PROJECTS);
    io.print(
      `backfill-analytics ${args.apply ? 'apply' : 'dry run'} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}${args.apply ? '' : ' (pass --apply to write)'}`,
    );
    if (args.apply && target.mode === 'cloud') {
      if (!io.isTty) throw new Refusal('Refusing: --apply needs an interactive terminal.');
      if (!(await confirmProject(target, io.prompt))) {
        io.print('Not confirmed. Nothing was written.');
        return 1;
      }
    }
    io.connect(target);
    if (target.mode === 'cloud') io.print(`Running as ${await io.identity(target)}`);

    const companyIds = args.companyId === undefined ? await jobCompanyIds() : [args.companyId];
    const all = emptyTotals();
    let skipped = 0;
    for (const companyId of companyIds) {
      const parsed = companyDocSchema.safeParse((await jobCompanyDoc(companyId).get()).data());
      if (!parsed.success || parsed.data.status === 'deletion_pending') {
        skipped += 1;
        io.print(
          `company ${companyId}: skipped (${parsed.success ? 'being deleted' : 'not found or unreadable'})`,
        );
        continue;
      }
      const company = {
        timezone: parsed.data.timezone,
        currency: parsed.data.settings.currency ?? 'USD',
      };
      const totals = emptyTotals();
      const items = await jobCompanyCollection(companyId, 'items').select().get();
      for (const item of items.docs) {
        totals.items += 1;
        await backfillItem(companyId, item.id, company, args.apply, totals);
      }
      io.print(`company ${companyId}: ${summary(totals, args.apply)}`);
      for (const key of Object.keys(all) as Array<keyof CompanyTotals>) all[key] += totals[key];
    }
    io.print(
      `done: ${String(companyIds.length - skipped)} companies (${String(skipped)} skipped); ${summary(all, args.apply)}`,
    );
    return all.changedMeanwhile > 0 || all.unreadable > 0 ? 2 : 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. What was written stays; run the same command again (it writes only what differs).`,
    );
    return 1;
  }
}
