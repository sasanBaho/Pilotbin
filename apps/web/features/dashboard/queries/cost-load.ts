import type { CompanyId, UsageMonthDoc } from '@pilotbin/shared';

import {
  byCost,
  daysOf,
  DOCS_MAX_MONTHS,
  fromMonthDocs,
  granularityOf,
  monthsOf,
  previousRange,
  wholeMonth,
  type Bar,
  type DayRange,
  type Granularity,
  type ItemRange,
} from '../cost-range';
import { costApi, type MonthCoverage } from './cost-queries';

/**
 * One load of the Material costs card for a range (D-195, 2026-11-16): its bars and total, the
 * previous period's total, and what Top items and the partial note need.
 *
 * - **At most 3 months:** the month documents are read (one list per load of months; a month
 *   read for the range is reused for the previous period), so days, top items and coverage are
 *   exact for the range.
 * - **Longer:** whole months are `sum()`s and only the two partial edge months are read; top
 *   items and coverage are the range's latest month's (`latestMonth`).
 */
export interface CostView {
  range: DayRange;
  granularity: Granularity;
  bars: Bar[];
  total: number;
  previous: { range: DayRange; total: number };
  /** Exact for the range; null for a long range (Top items then shows `latestMonth`). */
  items: ItemRange[] | null;
  /** The range's items used without a unit cost (for Add unit costs); null for a long range. */
  unpricedIds: string[] | null;
  latestMonth: string;
  coverage: MonthCoverage;
}

export async function loadCosts(companyId: CompanyId, range: DayRange): Promise<CostView> {
  // Each month's read, shared: the range and the previous period load at once (2026-11-17), and a
  // month both need is read once.
  const cache = new Map<string, Promise<UsageMonthDoc[]>>();
  const docsFor = async (months: readonly string[]): Promise<UsageMonthDoc[]> => {
    const missing = months.filter((m) => !cache.has(m));
    if (missing.length > 0) {
      const read = costApi.monthDocs(companyId, missing);
      for (const m of missing)
        cache.set(
          m,
          read.then((docs) => docs.filter((d) => d.month === m)),
        );
    }
    return (await Promise.all(months.map((m) => cache.get(m) ?? Promise.resolve([])))).flat();
  };

  const series = async (
    r: DayRange,
  ): Promise<{ bars: Bar[]; total: number; items: ItemRange[] | null }> => {
    const months = monthsOf(r);
    const granularity = granularityOf(r);
    let days: Map<string, number>;
    let items: ItemRange[] | null = null;
    let sums = new Map<string, number>();
    if (months.length <= DOCS_MAX_MONTHS) {
      const read = fromMonthDocs(await docsFor(months), r);
      days = read.days;
      items = read.items;
    } else {
      const whole = months.filter((m) => wholeMonth(m, r));
      const totals = await costApi.monthTotals(companyId, whole);
      sums = new Map(whole.map((m, i) => [m, totals[i] ?? 0]));
      days = fromMonthDocs(await docsFor(months.filter((m) => !sums.has(m))), r).days;
    }
    const dayTotal = (prefix: string) =>
      [...days].reduce((sum, [key, value]) => (key.startsWith(prefix) ? sum + value : sum), 0);
    const bars =
      granularity === 'day'
        ? daysOf(r).map((key) => ({ key, totalMinor: days.get(key) ?? 0 }))
        : months.map((key) => ({ key, totalMinor: sums.get(key) ?? dayTotal(key) }));
    return { bars, total: bars.reduce((sum, b) => sum + b.totalMinor, 0), items };
  };

  const before = previousRange(range);
  const [now, previous] = await Promise.all([series(range), series(before)]);
  const latestMonth = range.to.slice(0, 7);
  const coverage: MonthCoverage =
    now.items === null
      ? await costApi.monthCoverage(companyId, latestMonth)
      : {
          changed: now.items.length,
          unpriced: now.items.filter((i) => i.unpriced).length,
        };
  return {
    range,
    granularity: granularityOf(range),
    bars: now.bars,
    total: now.total,
    previous: { range: before, total: previous.total },
    items: now.items === null ? null : byCost(now.items),
    unpricedIds:
      now.items === null ? null : now.items.filter((i) => i.unpriced).map((i) => i.itemId),
    latestMonth,
    coverage,
  };
}
