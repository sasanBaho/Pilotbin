import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearPendingItem,
  PENDING_ITEM_KEY,
  PENDING_ITEM_MAX_AGE_MS,
  readPendingItem,
  savePendingItem,
} from './pending-item';

const ID = 'abcDEF0123456789wxyz';
const NOW = 1_800_000_000_000;

beforeEach(() => {
  sessionStorage.clear();
  clearPendingItem();
});

describe('the pending scanned item (D-179)', () => {
  it('kept in this tab only, and read back', () => {
    savePendingItem(ID, NOW);
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).not.toBeNull();
    expect(localStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
    expect(readPendingItem(NOW + 1000)).toBe(ID);
  });

  it('an invalid ID is never saved', () => {
    savePendingItem('nope', NOW);
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
  });

  it('dropped after an hour, and cleared when read', () => {
    savePendingItem(ID, NOW);
    expect(readPendingItem(NOW + PENDING_ITEM_MAX_AGE_MS)).toBe(ID);
    expect(readPendingItem(NOW + PENDING_ITEM_MAX_AGE_MS + 1)).toBeNull();
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
  });

  it.each([
    ['not JSON', '{'],
    ['a bad ID', JSON.stringify({ itemId: '../x', savedAt: NOW })],
    ['no time', JSON.stringify({ itemId: ID })],
    ['from the future', JSON.stringify({ itemId: ID, savedAt: NOW + 120_000 })],
    ['null', 'null'],
  ])('%s: null, and cleared', (_label, raw) => {
    sessionStorage.setItem(PENDING_ITEM_KEY, raw);
    expect(readPendingItem(NOW)).toBeNull();
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
  });

  it('cleared on request', () => {
    savePendingItem(ID, NOW);
    clearPendingItem();
    expect(readPendingItem(NOW)).toBeNull();
  });
});
