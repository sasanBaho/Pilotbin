import type { UsageMonthDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  byCost,
  customProblem,
  daysIn,
  daysOf,
  fromMonthDocs,
  granularityOf,
  monthsOf,
  previousRange,
  resolveRange,
  wholeMonth,
} from './cost-range';
import { changeText, compactMoney, footnote } from './cost-text';

const TODAY = '2026-11-16';

describe('the cost periods (D-195, 2026-11-16)', () => {
  it('each choice resolves to its days, in the company’s zone', () => {
    expect(resolveRange({ kind: 'last30' }, TODAY)).toEqual({ from: '2026-10-18', to: TODAY });
    expect(resolveRange({ kind: 'thisMonth' }, TODAY)).toEqual({ from: '2026-11-01', to: TODAY });
    expect(resolveRange({ kind: 'thisYear' }, TODAY)).toEqual({ from: '2026-01-01', to: TODAY });
    expect(resolveRange({ kind: 'lastYear' }, TODAY)).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
    const custom = { from: '2026-03-02', to: '2026-03-09' };
    expect(resolveRange({ kind: 'custom', custom }, TODAY)).toEqual(custom);
  });

  it('the previous period is the same number of days just before', () => {
    expect(previousRange({ from: '2026-11-01', to: TODAY })).toEqual({
      from: '2026-10-16',
      to: '2026-10-31',
    });
    expect(daysIn(previousRange({ from: '2026-10-18', to: TODAY }))).toBe(30);
  });

  it('days up to 62, months beyond; the months and days a range touches', () => {
    expect(granularityOf({ from: '2026-10-18', to: TODAY })).toBe('day');
    expect(granularityOf({ from: '2026-01-01', to: TODAY })).toBe('month');
    expect(monthsOf({ from: '2025-12-30', to: '2026-02-01' })).toEqual([
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    expect(daysOf({ from: '2026-02-27', to: '2026-03-01' })).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
    ]);
    expect(wholeMonth('2026-02', { from: '2026-02-01', to: '2026-02-28' })).toBe(true);
    expect(wholeMonth('2026-02', { from: '2026-02-02', to: '2026-03-31' })).toBe(false);
  });

  it('a custom range: both dates, in order, not after today, at most two years', () => {
    expect(customProblem({ from: '', to: TODAY }, TODAY)).toBe('Choose both dates.');
    expect(customProblem({ from: TODAY, to: '2026-11-01' }, TODAY)).toMatch(/on or before/);
    expect(customProblem({ from: '2026-11-01', to: '2026-11-17' }, TODAY)).toMatch(/after today/);
    expect(customProblem({ from: '2024-01-01', to: TODAY }, TODAY)).toMatch(/two years/);
    expect(customProblem({ from: '2025-01-01', to: TODAY }, TODAY)).toBeNull();
  });
});

describe('from month documents to a range', () => {
  const doc = (itemId: string, month: string, fields: Partial<UsageMonthDoc>) =>
    ({
      itemId,
      month,
      currency: 'CAD',
      unit: 'box',
      mixedUnits: false,
      used: 0,
      received: 0,
      usedCostMinor: 0,
      receivedCostMinor: 0,
      usedUnpriced: 0,
      days: {},
      updatedAt: { toMillis: () => 0 },
      ...fields,
    }) as unknown as UsageMonthDoc;

  it('only the days inside the range count, per day and per item', () => {
    const { days, items } = fromMonthDocs(
      [
        doc('ink', '2026-10', {
          days: { '15': { used: 1, usedCostMinor: 1000 }, '20': { used: 2, usedCostMinor: 2000 } },
        }),
        doc('ink', '2026-11', { days: { '02': { used: 1, usedCostMinor: 1000 } } }),
        doc('glue', '2026-11', {
          usedUnpriced: 3,
          days: { '03': { used: 3, usedCostMinor: 0 } },
        }),
        doc('tape', '2026-11', { unit: 'roll', days: { '04': { used: 1, usedCostMinor: 300 } } }),
        doc('tape', '2026-10', { unit: 'each', days: { '19': { used: 1, usedCostMinor: 300 } } }),
      ],
      { from: '2026-10-18', to: TODAY },
    );
    expect(Object.fromEntries(days)).toEqual({
      '2026-10-20': 2000,
      '2026-10-19': 300,
      '2026-11-02': 1000,
      '2026-11-03': 0,
      '2026-11-04': 300,
    });
    expect(byCost(items).map((i) => [i.itemId, i.usedCostMinor, i.used, i.mixedUnits])).toEqual([
      ['ink', 3000, 3, false],
      ['tape', 600, 2, true],
    ]);
    expect(items.find((i) => i.itemId === 'glue')?.unpriced).toBe(true);
  });
});

describe('the words', () => {
  it('rounded totals above the bars: whole units, then K and M', () => {
    expect(compactMoney(25_049, 'USD')).toBe('$250');
    expect(compactMoney(123_456, 'USD')).toBe('$1.2K');
    expect(compactMoney(345_000_000, 'USD')).toBe('$3.5M');
    expect(compactMoney(-40, 'USD')).toBe('$0');
    expect(compactMoney(120_000, 'CAD')).toBe('CA$1.2K');
  });

  it('the change against the same number of days before', () => {
    const before = { from: '2026-10-16', to: '2026-10-31' };
    expect(changeText(11_400, before, 10_000, 'USD')).toBe('+14% vs the 16 days before ($100.00)');
    expect(changeText(500, before, 0, 'USD')).toBe('New vs the 16 days before ($0.00)');
  });

  it('the note under the chart', () => {
    expect(footnote('2026-11-16', 'day', 'CAD')).toBe(
      '*Amounts above the bars are rounded; hover over one for the exact amount. Today is still in progress. Amounts are in CAD.',
    );
    expect(footnote(null, 'month', 'USD')).toBe(
      '*Amounts above the bars are rounded; hover over one for the exact amount. Amounts are in USD.',
    );
  });
});
