import { describe, expect, it } from 'vitest';

import {
  adjustMessage,
  amountError,
  parseAmount,
  previewLine,
  previewQuantity,
  resultNotice,
  stepAmount,
  toChange,
} from './stock-adjust';

/** The stock dialogs' rules (D-084), without the page. */
const result = (previousQuantity: number, newQuantity: number) => ({
  movementId: `mv_${'A'.repeat(20)}`,
  applied: true,
  previousQuantity,
  newQuantity,
  delta: Math.round((newQuantity - previousQuantity) * 1000) / 1000,
  quantity: newQuantity,
  lowStock: false,
});

describe('the amount', () => {
  it('reads plain numbers, and a decimal comma as a point', () => {
    expect(parseAmount(' 2 ')).toBe(2);
    expect(parseAmount('2,5')).toBe(2.5);
    expect(parseAmount('')).toBeUndefined();
    expect(parseAmount('-2')).toBeNaN();
    expect(parseAmount('2 box')).toBeNaN();
  });

  it('says what is wrong, in plain words', () => {
    expect(amountError('used', '', 0)).toBe('Enter how many.');
    expect(amountError('count', '', 0)).toBe('Enter the quantity you counted.');
    expect(amountError('add', 'abc', 0)).toBe('Enter a number, like 2 or 1.5.');
    expect(amountError('used', '0', 0)).toBe('Enter more than 0.');
    expect(amountError('count', '0', 0)).toBeUndefined();
    expect(amountError('used', '1.5', 0)).toBe('Use a whole number (this item has no decimals).');
    expect(amountError('used', '1.25', 1)).toBe('Use at most 1 decimal.');
    expect(amountError('used', '1.255', 2)).toBe('Use at most 2 decimals.');
    expect(amountError('add', '2000000000', 0)).toBe('That number is too large.');
    expect(amountError('used', '2,5', 1)).toBeUndefined();
  });
});

describe('the live line', () => {
  it('"12 box → 10 box" for every action; nothing while the amount is invalid', () => {
    expect(previewQuantity('used', 12, '2', 0)).toBe(10);
    expect(previewQuantity('add', 12, '5', 0)).toBe(17);
    expect(previewQuantity('count', 12, '14', 0)).toBe(14);
    expect(previewQuantity('used', 0.3, '0.1', 1)).toBe(0.2);
    expect(previewQuantity('used', 12, '', 0)).toBeNull();
    expect(previewLine(12, 10, 0, 'box')).toBe('12 box → 10 box');
    // Below 0 is shown as it would be; the server decides whether it's allowed.
    expect(previewQuantity('used', 1, '3', 0)).toBe(-2);
  });
});

describe('the steppers', () => {
  it('step by 1, exactly, never below 1 for a change or 0 for a count', () => {
    expect(stepAmount('used', '1', 1, 0)).toBe('2');
    expect(stepAmount('used', '1', -1, 0)).toBe('1');
    expect(stepAmount('count', '1', -1, 0)).toBe('0');
    expect(stepAmount('count', '0', -1, 0)).toBe('0');
    expect(stepAmount('add', '0.2', 1, 1)).toBe('1.2');
    expect(stepAmount('add', 'abc', 1, 0)).toBe('1');
    expect(stepAmount('add', '', 1, 0)).toBe('1');
  });
});

describe('what is sent', () => {
  it('used is a negative change, add a positive one, a count carries the quantity it opened at', () => {
    expect(toChange('used', '2', null)).toEqual({ mode: 'delta', delta: -2 });
    expect(toChange('add', '2,5', null)).toEqual({ mode: 'delta', delta: 2.5 });
    expect(toChange('count', '14', 12)).toEqual({
      mode: 'set',
      quantity: 14,
      expectedQuantity: 12,
    });
    // "Save anyway"
    expect(toChange('count', '14', null)).toEqual({ mode: 'set', quantity: 14 });
  });
});

describe('the notice', () => {
  it('says what happened and where the stock is now', () => {
    expect(resultNotice('used', result(12, 10), 0, 'box')).toBe('Used 2 box. Now 10 box.');
    expect(resultNotice('add', result(10, 15), 0, 'box')).toBe('Added 5 box. Now 15 box.');
    expect(resultNotice('count', result(15, 14), 0, 'box')).toBe(
      'Counted 14 box (was 15 box). Now 14 box.',
    );
    expect(resultNotice('count', result(14, 14), 0, 'box')).toBe('Counted 14 box. No change.');
    expect(resultNotice('used', result(1.5, 1.25), 2, 'kg')).toBe('Used 0.25 kg. Now 1.25 kg.');
  });
});

describe('refusals', () => {
  const error = (code: string, details?: object) =>
    Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

  it('negative stock and the rate limit in plain words, the wait included', () => {
    expect(adjustMessage(error('NEGATIVE_STOCK_NOT_ALLOWED'), 'Tiramisu')).toBe(
      "There isn't that much “Tiramisu” in stock: this would take it below 0. Check the amount, or set the counted quantity instead.",
    );
    expect(adjustMessage(error('RATE_LIMITED', { retryAfterSeconds: 42 }), 'Tiramisu')).toBe(
      'Too many attempts. Try again in 42 seconds.',
    );
    expect(adjustMessage(error('ITEM_ARCHIVED'), 'Tiramisu')).toContain('archived');
    expect(adjustMessage(new Error('network'), 'Tiramisu')).toContain('try again');
  });
});
