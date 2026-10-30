import type { StockMovementDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  amountError,
  correctionChange,
  correctionLine,
  correctMessage,
  intendedDelta,
  isCorrectable,
  noteError,
  recorded,
} from './correct-movement';

/** The Correct dialog's rules (D-091), without the page. */
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const movement = (extra: Partial<StockMovementDoc>): StockMovementDoc => ({
  itemId: 'itemAAAAAAAAAAAAAAA1',
  itemName: 'Tiramisu',
  unit: 'box',
  previousQuantity: 12,
  newQuantity: 7,
  delta: -5,
  source: { type: 'manual' },
  mode: 'delta',
  performedBy: 'bob',
  performedByName: 'Bob Employee',
  requestId: '00000000-0000-4000-8000-000000000001',
  createdAt: ts,
  ...extra,
});

describe('what can be corrected', () => {
  it('manual changes, counts and the initial movement; not corrections', () => {
    expect(isCorrectable(movement({}))).toBe(true);
    expect(isCorrectable(movement({ mode: 'set' }))).toBe(true);
    expect(isCorrectable(movement({ source: { type: 'initial' }, mode: undefined }))).toBe(true);
    expect(
      isCorrectable(
        movement({ source: { type: 'correction', refId: 'mv_x' }, correctsMovementId: 'mv_x' }),
      ),
    ).toBe(false);
  });

  it('a delivery is never correctable in Phase 6 (D-125): History offers no Correct on it', () => {
    expect(
      isCorrectable(movement({ source: { type: 'delivery', refId: 'reqA' }, mode: undefined })),
    ).toBe(false);
    expect(
      correctMessage(Object.assign(new Error('DELIVERY_NOT_CORRECTABLE [400]'), {}), 'Ink'),
    ).toBe('Deliveries can’t be corrected; use Update to fix the quantity.');
  });
});

describe('the intended change', () => {
  it('starts from what was recorded; used is negative, added positive; the start is absolute', () => {
    expect(recorded(movement({}))).toEqual({ direction: 'used', amount: 5 });
    expect(recorded(movement({ delta: 3 }))).toEqual({ direction: 'added', amount: 3 });
    expect(intendedDelta(movement({}), 'used', 3)).toBe(-3);
    expect(intendedDelta(movement({}), 'added', 2)).toBe(2);
    const start = movement({
      source: { type: 'initial' },
      previousQuantity: 0,
      newQuantity: 12,
      delta: 12,
    });
    expect(intendedDelta(start, 'added', 10)).toBe(10);
    // The start is a quantity, not a change: the direction plays no part.
    expect(intendedDelta(start, 'used', 10)).toBe(10);
  });

  it('the correction is intended minus recorded, exactly', () => {
    expect(correctionChange(movement({}), -3, 0)).toBe(2);
    expect(correctionChange(movement({}), 0, 0)).toBe(5); // undo
    expect(correctionChange(movement({ delta: -0.3 }), -0.1, 1)).toBe(0.2);
  });

  it('the live line, and when there is nothing to correct', () => {
    expect(correctionLine(2, 7, 0, 'box')).toBe('Correction: +2 box, 7 → 9 box');
    expect(correctionLine(-2, 7, 0, 'box')).toBe('Correction: −2 box, 7 → 5 box');
    expect(correctionLine(0, 7, 0, 'box')).toBe('That’s what was recorded: nothing to correct.');
  });

  it('the amount and the required note, in plain words', () => {
    expect(amountError('', 0)).toBe('Enter the amount.');
    expect(amountError('1.5', 0)).toBe('Use a whole number (this item has no decimals).');
    expect(amountError('0', 0)).toBeUndefined();
    expect(noteError('  ')).toBe('Say why you’re correcting it.');
    expect(noteError('Recounted')).toBeUndefined();
  });

  it('refusals', () => {
    const error = (code: string) => new Error(`${code} [409]`);
    expect(correctMessage(error('ALREADY_CORRECTED'), 'Tiramisu')).toBe(
      'This change has already been corrected. Reload the page to see the correction.',
    );
    expect(correctMessage(error('NEGATIVE_STOCK_NOT_ALLOWED'), 'Tiramisu')).toBe(
      'This correction would take “Tiramisu” below 0. Check the amount.',
    );
  });
});
