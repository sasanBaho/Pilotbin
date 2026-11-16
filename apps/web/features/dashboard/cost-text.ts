import { formatMoney, MONEY_LOCALE, type Currency } from '@pilotbin/shared';

import { daysIn, type DayRange, type Granularity, type RangeKind } from './cost-range';

/** The cost cards' words and numbers (D-195; ranges since 2026-11-16). */

export const COST_MESSAGES = {
  title: 'Material costs',
  topTitle: 'Top items by cost',
  chart: 'Chart',
  table: 'Table',
  range: 'Period',
  from: 'From',
  to: 'To',
  apply: 'Show',
  day: 'Day',
  month: 'Month',
  total: 'Total',
  addCosts: 'Add unit costs',
  hideCosts: 'Hide the list',
  empty:
    'No material costs in this period. They show here once stock is used from items that have a unit cost.',
  noneThisPeriod: 'Nothing with a unit cost was used in this period.',
  mixedUnits: 'mixed units',
  showAll: 'Show all 10',
  noName: 'An item that was deleted',
  unpricedHeading: 'Items used in this period without a unit cost',
  seeEvery: 'See every item',
  showMore: 'Show 20 more',
} as const;

export const RANGE_LABELS: Record<RangeKind, string> = {
  last30: 'Last 30 days',
  thisMonth: 'This month',
  thisYear: 'This year',
  lastYear: 'Last year',
  custom: 'Custom…',
};

const dayDate = (key: string) => new Date(`${key.length === 7 ? `${key}-15` : key}T12:00:00Z`);

/** "October", "Oct", "October 2026". */
export function monthName(month: string, style: 'long' | 'short' | 'year' = 'long'): string {
  return new Intl.DateTimeFormat('en-CA', {
    month: style === 'short' ? 'short' : 'long',
    ...(style === 'year' ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(dayDate(month));
}

/** "Mon 16 Nov" / "16 Nov 2026". */
export function dayName(day: string, withYear = false): string {
  return new Intl.DateTimeFormat('en-CA', {
    ...(withYear ? { year: 'numeric' } : { weekday: 'short' }),
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(dayDate(day));
}

/** "1 Nov – 16 Nov 2026" (one date when it is one day). */
export function rangeText(range: DayRange): string {
  return range.from === range.to
    ? dayName(range.from, true)
    : `${dayName(range.from, true)} – ${dayName(range.to, true)}`;
}

/** Money with cents, in the company's currency ("CA$4,210.50"). */
export const money = (minor: number, currency: Currency) => formatMoney(minor, currency);

/**
 * Above a bar, rounded: whole units under 1,000 ("$250"), then one decimal with K or M
 * ("$1.2K", "$3.4M"). Never "-0". The exact amount is in its tooltip, the chart's label and the
 * table.
 */
export function compactMoney(minor: number, currency: Currency): string {
  const units = Math.sign(minor) * Math.round(Math.abs(minor) / 100);
  return new Intl.NumberFormat(MONEY_LOCALE, {
    style: 'currency',
    currency,
    ...(Math.abs(units) < 1000
      ? { maximumFractionDigits: 0, minimumFractionDigits: 0 }
      : { notation: 'compact', maximumFractionDigits: 1 }),
  }).format(units === 0 ? 0 : units);
}

/** The pill: "+12% vs the 16 days before (CA$3,700.00)"; no percentage from zero. */
export function changeText(current: number, previous: DayRange, total: number, currency: Currency) {
  const n = daysIn(previous);
  const was = `vs the ${String(n)} ${n === 1 ? 'day' : 'days'} before (${money(total, currency)})`;
  if (total === 0) return current === 0 ? `No change ${was}` : `New ${was}`;
  const percent = Math.round(((current - total) / total) * 100);
  if (percent === 0) return `Same ${was}`;
  return `${percent > 0 ? '+' : '−'}${String(Math.abs(percent))}% ${was}`;
}

/** "3 of 41 items used in this period have no unit cost, so these totals are partial." */
export function partialText(unpriced: number, changed: number, latestMonth: string | null): string {
  const where = latestMonth === null ? 'in this period' : `in ${monthName(latestMonth, 'year')}`;
  return `${String(unpriced)} of ${String(changed)} items used ${where} ${
    unpriced === 1 ? 'has' : 'have'
  } no unit cost, so these totals are partial.`;
}

/** "1 Nov – 16 Nov 2026 · 38 of 41 priced items", or the latest month's for a long range. */
export function coverageText(title: string, unpriced: number, changed: number): string {
  return `${title} · ${String(changed - unpriced)} of ${String(changed)} priced items`;
}

/** A bar's name: "Mon 16 Nov" or "November 2026". */
export const barName = (key: string, granularity: Granularity) =>
  granularity === 'day' ? dayName(key) : monthName(key, 'year');

/** Under the chart: the rounding, the bar still in progress, the currency. */
export function footnote(inProgress: string | null, granularity: Granularity, currency: Currency) {
  const today =
    inProgress === null
      ? ''
      : granularity === 'day'
        ? ' Today is still in progress.'
        : ` ${monthName(inProgress)} is still in progress.`;
  return `*Amounts above the bars are rounded; hover over one for the exact amount.${today} Amounts are in ${currency}.`;
}

/** The chart's accessible name: every bar's exact total. */
export function chartLabel(
  bars: ReadonlyArray<{ key: string; totalMinor: number }>,
  granularity: Granularity,
  currency: Currency,
): string {
  const parts = bars.map((b) => `${barName(b.key, granularity)}: ${money(b.totalMinor, currency)}`);
  return `Material costs by ${granularity}. ${parts.join('; ')}.`;
}

/** A row's quantity: "18 box", or "mixed units". */
export function usedText(used: number, unit: string, mixedUnits: boolean): string {
  if (mixedUnits) return COST_MESSAGES.mixedUnits;
  return `${new Intl.NumberFormat('en-CA', { maximumFractionDigits: 3 }).format(used)} ${unit}`;
}
