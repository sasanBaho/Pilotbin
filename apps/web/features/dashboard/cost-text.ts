import {
  formatMoney,
  lastMonths,
  MONEY_LOCALE,
  usageMonthKey,
  type Currency,
} from '@pilotbin/shared';

/**
 * The cost cards' words and numbers (D-195 v1). Months are "YYYY-MM" keys in the company's zone.
 */

export const COST_MESSAGES = {
  title: 'Material costs',
  topTitle: 'Top items by cost',
  chart: 'Chart',
  table: 'Table',
  month: 'Month',
  total: 'Total',
  addCosts: 'Add unit costs',
  hideCosts: 'Hide the list',
  empty:
    'No material costs yet. They show here once stock is used from items that have a unit cost.',
  noneThisMonth: 'Nothing with a unit cost was used this month.',
  mixedUnits: 'mixed units',
  showAll: 'Show all 10',
  noName: 'An item that was deleted',
  unpricedHeading: (month: string) => `Items used in ${month} without a unit cost`,
  seeEvery: (month: string) => `See every item for ${month}`,
  showMore: 'Show 20 more',
} as const;

/** The 12 months the chart shows (this one last), and the month the page opens on: the last full one. */
export function chartMonths(
  nowMs: number,
  timeZone: string,
): { months: string[]; current: string } {
  const current = usageMonthKey(nowMs, timeZone);
  return { months: lastMonths(current, 12), current };
}
export const defaultMonth = (months: readonly string[]): string =>
  months[months.length - 2] ?? months[0] ?? '';

const date = (month: string) => new Date(`${month}-15T12:00:00Z`);

/** "October", "Oct", "October 2026". */
export function monthName(month: string, style: 'long' | 'short' | 'year' = 'long'): string {
  return new Intl.DateTimeFormat('en-CA', {
    month: style === 'short' ? 'short' : 'long',
    ...(style === 'year' ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(date(month));
}

/** Money with cents, in the company's currency ("CA$4,210.50"). */
export const money = (minor: number, currency: Currency) => formatMoney(minor, currency);

/** Whole units above a bar ("CA$4,211"): rounded half away from zero, never "-0". */
export function wholeMoney(minor: number, currency: Currency): string {
  const units = Math.sign(minor) * Math.round(Math.abs(minor) / 100);
  // The same locale as every other amount in the app, so CAD reads "CA$" here too.
  return new Intl.NumberFormat(MONEY_LOCALE, {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
    minimumFractionDigits: 0,
  }).format(units === 0 ? 0 : units);
}

/** The pill: "+12% vs September (CA$3,700.00)"; no percentage from a zero month. */
export function changeText(
  current: number,
  previous: number,
  previousMonth: string,
  currency: Currency,
): string {
  const was = `vs ${monthName(previousMonth)} (${money(previous, currency)})`;
  if (previous === 0) return current === 0 ? `Same as ${monthName(previousMonth)}` : `New ${was}`;
  const percent = Math.round(((current - previous) / previous) * 100);
  if (percent === 0) return `Same ${was}`;
  return `${percent > 0 ? '+' : '−'}${String(Math.abs(percent))}% ${was}`;
}

/** "3 of 41 items used in October have no unit cost, so these totals are partial." */
export function partialText(unpriced: number, changed: number, month: string): string {
  return `${String(unpriced)} of ${String(changed)} items used in ${monthName(month)} ${
    unpriced === 1 ? 'has' : 'have'
  } no unit cost, so these totals are partial.`;
}

/** "October 2026 · 38 of 41 priced items". */
export function coverageText(month: string, unpriced: number, changed: number): string {
  return `${monthName(month, 'year')} · ${String(changed - unpriced)} of ${String(changed)} priced items`;
}

/** "*November is still in progress. Amounts are in CAD." */
export const inProgressText = (current: string, currency: Currency) =>
  `*${monthName(current)} is still in progress. Amounts are in ${currency}.`;

/** The chart's accessible name: every month's total, in order. */
export function chartLabel(
  months: readonly string[],
  totals: readonly number[],
  current: string,
  currency: Currency,
): string {
  const parts = months.map(
    (m, i) =>
      `${monthName(m, 'year')}${m === current ? ' (in progress)' : ''}: ${money(totals[i] ?? 0, currency)}`,
  );
  return `Material costs by month. ${parts.join('; ')}.`;
}

/** A row's quantity: "18 box", or "mixed units" when the unit changed within the month. */
export function usedText(used: number, unit: string, mixedUnits: boolean): string {
  if (mixedUnits) return COST_MESSAGES.mixedUnits;
  return `${new Intl.NumberFormat('en-CA', { maximumFractionDigits: 3 }).format(used)} ${unit}`;
}
