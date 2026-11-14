import type { Currency } from '../money/money';
import { addQuantities } from '../quantity/precision';
import { addMonths, zonedDayKey } from '../time/zoned';
import type { UsageCost } from './cost';

/**
 * An item's usage and cost per month (D-136 Part B, D-195): `usageMonths/{itemId}_{YYYY-MM}`,
 * one per item and month in the company's time zone, written whole by the stock transaction that
 * already reads it. Pure helpers here; the server and the backfill both use them, so the two can
 * never disagree.
 */

/** The month and day a movement's usage counts in, in the company's zone ("YYYY-MM", "DD"). */
export function usageMonthKey(atMs: number, timeZone: string): string {
  return zonedDayKey(atMs, timeZone).slice(0, 7);
}

export function usageDayKey(atMs: number, timeZone: string): string {
  return zonedDayKey(atMs, timeZone).slice(8, 10);
}

export function usageMonthId(itemId: string, month: string): string {
  return `${itemId}_${month}`;
}

/** The `count` months ending with `month`, oldest first ("2026-11", 12 → "2025-12" … "2026-11"). */
export function lastMonths(month: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    addMonths(`${month}-01`, i - count + 1).slice(0, 7),
  );
}

/** One day's figures inside a month. */
export interface UsageDay {
  used: number;
  usedCostMinor: number;
}

/** A month document's fields, without `updatedAt` (the writer adds the server time). */
export interface UsageMonthFields {
  itemId: string;
  month: string;
  /** The currency of the month's first priced or unpriced write; a month never mixes two (Q4). */
  currency: Currency;
  /** The item's unit at the month's first write. */
  unit: string;
  /** The item's unit changed during the month: its units can't be added (costs still can). */
  mixedUnits: boolean;
  used: number;
  received: number;
  usedCostMinor: number;
  receivedCostMinor: number;
  /** Units used with no cost, or a cost in another currency than the month's. */
  usedUnpriced: number;
  days: Record<string, UsageDay>;
}

/** What one movement (or correction) adds to its month. */
export interface UsageMonthInput {
  itemId: string;
  month: string;
  day: string;
  unit: string;
  /** The cost's currency when priced; else the company's currency now (used only to create). */
  currency: Currency;
  used: number;
  received: number;
  /** Null: no unit cost then (or an overflow): the units count as unpriced. */
  cost: UsageCost | null;
}

// Quantities in month totals are added at 3 decimals: every item's quantity fits it, whatever
// precision the item had when, so an item whose precision changed still adds exactly.
const add = (a: number, b: number) => addQuantities(a, b, 3);

/**
 * The month after one more movement. Priced only when the movement has a cost **and** it is in
 * the month's currency; otherwise its units count as unpriced and no money is added (Q4: amounts
 * in two currencies are never summed).
 */
export function nextUsageMonth(
  existing: UsageMonthFields | null,
  input: UsageMonthInput,
): UsageMonthFields {
  const base: UsageMonthFields = existing ?? {
    itemId: input.itemId,
    month: input.month,
    currency: input.currency,
    unit: input.unit,
    mixedUnits: false,
    used: 0,
    received: 0,
    usedCostMinor: 0,
    receivedCostMinor: 0,
    usedUnpriced: 0,
    days: {},
  };
  const priced = input.cost !== null && input.currency === base.currency;
  const usedCost = priced ? (input.cost?.usedCostMinor ?? 0) : 0;
  const receivedCost = priced ? (input.cost?.receivedCostMinor ?? 0) : 0;
  const day = base.days[input.day] ?? { used: 0, usedCostMinor: 0 };
  return {
    ...base,
    mixedUnits: base.mixedUnits || input.unit !== base.unit,
    used: add(base.used, input.used),
    received: add(base.received, input.received),
    usedCostMinor: base.usedCostMinor + usedCost,
    receivedCostMinor: base.receivedCostMinor + receivedCost,
    usedUnpriced: add(base.usedUnpriced, priced ? 0 : input.used),
    days: {
      ...base.days,
      [input.day]: { used: add(day.used, input.used), usedCostMinor: day.usedCostMinor + usedCost },
    },
  };
}
