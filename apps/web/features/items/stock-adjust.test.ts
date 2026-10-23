import { describe, expect, it } from 'vitest';

import {
  adjustMessage,
  changeLine,
  noteCounter,
  parseAmount,
  quantityError,
  resultNotice,
  saveLabel,
  shifted,
  stepQuantity,
  toApplyChange,
  toCount,
  toKeepTotal,
  typedQuantity,
} from './stock-adjust';

/** The Update dialog's rules (D-087), without the page. */
const result = (previousQuantity: number, newQuantity: number) => ({
  movementId: `mv_${'A'.repeat(20)}`,
  applied: true,
  previousQuantity,
  newQuantity,
  delta: Math.round((newQuantity - previousQuantity) * 1000) / 1000,
  quantity: newQuantity,
  lowStock: false,
});

describe('the quantity', () => {
  it('reads plain numbers, and a decimal comma as a point', () => {
    expect(parseAmount(' 12 ')).toBe(12);
    expect(parseAmount('2,5')).toBe(2.5);
    expect(parseAmount('')).toBeUndefined();
    expect(parseAmount('-2')).toBeNaN();
  });

  it('says what is wrong, in plain words; 0 is a quantity', () => {
    expect(quantityError('', 0)).toBe('Enter the quantity.');
    expect(quantityError('abc', 0)).toBe('Enter a number, like 12 or 3.5.');
    expect(quantityError('0', 0)).toBeUndefined();
    expect(quantityError('1.5', 0)).toBe('Use a whole number (this item has no decimals).');
    expect(quantityError('1.25', 1)).toBe('Use at most 1 decimal.');
    expect(quantityError('2000000000', 0)).toBe('That number is too large.');
    expect(typedQuantity('2,5', 1)).toBe(2.5);
    expect(typedQuantity('2,55', 1)).toBeNull();
  });

  it('steppers move by 1, exactly, never below 0', () => {
    expect(stepQuantity('12', -1, 0)).toBe('11');
    expect(stepQuantity('0', -1, 0)).toBe('0');
    expect(stepQuantity('0.2', 1, 1)).toBe('1.2');
    expect(stepQuantity('abc', 1, 0)).toBe('1');
  });
});

describe('the live line names the change by its direction', () => {
  it('"Used", "Added", or a confirmation when unchanged; Save says "Confirm" then', () => {
    expect(changeLine(12, 11, 0, 'box')).toBe('Used 1 box: 12 → 11 box');
    expect(changeLine(12, 15, 0, 'box')).toBe('Added 3 box: 12 → 15 box');
    expect(changeLine(12, 12, 0, 'box')).toBe('Confirm quantity 12 box');
    expect(changeLine(0.3, 0.1, 1, 'kg')).toBe('Used 0.2 kg: 0.3 → 0.1 kg');
    expect(saveLabel(12, 12)).toBe('Confirm');
    expect(saveLabel(12, 11)).toBe('Save');
    expect(saveLabel(12, null)).toBe('Save');
  });
});

describe('what is sent', () => {
  it('Save: always a count with the quantity it opened at; a blank note is left out', () => {
    expect(toCount(11, 12, '')).toEqual({ mode: 'set', quantity: 11, expectedQuantity: 12 });
    expect(toCount(11, 12, '  Spilled  ')).toEqual({
      mode: 'set',
      quantity: 11,
      expectedQuantity: 12,
      note: 'Spilled',
    });
  });

  it('"Keep my total" drops the expected quantity; "Apply my change" sends the difference', () => {
    expect(toKeepTotal(11, 'x')).toEqual({ mode: 'set', quantity: 11, note: 'x' });
    expect(toApplyChange(-1, '')).toEqual({ mode: 'delta', delta: -1 });
    expect(shifted(10, -1, 0)).toBe(9);
    expect(shifted(0.1, 0.2, 2)).toBe(0.3);
  });
});

describe('the notice and the counter', () => {
  it('from what the server did', () => {
    expect(resultNotice(result(12, 10), 0, 'box')).toBe('Used 2 box. Now 10 box.');
    expect(resultNotice(result(10, 13), 0, 'box')).toBe('Added 3 box. Now 13 box.');
    expect(resultNotice(result(13, 13), 0, 'box')).toBe('Confirmed 13 box.');
  });

  it('counts the note against 200', () => {
    expect(noteCounter('')).toBe('0/200');
    expect(noteCounter('Spilled')).toBe('7/200');
  });
});

describe('refusals', () => {
  const error = (code: string, details?: object) =>
    Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

  it('negative stock and the rate limit in plain words, the wait included', () => {
    expect(adjustMessage(error('NEGATIVE_STOCK_NOT_ALLOWED'), 'Tiramisu')).toBe(
      "There isn't that much “Tiramisu” in stock: this would take it below 0. Check the quantity and try again.",
    );
    expect(adjustMessage(error('RATE_LIMITED', { retryAfterSeconds: 42 }), 'Tiramisu')).toBe(
      'Too many attempts. Try again in 42 seconds.',
    );
  });
});
