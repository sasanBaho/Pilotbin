import type { StockMovementDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { describeMovement } from './describe-movement';

/** History sentences for movements (D-083, D-085). */
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const movement = (extra: Partial<StockMovementDoc>): StockMovementDoc => ({
  itemId: 'itemAAAAAAAAAAAAAAA1',
  itemName: 'Tiramisu',
  unit: 'box',
  previousQuantity: 12,
  newQuantity: 10,
  delta: -2,
  source: { type: 'manual' },
  mode: 'delta',
  performedBy: 'bobUid',
  performedByName: 'Bob Employee',
  requestId: '00000000-0000-4000-8000-000000000001',
  createdAt: ts,
  ...extra,
});

describe('describeMovement', () => {
  it.each([
    [{}, 'used 2 box of “Tiramisu” (12 → 10)'],
    [{ previousQuantity: 10, newQuantity: 15, delta: 5 }, 'added 5 box to “Tiramisu” (10 → 15)'],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 11, delta: -1 },
      'used 1 box of “Tiramisu” (12 → 11)',
    ],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 15, delta: 3 },
      'added 3 box to “Tiramisu” (12 → 15)',
    ],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 12, delta: 0 },
      'confirmed “Tiramisu”: 12 box',
    ],
    [
      {
        source: { type: 'initial' as const },
        mode: undefined,
        previousQuantity: 0,
        newQuantity: 10,
        delta: 10,
      },
      'added the item “Tiramisu” (10 box)',
    ],
    [
      { previousQuantity: 1.5, newQuantity: 1.25, delta: -0.25, unit: 'kg' },
      'used 0.25 kg of “Tiramisu” (1.5 → 1.25)',
    ],
  ])('%j', (extra, text) => {
    expect(describeMovement(movement(extra))).toEqual({ actor: 'Bob Employee', text });
  });

  it('uses the names recorded on the movement, and "Someone" when none was', () => {
    expect(describeMovement(movement({ performedByName: '' })).actor).toBe('Someone');
  });
});
