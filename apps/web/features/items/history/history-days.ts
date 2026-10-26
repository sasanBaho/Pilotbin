import { addDays, zonedDayKey } from '@pilotbin/shared';

import type { HistoryEntry } from './history-pager';
import { STOCK_SOURCES, type HistoryFilter, type HistoryItem } from './history-sources';

/**
 * History's day headings (D-100): entries grouped by their company-calendar day, newest first;
 * "Today", "Yesterday", then "Fri 23 Oct" this year or "23 Oct 2025" before it.
 */
export function dayLabel(key: string, todayKey: string): string {
  if (key === todayKey) return 'Today';
  if (key === addDays(todayKey, -1)) return 'Yesterday';
  const date = new Date(`${key}T00:00:00Z`);
  const sameYear = key.slice(0, 4) === todayKey.slice(0, 4);
  return new Intl.DateTimeFormat('en-GB', {
    ...(sameYear ? { weekday: 'short' } : { year: 'numeric' }),
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
}

export interface DayGroup<E extends HistoryEntry> {
  key: string;
  label: string;
  entries: E[];
}

/** Consecutive entries of one day form one group; entries arrive newest first. */
export function groupByDay<E extends HistoryEntry>(
  entries: readonly E[],
  timeZone: string,
  now: number,
): Array<DayGroup<E>> {
  const todayKey = zonedDayKey(now, timeZone);
  const groups: Array<DayGroup<E>> = [];
  for (const entry of entries) {
    const key = zonedDayKey(entry.at, timeZone);
    const last = groups.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else groups.push({ key, label: dayLabel(key, todayKey), entries: [entry] });
  }
  return groups;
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
