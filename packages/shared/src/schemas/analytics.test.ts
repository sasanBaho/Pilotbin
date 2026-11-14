import { describe, expect, it } from 'vitest';

import { nextUsageMonth } from '../analytics/months';
import { movementCostDocSchema, usageMonthDocSchema } from './analytics';

const ts = (ms = Date.UTC(2026, 10, 5)) => ({
  seconds: Math.floor(ms / 1000),
  nanoseconds: 0,
  toMillis: () => ms,
});
const ITEM = 'a'.repeat(20);

describe('movementCosts (D-195)', () => {
  const doc = {
    itemId: ITEM,
    at: ts(),
    unitCostMinor: 1250,
    currency: 'CAD',
    usedCostMinor: 3750,
    receivedCostMinor: 0,
  };

  it('a priced and an unpriced change; a correction may be negative', () => {
    expect(movementCostDocSchema.safeParse(doc).success).toBe(true);
    expect(
      movementCostDocSchema.safeParse({
        ...doc,
        unitCostMinor: null,
        currency: null,
        usedCostMinor: 0,
      }).success,
    ).toBe(true);
    expect(movementCostDocSchema.safeParse({ ...doc, usedCostMinor: -1250 }).success).toBe(true);
  });

  it('refuses floats, unknown fields, an unknown currency and a cost over the cap', () => {
    expect(movementCostDocSchema.safeParse({ ...doc, usedCostMinor: 37.5 }).success).toBe(false);
    expect(movementCostDocSchema.safeParse({ ...doc, note: 'x' }).success).toBe(false);
    expect(movementCostDocSchema.safeParse({ ...doc, currency: 'XYZ' }).success).toBe(false);
    expect(movementCostDocSchema.safeParse({ ...doc, unitCostMinor: 100_000_001 }).success).toBe(
      false,
    );
  });
});

describe('usageMonths (D-195)', () => {
  const fields = nextUsageMonth(null, {
    itemId: ITEM,
    month: '2026-11',
    day: '05',
    unit: 'box',
    currency: 'CAD',
    used: 3,
    received: 0,
    cost: { usedCostMinor: 3750, receivedCostMinor: 0 },
  });

  it('what nextUsageMonth makes is a valid document', () => {
    expect(usageMonthDocSchema.safeParse({ ...fields, updatedAt: ts() }).success).toBe(true);
  });

  it('refuses a bad month or day key, and more than 31 days', () => {
    const doc = { ...fields, updatedAt: ts() };
    expect(usageMonthDocSchema.safeParse({ ...doc, month: '2026-13' }).success).toBe(false);
    expect(usageMonthDocSchema.safeParse({ ...doc, month: '2026-1' }).success).toBe(false);
    expect(
      usageMonthDocSchema.safeParse({ ...doc, days: { '32': { used: 1, usedCostMinor: 0 } } })
        .success,
    ).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => [
        String(i + 1).padStart(2, '0'),
        { used: 1, usedCostMinor: 0 },
      ]),
    );
    expect(usageMonthDocSchema.safeParse({ ...doc, days: many }).success).toBe(true);
  });
});
