import type { StockMovementDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { describeMovement, stockLine } from './describe-movement';

/** History sentences and stock lines for movements (D-083, D-085, D-100). */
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
    [{}, 'used 2 box of “Tiramisu”'],
    [{ previousQuantity: 10, newQuantity: 15, delta: 5 }, 'added 5 box to “Tiramisu”'],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 11, delta: -1 },
      'used 1 box of “Tiramisu”',
    ],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 15, delta: 3 },
      'added 3 box to “Tiramisu”',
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
      'added the item “Tiramisu”',
    ],
    [
      { previousQuantity: 1.5, newQuantity: 1.25, delta: -0.25, unit: 'kg' },
      'used 0.25 kg of “Tiramisu”',
    ],
  ])('%j', (extra, text) => {
    expect(describeMovement(movement(extra))).toEqual({ actor: 'Bob Employee', text });
  });

  it('uses the names recorded on the movement, and "Someone" when none was', () => {
    expect(describeMovement(movement({ performedByName: '' })).actor).toBe('Someone');
  });
});

describe('corrections (D-091)', () => {
  const original = movement({ previousQuantity: 12, newQuantity: 7, delta: -5 });
  const correction = movement({
    source: { type: 'correction', refId: 'mv_orig' },
    correctsMovementId: 'mv_orig',
    mode: undefined,
    performedBy: 'sasan',
    performedByName: 'Sasan Baho',
    previousQuantity: 7,
    newQuantity: 9,
    delta: 2,
  });
  const at = Date.UTC(2026, 9, 23, 14, 15);

  it('says what the change was and what it should have been, when the original is loaded', () => {
    expect(
      describeMovement(correction, {
        original: { movement: original, at },
        timeZone: 'America/Toronto',
      }),
    ).toEqual({
      actor: 'Sasan Baho',
      text: 'corrected Bob Employee’s change from Fri 23 Oct, 10:15: used 5 box → used 3 box',
    });
  });

  it('an undo reads "no change"; the starting quantity has its own sentence', () => {
    const undo = { ...correction, delta: 5, newQuantity: 12 };
    expect(
      describeMovement(undo, { original: { movement: original, at }, timeZone: 'UTC' }).text,
    ).toBe('corrected Bob Employee’s change from Fri 23 Oct, 14:15: used 5 box → no change');
    const start = movement({
      source: { type: 'initial' },
      mode: undefined,
      previousQuantity: 0,
      newQuantity: 12,
      delta: 12,
    });
    const fix = { ...correction, delta: -2, previousQuantity: 7, newQuantity: 5 };
    expect(describeMovement(fix, { original: { movement: start, at } }).text).toBe(
      'corrected the starting quantity of “Tiramisu”: 12 box → 10 box',
    );
  });

  it('without the original loaded, it still says what it did', () => {
    expect(describeMovement(correction).text).toBe('corrected an earlier change to “Tiramisu”');
  });
});

describe('stockLine (D-100)', () => {
  it.each([
    [{}, '−2 → 10 box'],
    [{ previousQuantity: 10, newQuantity: 15, delta: 5 }, '+5 → 15 box'],
    [{ mode: 'set' as const, previousQuantity: 12, newQuantity: 11, delta: -1 }, '−1 → 11 box'],
    [{ mode: 'set' as const, previousQuantity: 12, newQuantity: 15, delta: 3 }, '+3 → 15 box'],
    [
      { mode: 'set' as const, previousQuantity: 12, newQuantity: 12, delta: 0 },
      'No change, 12 box',
    ],
    [
      {
        source: { type: 'initial' as const },
        mode: undefined,
        previousQuantity: 0,
        newQuantity: 10,
        delta: 10,
      },
      'Started at 10 box',
    ],
    [{ previousQuantity: 1.5, newQuantity: 1.25, delta: -0.25, unit: 'kg' }, '−0.25 → 1.25 kg'],
    [
      {
        source: { type: 'correction' as const, refId: 'mv_orig' },
        correctsMovementId: 'mv_orig',
        mode: undefined,
        previousQuantity: 7,
        newQuantity: 9,
        delta: 2,
      },
      '+2 → 9 box',
    ],
  ])('%j → %s', (extra, line) => {
    expect(stockLine(movement(extra))).toBe(line);
  });

  it('the minus is a real minus sign (U+2212), not a hyphen', () => {
    expect(stockLine(movement({})).codePointAt(0)).toBe(0x2212);
  });
});
