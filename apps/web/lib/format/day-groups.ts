import { addDays, zonedDayKey } from '@pilotbin/shared';

/**
 * Day headings (D-100, D-155): "Today", "Yesterday", then "Fri 23 Oct" this year or "23 Oct 2025"
 * before it, for a company-calendar day key (YYYY-MM-DD).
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

export interface DayGroup<E> {
  key: string;
  label: string;
  entries: E[];
}

/** The device's time zone, for a company whose own isn't known yet. */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Consecutive entries of one company-calendar day form one group; entries arrive newest first.
 * `at` gives an entry's time in milliseconds.
 */
export function groupByDay<E>(
  entries: readonly E[],
  at: (entry: E) => number,
  timeZone: string | null,
  now: number,
): Array<DayGroup<E>> {
  const zone = timeZone ?? deviceZone();
  const todayKey = zonedDayKey(now, zone);
  const groups: Array<DayGroup<E>> = [];
  for (const entry of entries) {
    const key = zonedDayKey(at(entry), zone);
    const last = groups.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else groups.push({ key, label: dayLabel(key, todayKey), entries: [entry] });
  }
  return groups;
}
