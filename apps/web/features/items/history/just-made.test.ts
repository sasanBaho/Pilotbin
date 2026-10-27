import type { ItemDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { describeMovement } from './describe-movement';
import { justMade } from './just-made';

/** A save this page made, shown in History before any read (D-084); an answer labelled (D-109). */
const item = { name: 'Black ink', unit: 'each' } as unknown as ItemDoc;
const result = {
  movementId: `mv_${'A'.repeat(20)}`,
  applied: true,
  previousQuantity: 14,
  newQuantity: 14,
  delta: 0,
  quantity: 14,
  lowStock: false,
};

describe('justMade', () => {
  it('an answer carries its request, so History labels it at once', () => {
    const made = justMade(result, 'set', undefined, item, 'itemA', 'bob', 'Sam Staff', 'req1');
    expect(made.kind === 'movement' && made.movement.confirm).toEqual({ requestId: 'req1' });
    expect(made.kind === 'movement' && describeMovement(made.movement).text).toBe(
      'confirmed 14 each',
    );
  });

  it('an ordinary save has none', () => {
    const made = justMade(result, 'set', undefined, item, 'itemA', 'bob', 'Sam Staff');
    expect(made.kind === 'movement' && 'confirm' in made.movement).toBe(false);
  });
});
