import { describe, expect, it } from 'vitest';

import { dayLabel, groupByDay, matchesFilter } from './history-days';
import { ALL_HISTORY, type HistoryItem } from './history-sources';

/** Day headings and the filter for changes made on the page (D-100). */
const TORONTO = 'America/Toronto';
const entry = (key: string, at: number) => ({ key, kind: 'movement' as const, id: key, at });

describe('dayLabel', () => {
  it('Today, Yesterday, then the date: weekday this year, the year before it', () => {
    expect(dayLabel('2026-10-25', '2026-10-25')).toBe('Today');
    expect(dayLabel('2026-10-24', '2026-10-25')).toBe('Yesterday');
    expect(dayLabel('2026-10-23', '2026-10-25')).toBe('Fri 23 Oct');
    expect(dayLabel('2025-12-31', '2026-01-01')).toBe('Yesterday');
    expect(dayLabel('2025-12-30', '2026-01-01')).toBe('30 Dec 2025');
  });
});

describe('groupByDay', () => {
  const now = Date.UTC(2026, 9, 25, 16, 0); // 12:00 in Toronto, 25 Oct
  it('groups by the company calendar, not UTC: 23:30 Toronto is still that day', () => {
    const groups = groupByDay(
      [
        entry('a', Date.UTC(2026, 9, 25, 15, 0)), // 25 Oct 11:00
        entry('b', Date.UTC(2026, 9, 25, 3, 30)), // 24 Oct 23:30 in Toronto (UTC 25 Oct)
        entry('c', Date.UTC(2026, 9, 24, 12, 0)), // 24 Oct 08:00
        entry('d', Date.UTC(2026, 9, 20, 12, 0)),
      ],
      TORONTO,
      now,
    );
    expect(groups.map((g) => [g.label, g.entries.map((e) => e.key)])).toEqual([
      ['Today', ['a']],
      ['Yesterday', ['b', 'c']],
      ['Tue 20 Oct', ['d']],
    ]);
  });

  it('the same moments in Tokyo fall on other days: there it is already 26 Oct', () => {
    const groups = groupByDay([entry('b', Date.UTC(2026, 9, 25, 3, 30))], 'Asia/Tokyo', now);
    // 03:30 UTC is 12:30 on 25 Oct in Tokyo; "now" is 01:00 on 26 Oct there.
    expect(groups[0]?.label).toBe('Yesterday');
  });
});

describe('matchesFilter', () => {
  const movement = (type: string, by: string, at: number): HistoryItem =>
    ({
      key: `movement:${type}`,
      kind: 'movement',
      id: type,
      at,
      movement: { source: { type }, performedBy: by },
    }) as unknown as HistoryItem;
  const use = movement('manual', 'bob', 1_500);
  const fix = movement('correction', 'alice', 1_500);

  it('follows the chip, Only mine and the range, like the queries', () => {
    expect(matchesFilter(use, ALL_HISTORY)).toBe(true);
    expect(matchesFilter(use, { ...ALL_HISTORY, chip: 'stock' })).toBe(true);
    expect(matchesFilter(fix, { ...ALL_HISTORY, chip: 'stock' })).toBe(false);
    expect(matchesFilter(fix, { ...ALL_HISTORY, chip: 'corrections' })).toBe(true);
    expect(matchesFilter(use, { ...ALL_HISTORY, chip: 'edits' })).toBe(false);
    expect(matchesFilter(use, { ...ALL_HISTORY, mine: 'bob' })).toBe(true);
    expect(matchesFilter(use, { ...ALL_HISTORY, mine: 'alice' })).toBe(false);
    expect(matchesFilter(use, { ...ALL_HISTORY, range: { from: 1_000, to: 2_000 } })).toBe(true);
    expect(matchesFilter(use, { ...ALL_HISTORY, range: { from: 1_000, to: 1_500 } })).toBe(false);
    expect(matchesFilter(use, { ...ALL_HISTORY, range: { from: 1_500, to: 1_501 } })).toBe(true);
  });
});
