import { describe, expect, it } from 'vitest';

import { addQuantities, fitsPrecision, isPrecision, roundToPrecision } from './precision';

describe('quantity precision (FR-INV-02, D-007)', () => {
  it('isPrecision: integers 0–3 only', () => {
    expect([0, 1, 2, 3].every(isPrecision)).toBe(true);
    for (const bad of [-1, 4, 1.5, '2', null]) expect(isPrecision(bad)).toBe(false);
  });

  it.each([
    [5, 0, true],
    [5.5, 0, false],
    [2.5, 1, true],
    [1.25, 1, false],
    [1.25, 2, true],
    [1.1, 2, true],
    [0.125, 3, true],
    [0.1 + 0.2, 1, true],
    [0.0001, 3, false],
    [-3.75, 2, true],
    [Number.NaN, 2, false],
    [Number.POSITIVE_INFINITY, 0, false],
    [2_000_000_000, 0, false],
  ] as const)('fitsPrecision(%s, %i) is %s', (value, precision, fits) => {
    expect(fitsPrecision(value, precision)).toBe(fits);
  });

  it.each([
    [2.345, 2, 2.35],
    [-2.345, 2, -2.35],
    [1.005, 2, 1.01],
    [2.5, 0, 3],
    [-2.5, 0, -3],
    [0.0004, 3, 0],
    [-0.0004, 3, 0],
    [12.3456, 3, 12.346],
  ] as const)('roundToPrecision(%s, %i) = %s', (value, precision, rounded) => {
    expect(roundToPrecision(value, precision)).toBe(rounded);
  });

  it('roundToPrecision never returns -0 and refuses non-finite values', () => {
    expect(Object.is(roundToPrecision(-0.0001, 2), 0)).toBe(true);
    expect(() => roundToPrecision(Number.NaN, 2)).toThrow(RangeError);
  });

  it('addQuantities is exact at the precision', () => {
    expect(addQuantities(0.1, 0.2, 1)).toBe(0.3);
    expect(addQuantities(1.1, 2.2, 2)).toBe(3.3);
    expect(addQuantities(10, -10, 0)).toBe(0);
    expect(Object.is(addQuantities(-0.5, 0.5, 1), 0)).toBe(true);
    expect(addQuantities(0.125, 0.125, 3)).toBe(0.25);
  });

  it('addQuantities refuses inputs that do not fit the precision', () => {
    expect(() => addQuantities(0.15, 1, 1)).toThrow(RangeError);
  });
});
