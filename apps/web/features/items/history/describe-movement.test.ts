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

describe('an import’s movement (D-159 §10): the numbers stay in the stock line', () => {
  const imported = { source: { type: 'import' as const, refId: 'jobAAAAAAAAAAAAAAAA1' } };
  it.each([
    [
      { ...imported, mode: 'set' as const, previousQuantity: 12, newQuantity: 20, delta: 8 },
      'replaced the stock of “Tiramisu” by import',
    ],
    [
      { ...imported, mode: 'delta' as const, previousQuantity: 12, newQuantity: 20, delta: 8 },
      'added 8 box to “Tiramisu” by import',
    ],
    [
      { ...imported, mode: 'set' as const, previousQuantity: 0, newQuantity: 0, delta: 0 },
      'replaced the stock of “Tiramisu” by import',
    ],
  ])('%#', (extra, text) => {
    expect(describeMovement(movement(extra))).toEqual({ actor: 'Bob Employee', text });
  });
});

describe('a new item’s first import movement (the owner’s staging test)', () => {
  const start = movement({
    source: { type: 'import' as const, refId: 'jobAAAAAAAAAAAAAAAA1' },
    mode: 'set' as const,
    previousQuantity: 0,
    newQuantity: 30,
    delta: 30,
    itemName: 'Gloves',
  });
  it('sets the starting stock, and its line says where it started', () => {
    expect(describeMovement(start, { startsItem: true })).toEqual({
      actor: 'Bob Employee',
      text: 'set the starting stock of “Gloves” to 30 box by import',
    });
    expect(stockLine(start, { startsItem: true })).toBe('Started at 30 box');
  });
  it('without the mark (a replace from 0 on an item that already existed), as before', () => {
    expect(describeMovement(start).text).toBe('replaced the stock of “Gloves” by import');
    expect(stockLine(start)).toBe('0 → 30 box');
  });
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
    // A delivery for an order (D-128).
    [
      {
        source: { type: 'delivery' as const, refId: 'reqAAAAAAAAAAAAAAAA1' },
        mode: undefined,
        previousQuantity: 2,
        newQuantity: 8,
        delta: 6,
      },
      'received a delivery of 6 box of “Tiramisu”',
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

describe('stockLine (D-100, amended in the 6b review: the old and the new quantity)', () => {
  it.each([
    [{}, '12 → 10 box'],
    [{ previousQuantity: 10, newQuantity: 15, delta: 5 }, '10 → 15 box'],
    [{ mode: 'set' as const, previousQuantity: 12, newQuantity: 11, delta: -1 }, '12 → 11 box'],
    [{ mode: 'set' as const, previousQuantity: 12, newQuantity: 15, delta: 3 }, '12 → 15 box'],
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
    [{ previousQuantity: 1.5, newQuantity: 1.25, delta: -0.25, unit: 'kg' }, '1.5 → 1.25 kg'],
    [
      {
        source: { type: 'correction' as const, refId: 'mv_orig' },
        correctsMovementId: 'mv_orig',
        mode: undefined,
        previousQuantity: 7,
        newQuantity: 9,
        delta: 2,
      },
      '7 → 9 box',
    ],
    // An import that replaced 4 with 2 (the owner's 6b review: the old quantity, not the change).
    [
      {
        source: { type: 'import' as const, refId: 'jobAAAAAAAAAAAAAAAA1' },
        mode: 'set' as const,
        previousQuantity: 4,
        newQuantity: 2,
        delta: -2,
        unit: 'each',
      },
      '4 → 2 each',
    ],
  ])('%j → %s', (extra, line) => {
    expect(stockLine(movement(extra))).toBe(line);
  });
});

describe('answers to a confirm request (D-109)', () => {
  const answer = { confirm: { requestId: 'reqAAAAAAAAAAAAAAAA1' } };

  it('"confirmed 14 box" when the count matched; "counted 11 box (was 14)" when it differed', () => {
    expect(
      describeMovement(
        movement({ ...answer, mode: 'set', previousQuantity: 14, newQuantity: 14, delta: 0 }),
      ),
    ).toEqual({ actor: 'Bob Employee', text: 'confirmed 14 box' });
    expect(
      describeMovement(
        movement({ ...answer, mode: 'set', previousQuantity: 14, newQuantity: 11, delta: -3 }),
      ).text,
    ).toBe('counted 11 box (was 14)');
    expect(
      describeMovement(
        movement({ ...answer, mode: 'set', previousQuantity: 14, newQuantity: 16.5, delta: 2.5 }),
      ).text,
    ).toBe('counted 16.5 box (was 14)');
  });

  it('without confirm, the same counts keep their own words', () => {
    expect(
      describeMovement(movement({ mode: 'set', previousQuantity: 14, newQuantity: 11, delta: -3 }))
        .text,
    ).toBe('used 3 box of “Tiramisu”');
  });

  it('a correction never answers, so it is never labelled as one', () => {
    const correction = movement({
      source: { type: 'correction', refId: 'mv_AAAAAAAAAAAAAAAAAAAA' },
      correctsMovementId: 'mv_AAAAAAAAAAAAAAAAAAAA',
      delta: 1,
    });
    expect(describeMovement(correction).text).toBe('corrected an earlier change to “Tiramisu”');
  });
});
