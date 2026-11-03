import { groupByDay as groupEntriesByDay, type DayGroup } from '../../../lib/format/day-groups';
import type { HistoryEntry } from './history-pager';
import { STOCK_SOURCES, type HistoryFilter, type HistoryItem } from './history-sources';

export { dayLabel, type DayGroup } from '../../../lib/format/day-groups';

/** History's day groups (D-100): by each entry's time, in the company's time zone. */
export function groupByDay<E extends HistoryEntry>(
  entries: readonly E[],
  timeZone: string,
  now: number,
): Array<DayGroup<E>> {
  return groupEntriesByDay(entries, (entry) => entry.at, timeZone, now);
}

/**
 * Whether a movement made on this page belongs under the current filter (it is shown without a
 * read, so the filter is applied here, the same way the queries apply it).
 */
export function matchesFilter(item: HistoryItem, filter: HistoryFilter): boolean {
  if (item.kind !== 'movement') return filter.chip === 'all';
  const type = item.movement.source.type;
  const chipOk =
    filter.chip === 'all' ||
    (filter.chip === 'stock' && (STOCK_SOURCES as readonly string[]).includes(type)) ||
    (filter.chip === 'corrections' && type === 'correction');
  const mineOk = filter.mine === null || item.movement.performedBy === filter.mine;
  const rangeOk =
    filter.range === null || (item.at >= filter.range.from && item.at < filter.range.to);
  return chipOk && mineOk && rangeOk;
}
