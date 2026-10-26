import { describe, expect, it } from 'vitest';

import { correctionUsageOf, movementUsageSchema, noUsage, usageOf, usagePeriods } from './usage';

/** Usage amounts on movements (D-101). */
const at = { toMillis: () => 1_000, seconds: 1, nanoseconds: 0 };
const earlier = { toMillis: () => 500, seconds: 0, nanoseconds: 500_000_000 };
const ZEROS = { countedLower: 0, countedHigher: 0 };

describe('usageOf', () => {
  it.each([
    ['manual', -3, { used: 3, received: 0 }],
    ['manual', 5, { used: 0, received: 5 }],
    ['manual', 0, { used: 0, received: 0 }],
    ['delivery', 7, { used: 0, received: 7 }],
    ['delivery', -1, { used: 1, received: 0 }],
    // The starting quantity and imports count in neither (owner).
    ['initial', 12, { used: 0, received: 0 }],
    ['import', 40, { used: 0, received: 0 }],
  ] as const)('%s %d → %j', (type, delta, amounts) => {
    expect(usageOf({ delta, source: { type } }, at)).toEqual({ at, ...amounts, ...ZEROS });
  });

  it('always all four amounts, the counted ones as explicit zeros', () => {
    for (const type of ['manual', 'delivery', 'initial', 'import'] as const) {
      const usage = usageOf({ delta: -2, source: { type } }, at);
      expect(Object.keys(usage).sort()).toEqual(
        ['at', 'countedHigher', 'countedLower', 'received', 'used'].sort(),
      );
      expect([usage.countedLower, usage.countedHigher]).toEqual([0, 0]);
    }
  });
});

describe('usageOf for a confirm answer (D-093, D-109)', () => {
  const confirm = { requestId: 'reqAAAAAAAAAAAAAAAA1' };

  it.each([
    [-3, { used: 3, received: 0, countedLower: 3, countedHigher: 0 }],
    [2, { used: 0, received: 2, countedLower: 0, countedHigher: 2 }],
    // A confirming count: nothing anywhere.
    [0, { used: 0, received: 0, countedLower: 0, countedHigher: 0 }],
  ] as const)(
    'an answer of %d stays in Used/Received and is also counted: %j',
    (delta, amounts) => {
      expect(usageOf({ delta, source: { type: 'manual' }, confirm }, at)).toEqual({
        at,
        ...amounts,
      });
    },
  );

  it('only a manual change counts: a delivery, the starting quantity or an import never do', () => {
    expect(usageOf({ delta: -3, source: { type: 'delivery' }, confirm }, at)).toMatchObject(ZEROS);
    expect(usageOf({ delta: 4, source: { type: 'initial' }, confirm }, at)).toMatchObject(ZEROS);
    expect(usageOf({ delta: 4, source: { type: 'import' }, confirm }, at)).toMatchObject(ZEROS);
  });

  it('a correction of an answer corrects its counted part too, in the same direction rules', () => {
    const original = {
      delta: -3,
      source: { type: 'manual' as const },
      confirm,
      usage: { at: earlier, used: 3, received: 0, countedLower: 3, countedHigher: 0 },
    };
    expect(correctionUsageOf(original, -1, 0)).toEqual({
      at: earlier,
      used: -2,
      received: 0,
      countedLower: -2,
      countedHigher: 0,
    });
    // From "counted 3 lower" to "counted 2 higher": both parts move.
    expect(correctionUsageOf(original, 2, 0)).toEqual({
      at: earlier,
      used: -3,
      received: 2,
      countedLower: -3,
      countedHigher: 2,
    });
  });

  it('a correction of an ordinary change never adds counted amounts', () => {
    const original = {
      delta: -3,
      source: { type: 'manual' as const },
      usage: { at: earlier, used: 3, received: 0, ...ZEROS },
    };
    expect(correctionUsageOf(original, -1, 0)).toMatchObject(ZEROS);
  });
});

describe('correctionUsageOf', () => {
  const original = (delta: number, used: number, received: number) => ({
    delta,
    source: { type: 'manual' as const },
    usage: { at: earlier, used, received, ...ZEROS },
  });

  it('the difference to what it should have been, in the original’s period', () => {
    // "Used 5" should have been "used 3".
    expect(correctionUsageOf(original(-5, 5, 0), -3, 0)).toEqual({
      at: earlier,
      used: -2,
      received: 0,
      ...ZEROS,
    });
    // "Added 10" should have been "added 8".
    expect(correctionUsageOf(original(10, 0, 10), 8, 0)?.received).toBe(-2);
    // Undone completely.
    expect(correctionUsageOf(original(-5, 5, 0), 0, 0)).toMatchObject({ used: -5, received: 0 });
  });

  it('a change of direction moves amounts between the two totals', () => {
    expect(correctionUsageOf(original(-5, 5, 0), 1, 0)).toMatchObject({ used: -5, received: 1 });
    expect(correctionUsageOf(original(4, 0, 4), -2, 0)).toMatchObject({ used: 2, received: -4 });
  });

  it('exact at the item’s decimals (no binary noise)', () => {
    expect(correctionUsageOf(original(-0.3, 0.3, 0), -0.1, 1)?.used).toBe(-0.2);
  });

  it('the starting quantity corrected: still nothing', () => {
    const start = {
      delta: 12,
      source: { type: 'initial' as const },
      usage: { at: earlier, used: 0, received: 0, ...ZEROS },
    };
    expect(correctionUsageOf(start, 10, 0)).toMatchObject({ used: 0, received: 0 });
  });

  it('an original from before usage was stored: null (the writer stores zeros)', () => {
    expect(correctionUsageOf({ delta: -5, source: { type: 'manual' } }, -3, 0)).toBeNull();
    expect(noUsage(at)).toEqual({ at, used: 0, received: 0, ...ZEROS });
  });
});

describe('movementUsageSchema', () => {
  it('needs every field: a usage without one of them is refused', () => {
    const full = { at, used: 1, received: 0, ...ZEROS };
    expect(movementUsageSchema.safeParse(full).success).toBe(true);
    for (const key of Object.keys(full)) {
      const rest = Object.fromEntries(Object.entries(full).filter(([k]) => k !== key));
      expect(movementUsageSchema.safeParse(rest).success, key).toBe(false);
    }
    expect(movementUsageSchema.safeParse({ ...full, extra: 1 }).success).toBe(false);
  });
});

describe('usagePeriods', () => {
  const iso = (p: { from: number; to: number }) => [
    new Date(p.from).toISOString(),
    new Date(p.to).toISOString(),
  ];
  it('this month, last month and this year, at the company’s midnights', () => {
    const p = usagePeriods(Date.UTC(2026, 9, 25, 16), 'America/Toronto');
    expect(iso(p.thisMonth)).toEqual(['2026-10-01T04:00:00.000Z', '2026-11-01T04:00:00.000Z']);
    expect(iso(p.lastMonth)).toEqual(['2026-09-01T04:00:00.000Z', '2026-10-01T04:00:00.000Z']);
    expect(iso(p.thisYear)).toEqual(['2026-01-01T05:00:00.000Z', '2027-01-01T05:00:00.000Z']);
  });

  it('in January, last month is December of the year before', () => {
    const p = usagePeriods(Date.UTC(2027, 0, 10, 16), 'America/Toronto');
    expect(iso(p.lastMonth)).toEqual(['2026-12-01T05:00:00.000Z', '2027-01-01T05:00:00.000Z']);
    expect(iso(p.thisYear)[0]).toBe('2027-01-01T05:00:00.000Z');
  });

  it('the month follows the company calendar: 31 Oct 23:30 in Toronto is still October', () => {
    const p = usagePeriods(Date.UTC(2026, 10, 1, 3, 30), 'America/Toronto');
    expect(iso(p.thisMonth)[0]).toBe('2026-10-01T04:00:00.000Z');
    const utc = usagePeriods(Date.UTC(2026, 10, 1, 3, 30), 'UTC');
    expect(iso(utc.thisMonth)[0]).toBe('2026-11-01T00:00:00.000Z');
  });
});
