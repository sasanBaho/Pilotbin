import { describe, expect, it } from 'vitest';

import { stockMovementDocSchema } from '../schemas/movements';
import { adjustStockInputSchema, correctMovementInputSchema } from '../schemas/stock';
import { applyAdjustment, becomesLow, isLowStock, isOutOfStock } from './stock';

/** Stock rules (D-083): low, out, the one event, and the adjustment arithmetic. */
describe('low and out of stock', () => {
  it('low: a minimum is set and the quantity is at or below it', () => {
    expect(isLowStock(4, 4)).toBe(true);
    expect(isLowStock(3.99, 4)).toBe(true);
    expect(isLowStock(4.01, 4)).toBe(false);
    expect(isLowStock(0, 0)).toBe(true);
  });

  it('with no minimum an item is never low, at 0 or below', () => {
    for (const q of [10, 0, -5]) expect(isLowStock(q, null)).toBe(false);
  });

  it('out of stock: 0 or below, minimum or not', () => {
    expect(isOutOfStock(0)).toBe(true);
    expect(isOutOfStock(-1)).toBe(true);
    expect(isOutOfStock(0.001)).toBe(false);
  });

  it('becomes low only on the step from not low to low', () => {
    expect(becomesLow(5, 4, 4)).toBe(true);
    expect(becomesLow(5, 0, 4)).toBe(true);
    expect(becomesLow(4, 3, 4)).toBe(false); // already low
    expect(becomesLow(3, 6, 4)).toBe(false); // going up
    expect(becomesLow(6, 5, 4)).toBe(false); // still above
    expect(becomesLow(5, -3, null)).toBe(false); // no minimum: never
  });
});

describe('applyAdjustment', () => {
  it('adds a change exactly at the precision: 0.1 + 0.2 is 0.3', () => {
    expect(applyAdjustment(0.1, { mode: 'delta', delta: 0.2 }, 2, false)).toEqual({
      ok: true,
      newQuantity: 0.3,
      delta: 0.2,
    });
    expect(applyAdjustment(12, { mode: 'delta', delta: -2 }, 0, false)).toEqual({
      ok: true,
      newQuantity: 10,
      delta: -2,
    });
  });

  it('a count replaces the quantity; its delta is the difference, 0 when it matches', () => {
    expect(applyAdjustment(15, { mode: 'set', quantity: 14 }, 0, false)).toEqual({
      ok: true,
      newQuantity: 14,
      delta: -1,
    });
    expect(applyAdjustment(2.5, { mode: 'set', quantity: 2.5 }, 1, false)).toEqual({
      ok: true,
      newQuantity: 2.5,
      delta: 0,
    });
    expect(applyAdjustment(1.1, { mode: 'set', quantity: 3.3 }, 1, false)).toMatchObject({
      delta: 2.2,
    });
  });

  it('refuses more decimals than the item has', () => {
    expect(applyAdjustment(3, { mode: 'delta', delta: 0.5 }, 0, false)).toEqual({
      ok: false,
      reason: 'precision',
    });
    expect(applyAdjustment(3, { mode: 'set', quantity: 1.25 }, 1, false)).toEqual({
      ok: false,
      reason: 'precision',
    });
  });

  it('refuses a result beyond the largest quantity', () => {
    expect(applyAdjustment(999_999_999, { mode: 'delta', delta: 999_999_999 }, 0, false)).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });

  it('negative stock off: a result below 0 that is lower than before is refused', () => {
    expect(applyAdjustment(3, { mode: 'delta', delta: -4 }, 0, false)).toEqual({
      ok: false,
      reason: 'negative',
    });
    expect(applyAdjustment(3, { mode: 'delta', delta: -3 }, 0, false)).toMatchObject({
      ok: true,
      newQuantity: 0,
    });
    // Already negative (the setting was turned off later): raising it is allowed, lowering not.
    expect(applyAdjustment(-5, { mode: 'delta', delta: 2 }, 0, false)).toMatchObject({
      ok: true,
      newQuantity: -3,
    });
    expect(applyAdjustment(-5, { mode: 'delta', delta: -1 }, 0, false)).toEqual({
      ok: false,
      reason: 'negative',
    });
  });

  it('negative stock on: a change may go below 0', () => {
    expect(applyAdjustment(3, { mode: 'delta', delta: -5 }, 0, true)).toEqual({
      ok: true,
      newQuantity: -2,
      delta: -5,
    });
  });

  it('many small changes land exactly where their sum says (no float drift)', () => {
    let q = 0;
    for (let i = 0; i < 1000; i += 1) {
      const outcome = applyAdjustment(
        q,
        { mode: 'delta', delta: i % 2 === 0 ? 0.1 : -0.07 },
        2,
        false,
      );
      if (!outcome.ok) throw new Error(`refused at step ${String(i)}`);
      q = outcome.newQuantity;
    }
    // 500 × 0.1 − 500 × 0.07; plain float addition gives 15.000000000000135 or similar.
    expect(q).toBe(15);
  });
});

describe('adjustStock input', () => {
  const base = {
    companyId: 'a'.repeat(32),
    itemId: 'itemAAAAAAAAAAAAAAA1',
    requestId: '00000000-0000-4000-8000-000000000001',
  };
  const ok = (value: unknown) => adjustStockInputSchema.safeParse(value).success;

  it('a change needs a non-zero delta and nothing else', () => {
    expect(ok({ ...base, mode: 'delta', delta: -2 })).toBe(true);
    expect(ok({ ...base, mode: 'delta', delta: 0 })).toBe(false);
    expect(ok({ ...base, mode: 'delta' })).toBe(false);
    expect(ok({ ...base, mode: 'delta', delta: 1, quantity: 3 })).toBe(false);
    expect(ok({ ...base, mode: 'delta', delta: 1, expectedQuantity: 3 })).toBe(false);
  });

  it('a count needs a quantity of 0 or more; the expected quantity is optional', () => {
    expect(ok({ ...base, mode: 'set', quantity: 14 })).toBe(true);
    expect(ok({ ...base, mode: 'set', quantity: 0, expectedQuantity: -2 })).toBe(true);
    expect(ok({ ...base, mode: 'set', quantity: -1 })).toBe(false);
    expect(ok({ ...base, mode: 'set' })).toBe(false);
    expect(ok({ ...base, mode: 'set', quantity: 1, delta: 1 })).toBe(false);
  });

  it('refuses unknown fields and other modes', () => {
    expect(ok({ ...base, mode: 'delta', delta: 1, reason: 'spilled' })).toBe(false);
    expect(ok({ ...base, mode: 'correct', delta: 1 })).toBe(false);
  });
});

describe('the note (D-086)', () => {
  const base = {
    companyId: 'a'.repeat(32),
    itemId: 'itemAAAAAAAAAAAAAAA1',
    requestId: '00000000-0000-4000-8000-000000000001',
    mode: 'delta',
    delta: -1,
  };
  const parse = (note: unknown) => adjustStockInputSchema.safeParse({ ...base, note });

  it('optional, plain single-line text, at most 200 characters, whitespace tidied', () => {
    expect(adjustStockInputSchema.safeParse(base).success).toBe(true);
    expect(parse('  Spilled   two ').data?.note).toBe('Spilled two');
    expect(parse('a'.repeat(200)).success).toBe(true);
    expect(parse('a'.repeat(201)).success).toBe(false);
    expect(parse('').success).toBe(false);
    expect(parse('bad\u0000byte').success).toBe(false);
    expect(parse('right-to-left \u202e override').success).toBe(false);
    expect(parse(42).success).toBe(false);
  });

  it('markup is just text: stored as written, never interpreted', () => {
    expect(parse('<b>bold</b> <script>alert(1)</script>').data?.note).toBe(
      '<b>bold</b> <script>alert(1)</script>',
    );
  });
});

describe('correctMovement input (D-091)', () => {
  const base = {
    companyId: 'a'.repeat(32),
    movementId: `mv_${'A'.repeat(20)}`,
    requestId: '00000000-0000-4000-8000-000000000001',
    intendedDelta: -3,
    note: 'Recounted the shelf',
  };
  const ok = (value: unknown) => correctMovementInputSchema.safeParse(value).success;

  it('needs a note: 1–200 characters of plain text', () => {
    expect(ok(base)).toBe(true);
    expect(ok({ ...base, note: undefined })).toBe(false);
    expect(ok({ ...base, note: '   ' })).toBe(false);
    expect(ok({ ...base, note: 'a'.repeat(201) })).toBe(false);
  });

  it('names a manual or initial movement; 0 is a valid intended change (an undo)', () => {
    expect(ok({ ...base, movementId: `init_${'B'.repeat(20)}` })).toBe(true);
    expect(ok({ ...base, movementId: `corr_mv_${'A'.repeat(20)}` })).toBe(false);
    expect(ok({ ...base, movementId: 'mv_short' })).toBe(false);
    expect(ok({ ...base, intendedDelta: 0 })).toBe(true);
  });
});

describe('a correction movement (D-091)', () => {
  const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
  const correction = {
    itemId: 'itemAAAAAAAAAAAAAAA1',
    itemName: 'Tiramisu',
    unit: 'box',
    previousQuantity: 8,
    newQuantity: 10,
    delta: 2,
    source: { type: 'correction', refId: `mv_${'A'.repeat(20)}` },
    correctsMovementId: `mv_${'A'.repeat(20)}`,
    performedBy: 'alice',
    performedByName: 'Alice',
    requestId: '00000000-0000-4000-8000-000000000001',
    note: 'Recounted',
    createdAt: ts,
  };
  const ok = (value: unknown) => stockMovementDocSchema.safeParse(value).success;

  it('names the movement it corrects in both places, and only corrections name one', () => {
    expect(ok(correction)).toBe(true);
    expect(ok({ ...correction, correctsMovementId: `mv_${'B'.repeat(20)}` })).toBe(false);
    expect(ok({ ...correction, correctsMovementId: undefined })).toBe(false);
    expect(ok({ ...correction, source: { type: 'manual' } })).toBe(false);
  });
});
