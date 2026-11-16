import { addDays, addMonths, type UsageMonthDoc } from '@pilotbin/shared';

/**
 * Material costs over a date range (D-195, owner 2026-11-16): Last 30 days, This month, This year,
 * Last year, or Custom. Days are "YYYY-MM-DD" in the company's zone, both ends included. Pure: the
 * cards read month documents and sums, and these turn them into bars, totals and top items.
 */

export type RangeKind = 'last30' | 'thisMonth' | 'thisYear' | 'lastYear' | 'custom';
export const RANGE_KINDS: readonly RangeKind[] = [
  'last30',
  'thisMonth',
  'thisYear',
  'lastYear',
  'custom',
];
export const DEFAULT_RANGE: RangeKind = 'thisMonth';

export interface DayRange {
  from: string;
  to: string;
}
export interface RangeChoice {
  kind: RangeKind;
  /** Custom only. */
  custom?: DayRange;
}

/** Up to this many days the bars are days; beyond, months. */
export const DAILY_MAX_DAYS = 62;
/** Up to this many calendar months the page reads the month documents (exact top items). */
export const DOCS_MAX_MONTHS = 3;
/** A custom range is at most this long. */
export const CUSTOM_MAX_DAYS = 731;

const DAY_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Days from `from` to `to`, both included. */
export function daysIn(range: DayRange): number {
  return (
    Math.round(
      (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000,
    ) + 1
  );
}

/** The days a choice covers, given today (in the company's zone). */
export function resolveRange(choice: RangeChoice, today: string): DayRange {
  const year = today.slice(0, 4);
  switch (choice.kind) {
    case 'last30':
      return { from: addDays(today, -29), to: today };
    case 'thisMonth':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'thisYear':
      return { from: `${year}-01-01`, to: today };
    case 'lastYear': {
      const last = String(Number(year) - 1).padStart(4, '0');
      return { from: `${last}-01-01`, to: `${last}-12-31` };
    }
    case 'custom':
      return choice.custom ?? { from: `${today.slice(0, 7)}-01`, to: today };
  }
}

/** The same number of days just before (the "% vs" pill's period). */
export function previousRange(range: DayRange): DayRange {
  const length = daysIn(range);
  return { from: addDays(range.from, -length), to: addDays(range.from, -1) };
}

/** Why a custom range can't be used, or null. */
export function customProblem(range: DayRange, today: string): string | null {
  if (!DAY_KEY.test(range.from) || !DAY_KEY.test(range.to)) return 'Choose both dates.';
  if (range.from > range.to) return 'The start date must be on or before the end date.';
  if (range.to > today) return 'The end date can’t be after today.';
  if (daysIn(range) > CUSTOM_MAX_DAYS) return 'Choose at most two years.';
  return null;
}

export type Granularity = 'day' | 'month';
export const granularityOf = (range: DayRange): Granularity =>
  daysIn(range) <= DAILY_MAX_DAYS ? 'day' : 'month';

/** Every "YYYY-MM" the range touches, oldest first. */
export function monthsOf(range: DayRange): string[] {
  const out: string[] = [];
  for (
    let m = `${range.from.slice(0, 7)}-01`;
    m.slice(0, 7) <= range.to.slice(0, 7);
    m = addMonths(m, 1)
  ) {
    out.push(m.slice(0, 7));
  }
  return out;
}

/** Every day of the range, oldest first. */
export function daysOf(range: DayRange): string[] {
  const out: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** A month wholly inside the range (its sum() can stand for it). */
export function wholeMonth(month: string, range: DayRange): boolean {
  const first = `${month}-01`;
  const last = addDays(addMonths(first, 1), -1);
  return range.from <= first && last <= range.to;
}

export interface Bar {
  /** "YYYY-MM-DD" or "YYYY-MM". */
  key: string;
  totalMinor: number;
}

/** One item's figures over the range, from its month documents. */
export interface ItemRange {
  itemId: string;
  usedCostMinor: number;
  used: number;
  unit: string;
  /** The unit differed between months, or changed within one. */
  mixedUnits: boolean;
  /** Units used without a cost (from the months that had any). */
  unpriced: boolean;
}

/**
 * What the month documents say about the range: each day's cost, and each item's. A month's day
 * figures are summed only for the days inside the range.
 */
export function fromMonthDocs(
  docs: readonly UsageMonthDoc[],
  range: DayRange,
): { days: Map<string, number>; items: ItemRange[] } {
  const days = new Map<string, number>();
  const items = new Map<string, ItemRange>();
  for (const doc of docs) {
    let cost = 0;
    let used = 0;
    for (const [day, figures] of Object.entries(doc.days)) {
      const key = `${doc.month}-${day}`;
      if (key < range.from || key > range.to) continue;
      days.set(key, (days.get(key) ?? 0) + figures.usedCostMinor);
      cost += figures.usedCostMinor;
      used += figures.used;
    }
    if (used === 0 && cost === 0) continue;
    const was = items.get(doc.itemId);
    items.set(doc.itemId, {
      itemId: doc.itemId,
      usedCostMinor: (was?.usedCostMinor ?? 0) + cost,
      used: Math.round(((was?.used ?? 0) + used) * 1000) / 1000,
      unit: was?.unit ?? doc.unit,
      mixedUnits:
        (was?.mixedUnits ?? false) ||
        doc.mixedUnits ||
        (was !== undefined && was.unit !== doc.unit),
      unpriced: (was?.unpriced ?? false) || doc.usedUnpriced > 0,
    });
  }
  return { days, items: [...items.values()] };
}

/** Items by cost, most first (ties by ID, so the order is stable). */
export function byCost(items: readonly ItemRange[]): ItemRange[] {
  return items
    .filter((i) => i.usedCostMinor > 0)
    .sort((a, b) => b.usedCostMinor - a.usedCostMinor || (a.itemId < b.itemId ? -1 : 1));
}
