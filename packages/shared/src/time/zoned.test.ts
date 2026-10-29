import { describe, expect, it } from 'vitest';

import { addDays, zonedDayKey, zonedDayStart, zonedMonthStart, zonedWallTime } from './zoned';

const TORONTO = 'America/Toronto';
const iso = (ms: number) => new Date(ms).toISOString();

/** Company-time-zone days and months (D-100, D-101). */
describe('zonedDayKey', () => {
  it('reads the calendar day in the zone, not in UTC', () => {
    // 03:30 UTC on 25 Oct is still 24 Oct in Toronto (UTC−4).
    expect(zonedDayKey(Date.UTC(2026, 9, 25, 3, 30), TORONTO)).toBe('2026-10-24');
    expect(zonedDayKey(Date.UTC(2026, 9, 25, 4, 0), TORONTO)).toBe('2026-10-25');
    expect(zonedDayKey(Date.UTC(2026, 9, 25, 3, 30), 'UTC')).toBe('2026-10-25');
    expect(zonedDayKey(Date.UTC(2026, 9, 25, 15, 0), 'Asia/Tokyo')).toBe('2026-10-26');
  });
});

describe('addDays', () => {
  it('crosses months and years on the calendar', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('refuses anything that is not a day key', () => {
    expect(() => addDays('25/10/2026', 1)).toThrow();
  });
});

describe('zonedDayStart', () => {
  it('is local midnight as an instant', () => {
    expect(iso(zonedDayStart('2026-10-25', TORONTO))).toBe('2026-10-25T04:00:00.000Z');
    expect(iso(zonedDayStart('2026-12-25', TORONTO))).toBe('2026-12-25T05:00:00.000Z');
    expect(iso(zonedDayStart('2026-10-25', 'UTC'))).toBe('2026-10-25T00:00:00.000Z');
    expect(iso(zonedDayStart('2026-10-25', 'Asia/Kolkata'))).toBe('2026-10-24T18:30:00.000Z');
  });

  it('around daylight-saving changes, days are 23 or 25 hours long', () => {
    // Toronto springs forward on 8 March 2026 and falls back on 1 November 2026.
    const hours = (key: string) =>
      (zonedDayStart(addDays(key, 1), TORONTO) - zonedDayStart(key, TORONTO)) / 3_600_000;
    expect(hours('2026-03-08')).toBe(23);
    expect(hours('2026-11-01')).toBe(25);
    expect(hours('2026-10-25')).toBe(24);
  });

  it('where the change skips midnight, the day starts at the change', () => {
    // Santiago springs forward at 00:00 local on 6 September 2026: 00:00 → 01:00.
    const start = zonedDayStart('2026-09-06', 'America/Santiago');
    expect(zonedDayKey(start, 'America/Santiago')).toBe('2026-09-06');
    expect(zonedDayKey(start - 1, 'America/Santiago')).toBe('2026-09-05');
  });

  it('every instant of a day maps back to its key, and the instant before does not', () => {
    for (const zone of [TORONTO, 'Europe/London', 'Australia/Adelaide', 'Pacific/Chatham']) {
      for (const key of ['2026-01-01', '2026-03-29', '2026-04-05', '2026-10-04', '2026-11-01']) {
        const start = zonedDayStart(key, zone);
        expect(zonedDayKey(start, zone), `${zone} ${key}`).toBe(key);
        expect(zonedDayKey(start - 1, zone), `${zone} ${key}`).toBe(addDays(key, -1));
      }
    }
  });
});

describe('zonedMonthStart', () => {
  it('is the first of the month, local midnight; months roll into years', () => {
    expect(iso(zonedMonthStart(2026, 11, TORONTO))).toBe('2026-11-01T04:00:00.000Z');
    expect(iso(zonedMonthStart(2026, 12, TORONTO))).toBe('2026-12-01T05:00:00.000Z');
    expect(iso(zonedMonthStart(2026, 13, TORONTO))).toBe('2027-01-01T05:00:00.000Z');
    expect(iso(zonedMonthStart(2027, 0, TORONTO))).toBe('2026-12-01T05:00:00.000Z');
  });
});

describe('zonedWallTime (Phase 6 arrival times)', () => {
  it('is the wall-clock time in the zone, as an instant', () => {
    expect(zonedWallTime('2026-11-05', '14:30', 'America/Toronto')).toBe(
      Date.UTC(2026, 10, 5, 19, 30),
    );
    expect(zonedWallTime('2026-07-01', '00:00', 'Asia/Kolkata')).toBe(
      Date.UTC(2026, 5, 30, 18, 30),
    );
  });

  it('a time that happens twice (clocks go back) is its first occurrence', () => {
    // Toronto, 1 Nov 2026: 01:30 EDT (05:30 UTC) and again 01:30 EST (06:30 UTC).
    expect(zonedWallTime('2026-11-01', '01:30', 'America/Toronto')).toBe(
      Date.UTC(2026, 10, 1, 5, 30),
    );
  });

  it('a time the clocks skip (they go forward) counts from the change', () => {
    // Toronto, 8 Mar 2026: 02:00 EST jumps to 03:00 EDT, at 07:00 UTC.
    expect(zonedWallTime('2026-03-08', '02:30', 'America/Toronto')).toBe(
      Date.UTC(2026, 2, 8, 7, 0),
    );
    expect(zonedWallTime('2026-03-08', '03:00', 'America/Toronto')).toBe(
      Date.UTC(2026, 2, 8, 7, 0),
    );
  });

  it('refuses anything that is not HH:MM', () => {
    for (const bad of ['24:00', '9:00', '12:60', '12:00:00', '']) {
      expect(() => zonedWallTime('2026-11-05', bad, 'UTC'), bad).toThrow();
    }
  });
});
