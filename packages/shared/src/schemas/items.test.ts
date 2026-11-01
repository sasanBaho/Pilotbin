import { describe, expect, it } from 'vitest';

import { createItemInputSchema, itemTargetSchema, updateItemInputSchema } from './items';
import { initialMovementId, stockMovementDocSchema } from './movements';
import { validDocs } from './test-fixtures';

const companyId = '0123456789abcdef0123456789abcdef';
const requestId = '00000000-0000-4000-8000-000000000001';
const id = 'itemAAAAAAAAAAAAAAA1';
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const item = (extra: Record<string, unknown> = {}) => ({
  name: 'Primer',
  categoryId: null,
  supplierId: null,
  locationId: null,
  unit: { label: 'litre' },
  precision: 2,
  quantity: 1.5,
  minQuantity: null,
  custom: {},
  ...extra,
});
const create = (extra: Record<string, unknown> = {}) =>
  ok(createItemInputSchema, { companyId, requestId, item: item(extra) });
const update = (changes: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ok(updateItemInputSchema, { companyId, id, expectedVersion: 1, changes, ...extra });

describe('createItem input', () => {
  it('a unit from the list, or "Other" with its precision', () => {
    expect(create()).toBe(true);
    expect(create({ unit: { other: { label: 'crate', precision: 0 } } })).toBe(true);
    expect(create({ unit: { other: { label: 'crate' } } })).toBe(false);
    expect(create({ unit: { label: 'crate', other: { label: 'x', precision: 0 } } })).toBe(false);
    expect(create({ unit: { other: { label: '=SUM(A1)', precision: 0 } } })).toBe(false);
    expect(create({ unit: 'litre' })).toBe(false);
  });

  it('the starting quantity is never negative; thresholds neither', () => {
    expect(create({ quantity: -1 })).toBe(false);
    expect(create({ quantity: 0 })).toBe(true);
    expect(create({ minQuantity: -1 })).toBe(false);
    expect(create({ reorderTarget: -1 })).toBe(false);
  });

  it('server-owned fields are refused', () => {
    for (const extra of [
      { status: 'archived' },
      { lowStock: true },
      { version: 2 },
      { createdBy: 'x' },
      { procurement: { state: 'none' } },
      { nameLower: 'primer' },
    ]) {
      expect(create(extra)).toBe(false);
    }
  });

  it('custom values: by field ID; a date as { date: ms }', () => {
    expect(create({ custom: { fieldAAAAAAAAAAAAAA1: { date: 1_700_000_000_000 } } })).toBe(true);
    expect(create({ custom: { fieldAAAAAAAAAAAAAA1: { date: 'today' } } })).toBe(false);
    expect(create({ custom: { 'not an id': 'x' } })).toBe(false);
  });
});

describe('the order link (D-097)', () => {
  it('createItem: optional, normalised, and checked by the shared rule', () => {
    const parsed = createItemInputSchema.parse({
      companyId,
      requestId,
      item: item({ orderLink: ' HTTPS://Shop.Example.com/x ' }),
    });
    expect(parsed.item.orderLink).toBe('https://shop.example.com/x');
    expect(create()).toBe(true);
    for (const orderLink of [
      'javascript:alert(1)',
      'data:text/html,x',
      'http://shop.example.com/',
      'https://u:p@shop.example.com/',
      'https://shop.example.com/a b',
      `https://shop.example.com/${'a'.repeat(500)}`,
      null,
      '',
    ]) {
      expect(create({ orderLink }), String(orderLink)).toBe(false);
    }
  });

  it('updateItem: changed, or cleared with null; the same rule', () => {
    expect(update({ orderLink: 'https://shop.example.com/x' })).toBe(true);
    expect(update({ orderLink: null })).toBe(true);
    expect(update({ orderLink: 'javascript:alert(1)' })).toBe(false);
    expect(update({ orderLink: '' })).toBe(false);
  });
});

describe('updateItem input', () => {
  it('never takes a quantity; confirmUnitChange is only ever true', () => {
    expect(update({ quantity: 3 })).toBe(false);
    expect(update({ name: 'X' })).toBe(true);
    expect(update({ unit: { label: 'kg' } }, { confirmUnitChange: true })).toBe(true);
    expect(update({ unit: { label: 'kg' } }, { confirmUnitChange: false })).toBe(false);
    expect(update({})).toBe(false);
  });

  it('optional fields clear with null; the name cannot', () => {
    expect(update({ sku: null, description: null, unitCost: null, categoryId: null })).toBe(true);
    expect(update({ name: null })).toBe(false);
    expect(update({ unit: null })).toBe(false);
  });
});

describe('unit cost and "Reorder up to" (D-136)', () => {
  it('a unit cost in whole minor units, 0 to 1,000,000.00; null clears it on update', () => {
    expect(create({ unitCost: 1250 })).toBe(true);
    expect(create({ unitCost: 0 })).toBe(true);
    expect(create({ unitCost: 100_000_000 })).toBe(true);
    for (const bad of [-1, 12.5, 100_000_001, '1250', null]) {
      expect(create({ unitCost: bad }), String(bad)).toBe(false);
    }
    expect(update({ unitCost: 1250 })).toBe(true);
    expect(update({ unitCost: null })).toBe(true);
    expect(update({ unitCost: 0.5 })).toBe(false);
  });

  it('"Reorder up to" is no longer taken, on create or update', () => {
    expect(create({ reorderTarget: 10 })).toBe(false);
    expect(update({ reorderTarget: 10 })).toBe(false);
    expect(update({ reorderTarget: null })).toBe(false);
  });
});

describe('archive and restore input', () => {
  it('an ID and nothing else', () => {
    expect(ok(itemTargetSchema, { companyId, id })).toBe(true);
    expect(ok(itemTargetSchema, { companyId, id, status: 'active' })).toBe(false);
  });
});

describe('stock movements (D-075)', () => {
  const movement = validDocs['companies/{cid}/stockMovements/{movementId}'];

  it('the initial movement fixture is valid, with a deterministic ID', () => {
    expect(ok(stockMovementDocSchema, movement)).toBe(true);
    expect(initialMovementId(id)).toBe(`init_${id}`);
  });

  it('newQuantity = previousQuantity + delta', () => {
    expect(ok(stockMovementDocSchema, { ...movement, newQuantity: 4 })).toBe(false);
  });

  it('an initial movement starts at 0, with no reference or mode', () => {
    expect(
      ok(stockMovementDocSchema, { ...movement, previousQuantity: 1, newQuantity: 4.25 }),
    ).toBe(false);
    expect(ok(stockMovementDocSchema, { ...movement, mode: 'set' })).toBe(false);
    expect(
      ok(stockMovementDocSchema, { ...movement, source: { type: 'initial', refId: 'x' } }),
    ).toBe(false);
  });

  it('the Phase 4 shapes already fit: a manual movement and a correction', () => {
    const manual = {
      ...movement,
      previousQuantity: 3.25,
      newQuantity: 2.25,
      delta: -1,
      source: { type: 'manual' },
      mode: 'delta',
    };
    expect(ok(stockMovementDocSchema, manual)).toBe(true);
    expect(
      ok(stockMovementDocSchema, {
        ...manual,
        source: { type: 'correction', refId: 'mvOriginal' },
        correctsMovementId: 'mvOriginal',
        mode: undefined,
      }),
    ).toBe(true);
  });

  it('no reason field and nothing else unknown; the only free text is the optional note (D-086)', () => {
    expect(ok(stockMovementDocSchema, { ...movement, reason: 'damaged' })).toBe(false);
  });
});
