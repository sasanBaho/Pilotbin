import { MAX_PRECISION } from '../schemas/common';

/**
 * Quantity precision, first version (FR-INV-02, D-007): an item allows 0–3 decimal places, and
 * every stored quantity must fit its item's precision exactly. Arithmetic goes through scaled
 * integers so 0.1 + 0.2 is 0.3, not 0.30000000000000004.
 */
export type Precision = 0 | 1 | 2 | 3;

const SCALE: Record<Precision, number> = { 0: 1, 1: 10, 2: 100, 3: 1000 };

/** Largest absolute quantity we store; far below Number.MAX_SAFE_INTEGER / 1000. */
export const MAX_QUANTITY = 1_000_000_000;

export function isPrecision(value: unknown): value is Precision {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_PRECISION;
}

/** `value` scaled to an integer number of the precision's smallest steps, or null if it isn't one. */
function scaled(value: number, precision: Precision): number | null {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_QUANTITY) return null;
  const steps = value * SCALE[precision];
  const rounded = Math.round(steps);
  // Tolerate binary noise (1.1 * 100 = 110.00000000000001), nothing more.
  return Math.abs(steps - rounded) <= 1e-6 ? rounded : null;
}

/** Whether `value` is a finite quantity with at most `precision` decimal places. */
export function fitsPrecision(value: number, precision: Precision): boolean {
  return scaled(value, precision) !== null;
}

/** Rounds half away from zero to `precision` places (2.345 → 2.35, −2.345 → −2.35). */
export function roundToPrecision(value: number, precision: Precision): number {
  if (!Number.isFinite(value)) throw new RangeError('Quantity must be finite');
  const scale = SCALE[precision];
  // toPrecision(15) removes binary noise first, so 2.345 really rounds up.
  const clean = Number((Math.abs(value) * scale).toPrecision(15));
  const result = (Math.sign(value) * Math.round(clean)) / scale;
  return Object.is(result, -0) ? 0 : result;
}

/** a + b, exactly, at `precision`; both must already fit it. */
export function addQuantities(a: number, b: number, precision: Precision): number {
  const x = scaled(a, precision);
  const y = scaled(b, precision);
  if (x === null || y === null) throw new RangeError('Quantity does not fit the precision');
  const sum = (x + y) / SCALE[precision];
  return Object.is(sum, -0) ? 0 : sum;
}
