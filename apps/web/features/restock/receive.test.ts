import { describe, expect, it } from 'vitest';

import {
  defaultComplete,
  isLastReceipt,
  receivedNotice,
  receivedProblem,
  stillToCome,
  type OrderState,
} from './receive';

const order = (patch: Partial<OrderState> = {}): OrderState => ({
  orderedQuantity: 10,
  receivedQuantity: 0,
  receiptCount: 0,
  precision: 0,
  unit: 'box',
  ...patch,
});

describe('receiving (D-125 §10, D-128)', () => {
  it('the 20th delivery is the last: it must complete or close the order', () => {
    expect(isLastReceipt({ receiptCount: 18 })).toBe(false);
    expect(isLastReceipt({ receiptCount: 19 })).toBe(true);
    // Yes, whatever the quantity, on the 20th.
    expect(defaultComplete(order({ receiptCount: 19 }), 1)).toBe(true);
  });

  it('what is left, prefilled; nothing without an ordered quantity or when it all came', () => {
    expect(stillToCome(order({ receivedQuantity: 4 }))).toBe(6);
    expect(stillToCome(order({ orderedQuantity: 1.2, receivedQuantity: 0.9, precision: 1 }))).toBe(
      0.3,
    );
    expect(stillToCome(order({ receivedQuantity: 12 }))).toBeNull();
    expect(stillToCome({ ...order(), orderedQuantity: undefined })).toBeNull();
  });

  it('"complete" defaults to Yes only when this delivery reaches the ordered amount', () => {
    expect(defaultComplete(order({ receivedQuantity: 4 }), 6)).toBe(true);
    expect(defaultComplete(order({ receivedQuantity: 4 }), 5)).toBe(false);
    expect(defaultComplete({ ...order(), orderedQuantity: undefined }, 50)).toBe(false);
    expect(defaultComplete(order(), null)).toBe(false);
  });

  it('0 only closes an order that has received something, and only with Yes', () => {
    expect(receivedProblem('0', true, order())).toEqual({ error: 'Enter what arrived, above 0.' });
    expect(receivedProblem('0', false, order({ receivedQuantity: 4 }))).toEqual({
      error: 'With 0, choose Yes: it closes the order without adding stock.',
    });
    expect(receivedProblem('0', true, order({ receivedQuantity: 4 }))).toEqual({ quantity: 0 });
  });

  it('the quantity: a number at the item’s decimals; more than ordered is allowed', () => {
    expect(receivedProblem('', false, order())).toEqual({
      error: 'Enter a number above 0, in box.',
    });
    expect(receivedProblem('-1', false, order())).toEqual({
      error: 'Enter a number above 0, in box.',
    });
    expect(receivedProblem('1.5', false, order())).toEqual({ error: 'Use a whole number.' });
    expect(receivedProblem('2,5', false, order({ precision: 1 }))).toEqual({ quantity: 2.5 });
    expect(receivedProblem('40', true, order())).toEqual({ quantity: 40 });
  });

  it('the notice says what arrived and whether the order is complete', () => {
    expect(receivedNotice(6, false, order())).toBe('Received 6 box. More is coming.');
    expect(receivedNotice(6, true, order())).toBe('Received 6 box. The order is complete.');
    expect(receivedNotice(0, true, order())).toBe('The order is closed.');
  });
});
