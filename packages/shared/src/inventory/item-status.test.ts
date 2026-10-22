import { describe, expect, it } from 'vitest';

import { formatQuantity, itemStatus } from './item-status';

describe('itemStatus', () => {
  it.each([
    [{ status: 'archived', quantity: 0, lowStock: true }, 'archived'],
    [{ status: 'active', quantity: 0, lowStock: true }, 'out'],
    [{ status: 'active', quantity: -2, lowStock: false }, 'out'],
    [{ status: 'active', quantity: 3, lowStock: true }, 'low'],
    [{ status: 'active', quantity: 3, lowStock: false }, 'ok'],
  ] as const)('%j → %s', (item, status) => {
    expect(itemStatus(item)).toBe(status);
  });
});

describe('formatQuantity', () => {
  it('shows at most the item decimals, without trailing zeros', () => {
    expect(formatQuantity(3, 0, 'en-CA')).toBe('3');
    expect(formatQuantity(3.25, 2, 'en-CA')).toBe('3.25');
    expect(formatQuantity(3.5, 2, 'en-CA')).toBe('3.5');
    expect(formatQuantity(1234.5, 1, 'en-CA')).toBe('1,234.5');
    expect(formatQuantity(-2, 0, 'en-CA')).toBe('-2');
  });
});
