import { describe, expect, it } from 'vitest';

import { correctionCost, quantityCostMinor, usageCost } from './cost';

describe('quantityCostMinor: integer minor units, rounded once, half away from zero (D-195)', () => {
  it('whole quantities are exact', () => {
    expect(quantityCostMinor(3, 0, 1250)).toBe(3750);
    expect(quantityCostMinor(0, 0, 1250)).toBe(0);
    expect(quantityCostMinor(5, 0, 0)).toBe(0);
  });

  it('decimal quantities, rounded half away from zero', () => {
    expect(quantityCostMinor(1.25, 2, 333)).toBe(416); // 416.25
    expect(quantityCostMinor(0.5, 1, 3)).toBe(2); // 1.5 → 2
    expect(quantityCostMinor(-0.5, 1, 3)).toBe(-2); // −1.5 → −2
    expect(quantityCostMinor(0.001, 3, 499)).toBe(0); // 0.499 → 0
    expect(quantityCostMinor(0.001, 3, 500)).toBe(1); // 0.5 → 1
  });

  it('no float drift: 0.1 + 0.2 kg priced as 0.3 kg', () => {
    expect(quantityCostMinor(0.1 + 0.2, 1, 100)).toBe(30);
    expect(quantityCostMinor(1.1, 2, 100)).toBe(110);
  });

  it('beyond a safe integer: unpriced (null), never a wrong number (Q11)', () => {
    expect(quantityCostMinor(1_000_000_000, 0, 100_000_000)).toBeNull(); // 1e17
    expect(quantityCostMinor(90_000_000, 0, 100_000_000)).toBe(9_000_000_000_000_000);
  });

  it('refuses a cost that is not a non-negative integer', () => {
    expect(() => quantityCostMinor(1, 0, -1)).toThrow(RangeError);
    expect(() => quantityCostMinor(1, 0, 1.5)).toThrow(RangeError);
  });
});

describe('usageCost and correctionCost', () => {
  it('prices used and received separately', () => {
    expect(usageCost({ used: 2, received: 0 }, 0, 1999)).toEqual({
      usedCostMinor: 3998,
      receivedCostMinor: 0,
    });
    expect(usageCost({ used: 1_000_000_000, received: 0 }, 0, 100_000_000)).toBeNull();
  });

  it('a correction is the difference of two rounded costs, so the month ends exact', () => {
    // Used 0.5 at 1¢ was priced 1¢ (0.5 → 1); corrected to 0.3 (0.3 → 0): −1¢.
    const correction = correctionCost({ used: 0.5, received: 0 }, { used: 0.3, received: 0 }, 1, 1);
    expect(correction).toEqual({ usedCostMinor: -1, receivedCostMinor: 0 });
    // The cost of the difference alone (−0.2 → 0) would have left 1¢ behind.
    expect(quantityCostMinor(-0.2, 1, 1)).toBe(0);
    expect(Object.is(quantityCostMinor(-0.2, 1, 1), -0)).toBe(false);
    // From "used 5" to "added 1" at $3.33: used −16.65, received +3.33.
    expect(correctionCost({ used: 5, received: 0 }, { used: 0, received: 1 }, 0, 333)).toEqual({
      usedCostMinor: -1665,
      receivedCostMinor: 333,
    });
  });
});
