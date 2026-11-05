import {
  companyDocSchema,
  currencyOf,
  hasCapability,
  ITEM_COST_HISTORY_MAX,
  itemCostDocSchema,
  itemCostHistoryId,
  type ItemCostDoc,
} from '@pilotbin/shared';
import type { Timestamp, Transaction } from 'firebase-admin/firestore';

import type { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyRef } from '../repo/item-repo';
import { itemCostHistoryRef, itemCostRef } from '../repo/item-cost-repo';

/**
 * Unit costs (D-136 §2, §3): written by createItem and updateItem in the item's own transaction,
 * never on their own. Managers only, whatever the switches say: anyone else sending a cost is
 * refused before anything is read or written.
 */
export function assertMayWriteCost(context: CompanyContext, unitCost: number | null | undefined) {
  if (unitCost === undefined) return;
  if (!hasCapability(context.role, 'manage_item_costs')) {
    throw new AppError('PERMISSION_DENIED', 'cost_managers_only');
  }
}

export interface CostState {
  current: ItemCostDoc | null;
  /** History entries so far; the next one is numbered entries + 1. */
  entries: number;
  currency: ReturnType<typeof currencyOf>;
}

/** What a cost write needs to know, read before any write: the cost, its history size, currency. */
export async function readCostState(
  tx: Transaction,
  context: CompanyContext,
  itemId: string,
): Promise<CostState> {
  const company = companyDocSchema.safeParse((await tx.get(companyRef(context))).data());
  if (!company.success) throw new AppError('INTERNAL', 'company_unreadable');
  const snapshot = await tx.get(itemCostRef(context, itemId));
  let current: ItemCostDoc | null = null;
  if (snapshot.exists) {
    const parsed = itemCostDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'item_cost_unreadable');
    current = parsed.data;
  }
  // One billed read per 1,000 entries; there are at most 500.
  const entries = (await tx.get(itemCostHistoryRef(context, itemId).count())).data().count;
  return { current, entries, currency: currencyOf(company.data.settings) };
}

export type CostChange = 'added' | 'changed' | 'removed';

/** Whether `next` changes the stored cost, and how. */
export function costChange(state: CostState, next: number | null): CostChange | null {
  const stored = state.current?.unitCostMinor ?? null;
  if (next === stored) return null;
  if (stored === null) return 'added';
  return next === null ? 'removed' : 'changed';
}

/**
 * Writes the cost (or deletes it), appends a history entry and the audit entry, which says only
 * whether a cost was added, changed or removed, never an amount (as the order link, D-097).
 * Refused at the 500th change (COST_HISTORY_FULL): the history is never trimmed.
 */
export function writeCost(
  tx: Transaction,
  context: CompanyContext,
  write: {
    itemId: string;
    itemName: string;
    state: CostState;
    next: number | null;
    change: CostChange;
    now: Timestamp;
    requestId: string;
    /** Set when an import writes it: Activity then says "by import". Never an amount. */
    jobId?: string;
  },
  deps: { writeAudit: typeof writeAudit },
): void {
  const { itemId, state, next, now } = write;
  if (state.entries >= ITEM_COST_HISTORY_MAX) throw new AppError('COST_HISTORY_FULL');
  const ref = itemCostRef(context, itemId);
  if (next === null) {
    tx.delete(ref);
  } else {
    tx.set(ref, {
      unitCostMinor: next,
      updatedAt: now,
      updatedBy: context.uid,
      version: (state.current?.version ?? 0) + 1,
    } satisfies ItemCostDoc);
  }
  tx.create(itemCostHistoryRef(context, itemId).doc(itemCostHistoryId(state.entries + 1)), {
    unitCostMinor: next,
    currency: state.currency,
    at: now,
    by: context.uid,
  });
  deps.writeAudit(
    tx,
    context,
    {
      action: 'item.cost_changed',
      summary:
        write.change === 'added'
          ? 'Added a unit cost'
          : write.change === 'removed'
            ? 'Removed a unit cost'
            : 'Changed a unit cost',
      targetType: 'item',
      targetId: itemId,
      metadata: {
        name: write.itemName,
        cost: write.change,
        ...(write.jobId === undefined ? {} : { jobId: write.jobId }),
      },
      requestId: write.requestId,
    },
    // An import's entry takes the row's time, as its item and movement do.
    write.jobId === undefined ? {} : { at: now },
  );
}
