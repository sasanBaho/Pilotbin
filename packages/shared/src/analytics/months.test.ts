import { describe, expect, it } from 'vitest';

import {
  lastMonths,
  nextUsageMonth,
  usageDayKey,
  usageMonthId,
  usageMonthKey,
  type UsageMonthInput,
} from './months';

const TORONTO = 'America/Toronto';
const ITEM = 'a'.repeat(20);

describe('the month and day of a usage, in the company zone (D-195)', () => {
  it('uses the company zone, not UTC', () => {
    // 03:30 UTC on 1 November is still 31 October in Toronto.
    const at = Date.UTC(2026, 10, 1, 3, 30);
    expect(usageMonthKey(at, TORONTO)).toBe('2026-10');
    expect(usageDayKey(at, TORONTO)).toBe('31');
    expect(usageMonthKey(at, 'UTC')).toBe('2026-11');
  });

  it('across a daylight-saving change and at midnight', () => {
    // 8 March 2026, 02:30 local doesn't exist in Toronto; 07:30 UTC is 03:30 EDT.
    expect(usageDayKey(Date.UTC(2026, 2, 8, 7, 30), TORONTO)).toBe('08');
    // Local midnight exactly starts the new day.
    expect(usageDayKey(Date.UTC(2026, 0, 2, 5, 0), TORONTO)).toBe('02');
    expect(usageDayKey(Date.UTC(2026, 0, 2, 4, 59), TORONTO)).toBe('01');
  });

  it('the document ID and the last N months, oldest first', () => {
    expect(usageMonthId(ITEM, '2026-11')).toBe(`${ITEM}_2026-11`);
    expect(lastMonths('2026-02', 3)).toEqual(['2025-12', '2026-01', '2026-02']);
    const twelve = lastMonths('2026-11', 12);
    expect(twelve).toHaveLength(12);
    expect(twelve[0]).toBe('2025-12');
    expect(twelve[11]).toBe('2026-11');
  });
});

describe('nextUsageMonth: one more movement in a month', () => {
  const input = (over: Partial<UsageMonthInput> = {}): UsageMonthInput => ({
    itemId: ITEM,
    month: '2026-11',
    day: '05',
    unit: 'box',
    currency: 'CAD',
    used: 3,
    received: 0,
    cost: { usedCostMinor: 3750, receivedCostMinor: 0 },
    ...over,
  });

  it('creates the month from the first movement', () => {
    expect(nextUsageMonth(null, input())).toEqual({
      itemId: ITEM,
      month: '2026-11',
      currency: 'CAD',
      unit: 'box',
      mixedUnits: false,
      used: 3,
      received: 0,
      usedCostMinor: 3750,
      receivedCostMinor: 0,
      usedUnpriced: 0,
      days: { '05': { used: 3, usedCostMinor: 3750 } },
    });
  });

  it('adds up, by day and in total, and a delivery adds to received', () => {
    let month = nextUsageMonth(null, input());
    month = nextUsageMonth(
      month,
      input({ day: '05', used: 2, cost: { usedCostMinor: 2500, receivedCostMinor: 0 } }),
    );
    month = nextUsageMonth(
      month,
      input({
        day: '09',
        used: 0,
        received: 10,
        cost: { usedCostMinor: 0, receivedCostMinor: 12500 },
      }),
    );
    expect(month.used).toBe(5);
    expect(month.received).toBe(10);
    expect(month.usedCostMinor).toBe(6250);
    expect(month.receivedCostMinor).toBe(12500);
    expect(month.days).toEqual({
      '05': { used: 5, usedCostMinor: 6250 },
      '09': { used: 0, usedCostMinor: 0 },
    });
  });

  it('no cost then: the units are unpriced, no money added', () => {
    const month = nextUsageMonth(null, input({ cost: null }));
    expect(month.usedCostMinor).toBe(0);
    expect(month.usedUnpriced).toBe(3);
  });

  it('another currency within the month: unpriced, never summed with the first (Q4)', () => {
    let month = nextUsageMonth(null, input());
    month = nextUsageMonth(
      month,
      input({ currency: 'USD', used: 2, cost: { usedCostMinor: 2000, receivedCostMinor: 0 } }),
    );
    expect(month.currency).toBe('CAD');
    expect(month.usedCostMinor).toBe(3750);
    expect(month.usedUnpriced).toBe(2);
    expect(month.used).toBe(5);
  });

  it('the item unit changed during the month: marked mixed, the first unit kept', () => {
    let month = nextUsageMonth(null, input());
    month = nextUsageMonth(month, input({ unit: 'each', used: 4 }));
    expect(month.mixedUnits).toBe(true);
    expect(month.unit).toBe('box');
    expect(month.usedCostMinor).toBe(7500);
  });

  it('a correction can take amounts back, on the original day', () => {
    let month = nextUsageMonth(null, input());
    month = nextUsageMonth(
      month,
      input({ used: -1, cost: { usedCostMinor: -1250, receivedCostMinor: 0 } }),
    );
    expect(month.used).toBe(2);
    expect(month.usedCostMinor).toBe(2500);
    expect(month.days['05']).toEqual({ used: 2, usedCostMinor: 2500 });
  });

  it('decimal quantities add exactly, whatever precision the item had', () => {
    let month = nextUsageMonth(null, input({ used: 0.1, cost: null }));
    month = nextUsageMonth(month, input({ used: 0.2, cost: null }));
    month = nextUsageMonth(month, input({ used: 0.125, cost: null }));
    expect(month.used).toBe(0.425);
    expect(month.usedUnpriced).toBe(0.425);
  });

  it('never changes the month it was given', () => {
    const first = nextUsageMonth(null, input());
    const copy = structuredClone(first);
    nextUsageMonth(first, input({ used: 9 }));
    expect(first).toEqual(copy);
  });
});
