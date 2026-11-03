import type { CustomFieldDoc, FieldWithId, ItemDoc } from '@pilotbin/shared';
import { nameKey } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { copyBase, copyName } from './copy-name';
import { duplicateDraft, leftOutText } from './duplicate';
import type { ReferenceNames } from './queries/reference-names';

const ts = (ms = 0) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
const taken = (...names: string[]) => new Set(names.map(nameKey));

describe('copyName (D-098)', () => {
  it('"Name (copy)", then "(copy 2)", "(copy 3)"… while taken, ignoring case and spacing', () => {
    expect(copyName('Black ink', taken())).toBe('Black ink (copy)');
    expect(copyName('Black ink', taken('black  INK (Copy)'))).toBe('Black ink (copy 2)');
    expect(copyName('Black ink', taken('Black ink (copy)', 'Black ink (copy 2)'))).toBe(
      'Black ink (copy 3)',
    );
    // A gap is reused: the first free number wins.
    expect(copyName('Black ink', taken('Black ink (copy)', 'Black ink (copy 3)'))).toBe(
      'Black ink (copy 2)',
    );
  });

  it('a copy of a copy numbers from the same base', () => {
    expect(copyBase('Black ink (copy 2)')).toBe('Black ink');
    expect(copyBase('Black ink (Copy)')).toBe('Black ink');
    expect(copyBase('(copy)')).toBe('(copy)');
    expect(copyName('Black ink (copy)', taken('Black ink (copy)'))).toBe('Black ink (copy 2)');
    // Only a trailing "(copy N)" counts.
    expect(copyName('Copy paper (copy) A4', taken())).toBe('Copy paper (copy) A4 (copy)');
  });

  it('never longer than 120 characters: the base is cut, never the suffix', () => {
    const long = 'x'.repeat(120);
    expect(copyName(long, taken())).toBe(`${'x'.repeat(113)} (copy)`);
    expect(copyName(long, taken(`${'x'.repeat(113)} (copy)`))).toBe(`${'x'.repeat(111)} (copy 2)`);
    expect(copyName(long, taken()).length).toBe(120);
  });
});

const field = (id: string, extra: Partial<CustomFieldDoc>): FieldWithId => ({
  id,
  field: {
    label: 'Field',
    type: 'text',
    required: false,
    order: 0,
    status: 'active',
    createdAt: ts(),
    createdBy: 'aliceUid01',
    updatedAt: ts(),
    version: 1,
    ...extra,
  },
});
const FINISH = field('finishAAAAAAAAAAAAA1', {
  label: 'Finish',
  type: 'select',
  options: [
    { id: 'optMatte', label: 'Matte', status: 'active' },
    { id: 'optGloss', label: 'Gloss', status: 'archived' },
  ],
});
const WIDTH = field('widthAAAAAAAAAAAAAA1', { label: 'Width', type: 'number' });
const CAT = 'categoryAAAAAAAAAAA1';
const SUP = 'supplierAAAAAAAAAAA1';
const LOC = 'locationAAAAAAAAAAA1';
const names = (status: 'active' | 'archived' = 'active'): ReferenceNames => ({
  category: { [CAT]: { name: 'Ink', status } },
  supplier: { [SUP]: { name: 'Grand & Toy', status: 'active' } },
  location: { [LOC]: { name: 'Back room', status: 'active' } },
});
const UNITS = [
  { label: 'each', precision: 0 },
  { label: 'litre', precision: 2 },
];
const item = (extra: Record<string, unknown> = {}) =>
  ({
    name: 'Black ink 700 ml',
    sku: 'INK-BK',
    description: 'Line one',
    orderLink: 'https://www.amazon.ca/dp/B0123',
    categoryId: CAT,
    supplierId: SUP,
    locationId: LOC,
    photo: { url: 'https://x.example/p.jpg' },
    custom: { [FINISH.id]: 'optMatte', [WIDTH.id]: 54 },
    unit: 'litre',
    precision: 1,
    quantity: 7,
    minQuantity: 2,
    reorderTarget: 10,
    status: 'active',
    ...extra,
  }) as unknown as ItemDoc;
const copy = (source: ItemDoc, options: Partial<Parameters<typeof duplicateDraft>[1]> = {}) =>
  duplicateDraft(source, {
    fields: [FINISH, WIDTH],
    units: UNITS,
    names: names(),
    taken: taken(),
    canSetLevels: true,
    ...options,
  });

describe('duplicateDraft (D-098)', () => {
  it("copies everything but the name, SKU, photo and quantity; the decimals are the unit's (D-146)", () => {
    const { draft, leftOut } = copy(item());
    expect(draft).toEqual({
      name: 'Black ink 700 ml (copy)',
      orderLink: 'https://www.amazon.ca/dp/B0123',
      sku: '',
      description: 'Line one',
      categoryId: CAT,
      supplierId: SUP,
      locationId: LOC,
      unit: { label: 'litre' },
      // The source's decimals were set by hand (1); the copy takes litre's (2).
      precision: '2',
      quantity: '0',
      minQuantity: '2',
      unitCost: '',
      custom: { [FINISH.id]: 'optMatte', [WIDTH.id]: '54' },
    });
    expect(draft).not.toHaveProperty('photo');
    expect(leftOut).toEqual([]);
  });

  it("a manager's copy carries the unit cost (D-136); a copy without one (an employee's) has none", () => {
    expect(copy(item(), { cost: { minor: 1250 } }).draft.unitCost).toBe('12.50');
    expect(copy(item(), { cost: { minor: null } }).draft.unitCost).toBe('');
    // An employee's copy: no cost is read, so none is passed, and nothing is said about it.
    const employee = copy(item(), { canSetLevels: true });
    expect(employee.draft.unitCost).toBe('');
    expect(employee.leftOut).toEqual([]);
  });

  it("a manager's copy whose cost couldn't be read says so, and has none", () => {
    const { draft, leftOut } = copy(item(), { cost: 'unreadable' });
    expect(draft.unitCost).toBe('');
    expect(leftOut).toEqual([{ kind: 'cost' }]);
    expect(leftOutText({ kind: 'cost' })).toBe("the unit cost, which couldn't be read");
  });

  it('never copies an open confirm request (D-093, D-109): the copy is the same as without one', () => {
    const pending = copy(item({ pendingConfirm: true, confirmRequestId: 'reqAAAAAAAAAAAAAAAA1' }));
    expect(pending).toEqual(copy(item()));
    expect(pending.draft).not.toHaveProperty('pendingConfirm');
    expect(pending.draft).not.toHaveProperty('confirmRequestId');
    expect(JSON.stringify(pending)).not.toContain('reqAAAAAAAAAAAAAAAA1');
  });

  it('leaves out an archived category, a unit no longer listed and an archived option, and says so', () => {
    const { draft, leftOut } = copy(
      item({ unit: 'jug', custom: { [FINISH.id]: 'optGloss', [WIDTH.id]: 54 } }),
      { names: names('archived') },
    );
    expect(draft.categoryId).toBe('');
    expect(draft.unit).toEqual({ label: 'each' });
    expect(draft.precision).toBe('0');
    expect(draft.custom).toEqual({ [WIDTH.id]: '54' });
    expect(leftOut).toEqual([
      { kind: 'category', name: 'Ink' },
      { kind: 'unit', name: 'jug' },
      { kind: 'option', field: 'Finish', name: 'Gloss' },
    ]);
    expect(leftOut.map(leftOutText)).toEqual([
      'the category “Ink”, which is archived',
      'the unit “jug”, which is no longer in your list',
      '“Gloss” in Finish, which is archived',
    ]);
  });

  it('a reference that no longer exists is left out too', () => {
    const { draft, leftOut } = copy(item({ supplierId: 'supplierGONEGONEGON1' }));
    expect(draft.supplierId).toBe('');
    expect(leftOut.map(leftOutText)).toEqual(['its supplier, which no longer exists']);
  });

  it('an employee\'s copy without "Set the minimum" has no minimum, and says why', () => {
    const { draft, leftOut } = copy(item(), { canSetLevels: false });
    expect(draft.minQuantity).toBe('');
    expect(leftOut.map(leftOutText)).toEqual(['the minimum, which only managers set here']);
    expect(copy(item({ minQuantity: null }), { canSetLevels: false }).leftOut).toEqual([]);
  });

  it('without the names (they failed to load), references are kept for the server to check', () => {
    const { draft, leftOut } = copy(item(), { names: null });
    expect([draft.categoryId, draft.supplierId, draft.locationId]).toEqual([CAT, SUP, LOC]);
    expect(leftOut).toEqual([]);
  });

  it('values of archived custom fields are not copied (only active fields are passed)', () => {
    expect(copy(item(), { fields: [WIDTH] }).draft.custom).toEqual({ [WIDTH.id]: '54' });
  });

  it('takes the copy name from the taken names', () => {
    expect(copy(item(), { taken: taken('Black ink 700 ml (copy)') }).draft.name).toBe(
      'Black ink 700 ml (copy 2)',
    );
  });
});
