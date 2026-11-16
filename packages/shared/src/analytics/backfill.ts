import type { Currency } from '../money/money';
import { addQuantities } from '../quantity/precision';
import { correctionCost, usageCost, type UsageCost } from './cost';
import {
  nextUsageMonth,
  usageDayKey,
  usageMonthId,
  usageMonthKey,
  type UsageMonthFields,
} from './months';

/**
 * The analytics backfill's plan for one item (D-195 commit 3): every cost and month document
 * rebuilt whole from the item's movements and its cost history, with the same functions the
 * stock writers use (`usageCost`, `correctionCost`, `nextUsageMonth`). Pure: the operator command
 * reads, calls this, and writes what differs, so a second run writes nothing.
 *
 * - **Order:** the movements in the order they were written (`createdAt`), as the live path
 *   wrote them, so a month's currency is its first write's.
 * - **Pricing (the first-cost rule, owner 2026-11-16):** a manual change or a delivery at the cost
 *   in force at its usage time (the last history entry at or before it). One made while the item
 *   had no cost (before its first entry, or while the cost was removed) is priced at the next cost
 *   the item got; unpriced only while no later cost exists.
 * - **A correction:** at the unit cost its original was priced at, in its original's month; an
 *   original that isn't in the plan (it predates usage) leaves the correction unpriced.
 * - **Quantities at 3 decimals:** every item's amounts fit, whatever its precision was then, and
 *   the cost of an amount is the same at any precision it fits.
 */

/** A movement as the plan needs it (times in ms). */
export interface BackfillMovement {
  id: string;
  unit: string;
  sourceType: string;
  correctsMovementId?: string | undefined;
  usage?: { atMs: number; used: number; received: number } | undefined;
  createdAtMs: number;
}

/** One cost history entry (times in ms); `unitCostMinor` null: the cost was removed. */
export interface BackfillCostEntry {
  unitCostMinor: number | null;
  currency: Currency;
  atMs: number;
}

/** A `movementCosts` document's fields, its time in ms. */
export interface PlannedMovementCost {
  itemId: string;
  atMs: number;
  unitCostMinor: number | null;
  currency: Currency | null;
  usedCostMinor: number;
  receivedCostMinor: number;
}

export interface ItemAnalyticsPlan {
  costs: Map<string, PlannedMovementCost>;
  months: Map<string, UsageMonthFields>;
  /** Movements with usage that were priced, and those that weren't (for the summary). */
  priced: number;
  unpriced: number;
}

const PRECISION = 3;
const add = (a: number, b: number) => addQuantities(a, b, PRECISION);

/** The entry in force at `atMs`: the last at or before it; null before the first. */
export function costInForce(
  history: readonly BackfillCostEntry[],
  atMs: number,
): BackfillCostEntry | null {
  let found: BackfillCostEntry | null = null;
  for (const entry of history) {
    if (entry.atMs <= atMs && (found === null || entry.atMs >= found.atMs)) found = entry;
  }
  return found;
}

/**
 * The cost a change at `atMs` is priced at: the one in force then, or, when the item had none
 * then, the next cost it got (the first-cost rule). Null while no such cost exists.
 */
export function costFor(
  history: readonly BackfillCostEntry[],
  atMs: number,
): BackfillCostEntry | null {
  const inForce = costInForce(history, atMs);
  if (inForce !== null && inForce.unitCostMinor !== null) return inForce;
  let next: BackfillCostEntry | null = null;
  for (const entry of history) {
    if (entry.atMs > atMs && entry.unitCostMinor !== null) {
      if (next === null || entry.atMs < next.atMs) next = entry;
    }
  }
  return next;
}

export function planItemAnalytics(
  itemId: string,
  movements: readonly BackfillMovement[],
  history: readonly BackfillCostEntry[],
  timeZone: string,
  companyCurrency: Currency,
): ItemAnalyticsPlan {
  const costs = new Map<string, PlannedMovementCost>();
  const months = new Map<string, UsageMonthFields>();
  const usageById = new Map<string, { used: number; received: number }>();
  let priced = 0;
  let unpriced = 0;

  const ordered = [...movements].sort(
    (a, b) => a.createdAtMs - b.createdAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const movement of ordered) {
    const usage = movement.usage;
    if (usage === undefined) continue;
    usageById.set(movement.id, { used: usage.used, received: usage.received });
    if (usage.used === 0 && usage.received === 0) continue;

    let unitCostMinor: number | null = null;
    let currency: Currency = companyCurrency;
    let cost: UsageCost | null = null;
    if (movement.sourceType === 'correction') {
      const original =
        movement.correctsMovementId === undefined
          ? undefined
          : costs.get(movement.correctsMovementId);
      const recorded =
        movement.correctsMovementId === undefined
          ? undefined
          : usageById.get(movement.correctsMovementId);
      if (original?.unitCostMinor != null && original.currency !== null && recorded) {
        currency = original.currency;
        const intended = {
          used: add(recorded.used, usage.used),
          received: add(recorded.received, usage.received),
        };
        cost = correctionCost(recorded, intended, PRECISION, original.unitCostMinor);
        if (cost !== null) unitCostMinor = original.unitCostMinor;
      } else if (original?.currency != null) {
        currency = original.currency;
      }
    } else {
      const entry = costFor(history, usage.atMs);
      if (entry !== null && entry.unitCostMinor !== null) {
        currency = entry.currency;
        cost = usageCost(usage, PRECISION, entry.unitCostMinor);
        if (cost !== null) unitCostMinor = entry.unitCostMinor;
      }
    }
    if (cost === null) unpriced += 1;
    else priced += 1;

    costs.set(movement.id, {
      itemId,
      atMs: usage.atMs,
      unitCostMinor: cost === null ? null : unitCostMinor,
      currency: cost === null ? null : currency,
      usedCostMinor: cost?.usedCostMinor ?? 0,
      receivedCostMinor: cost?.receivedCostMinor ?? 0,
    });

    const month = usageMonthKey(usage.atMs, timeZone);
    const id = usageMonthId(itemId, month);
    months.set(
      id,
      nextUsageMonth(months.get(id) ?? null, {
        itemId,
        month,
        day: usageDayKey(usage.atMs, timeZone),
        unit: movement.unit,
        currency,
        used: usage.used,
        received: usage.received,
        cost,
      }),
    );
  }
  return { costs, months, priced, unpriced };
}
