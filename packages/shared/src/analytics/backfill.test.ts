import { describe, expect, it } from 'vitest';

import { costFor, costInForce, planItemAnalytics, type BackfillMovement } from './backfill';

const TZ = 'America/Toronto';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const OCT_22 = Date.UTC(2026, 9, 22, 16);
const NOV_05 = Date.UTC(2026, 10, 5, 16);
const move = (
  id: string,
  createdAtMs: number,
  usage: { used?: number; received?: number; atMs?: number },
  extra: Partial<BackfillMovement> = {},
): BackfillMovement => ({
  id,
  unit: 'box',
  sourceType: 'manual',
  usage: {
    atMs: usage.atMs ?? createdAtMs,
    used: usage.used ?? 0,
    received: usage.received ?? 0,
  },
  createdAtMs,
  ...extra,
});

describe('the analytics backfill plan (D-195 commit 3)', () => {
  it('the cost in force: the last entry at or before the time; none before the first', () => {
    const history = [
      { unitCostMinor: 100, currency: 'USD' as const, atMs: 10 },
      { unitCostMinor: 200, currency: 'USD' as const, atMs: 20 },
    ];
    expect(costInForce(history, 5)).toBeNull();
    expect(costInForce(history, 10)?.unitCostMinor).toBe(100);
    expect(costInForce(history, 19)?.unitCostMinor).toBe(100);
    expect(costInForce(history, 25)?.unitCostMinor).toBe(200);
    // costFor: before the first, the first.
    expect(costFor(history, 5)?.unitCostMinor).toBe(100);
  });

  it('prices each change at the cost then, in its month and day in the company’s zone', () => {
    const plan = planItemAnalytics(
      ITEM,
      [move('m1', OCT_22, { used: 5 }), move('m2', NOV_05, { used: 1, received: 4 })],
      [
        { unitCostMinor: 1250, currency: 'USD', atMs: OCT_22 - 1000 },
        { unitCostMinor: 2000, currency: 'USD', atMs: NOV_05 - 1000 },
      ],
      TZ,
      'USD',
    );
    expect(plan.costs.get('m1')).toEqual({
      itemId: ITEM,
      atMs: OCT_22,
      unitCostMinor: 1250,
      currency: 'USD',
      usedCostMinor: 6250,
      receivedCostMinor: 0,
    });
    expect(plan.months.get(`${ITEM}_2026-10`)).toMatchObject({
      used: 5,
      usedCostMinor: 6250,
      days: { '22': { used: 5, usedCostMinor: 6250 } },
    });
    expect(plan.months.get(`${ITEM}_2026-11`)).toMatchObject({
      used: 1,
      received: 4,
      usedCostMinor: 2000,
      receivedCostMinor: 8000,
    });
    expect([plan.priced, plan.unpriced]).toEqual([2, 0]);
  });

  it('the first-cost rule: a change made with no cost is priced at the next cost the item got', () => {
    const plan = planItemAnalytics(
      ITEM,
      [
        move('m1', OCT_22, { used: 5 }),
        move('m2', NOV_05, { used: 2 }),
        move('m3', NOV_05 + 60_000, { used: 1 }),
      ],
      [
        { unitCostMinor: 100, currency: 'USD', atMs: OCT_22 + 1000 },
        { unitCostMinor: null, currency: 'USD', atMs: NOV_05 - 1000 },
        { unitCostMinor: 300, currency: 'USD', atMs: NOV_05 + 30_000 },
      ],
      TZ,
      'USD',
    );
    // Before the first cost: at that first cost (1.00).
    expect(plan.costs.get('m1')).toMatchObject({ unitCostMinor: 100, usedCostMinor: 500 });
    // While the cost was removed: at the next one (3.00); after it, at it.
    expect(plan.costs.get('m2')).toMatchObject({ unitCostMinor: 300, usedCostMinor: 600 });
    expect(plan.costs.get('m3')).toMatchObject({ unitCostMinor: 300, usedCostMinor: 300 });
    expect([plan.priced, plan.unpriced]).toEqual([3, 0]);
  });

  it('no cost at all, ever: unpriced', () => {
    const plan = planItemAnalytics(ITEM, [move('m1', OCT_22, { used: 5 })], [], TZ, 'USD');
    expect(plan.costs.get('m1')).toMatchObject({ unitCostMinor: null, currency: null });
    expect(plan.months.get(`${ITEM}_2026-10`)).toMatchObject({ usedUnpriced: 5, usedCostMinor: 0 });
    expect([plan.priced, plan.unpriced]).toEqual([0, 1]);
  });

  it('a correction: in its original’s month, at the cost its original was priced at', () => {
    const plan = planItemAnalytics(
      ITEM,
      [
        move('m1', OCT_22, { used: 5 }),
        move(
          'corr_m1',
          NOV_05,
          { used: -2, atMs: OCT_22 },
          { sourceType: 'correction', correctsMovementId: 'm1' },
        ),
      ],
      [
        { unitCostMinor: 1250, currency: 'USD', atMs: OCT_22 - 1000 },
        { unitCostMinor: 2000, currency: 'USD', atMs: NOV_05 - 5000 },
      ],
      TZ,
      'USD',
    );
    expect(plan.costs.get('corr_m1')).toMatchObject({
      atMs: OCT_22,
      unitCostMinor: 1250,
      usedCostMinor: -2500,
    });
    expect(plan.months.get(`${ITEM}_2026-10`)).toMatchObject({ used: 3, usedCostMinor: 3750 });
    expect(plan.months.has(`${ITEM}_2026-11`)).toBe(false);
  });

  it('nothing for movements without usage or with none (imports, the start, a confirming count)', () => {
    const plan = planItemAnalytics(
      ITEM,
      [
        { id: 'old', unit: 'box', sourceType: 'manual', createdAtMs: 1 },
        move('init', 2, {}, { sourceType: 'initial' }),
        move('imp', 3, {}, { sourceType: 'import' }),
      ],
      [{ unitCostMinor: 100, currency: 'USD', atMs: 0 }],
      TZ,
      'USD',
    );
    expect(plan.costs.size).toBe(0);
    expect(plan.months.size).toBe(0);
  });

  it('a month keeps its first write’s currency; another currency counts unpriced', () => {
    const plan = planItemAnalytics(
      ITEM,
      [move('m1', OCT_22, { used: 1 }), move('m2', OCT_22 + 60_000, { used: 2 })],
      [
        { unitCostMinor: 100, currency: 'USD', atMs: 0 },
        { unitCostMinor: 300, currency: 'CAD', atMs: OCT_22 + 30_000 },
      ],
      TZ,
      'CAD',
    );
    expect(plan.months.get(`${ITEM}_2026-10`)).toMatchObject({
      currency: 'USD',
      usedCostMinor: 100,
      usedUnpriced: 2,
    });
  });
});
