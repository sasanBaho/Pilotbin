import type { CustomFieldDoc, FieldWithId, ItemDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  blankHidden,
  customKey,
  filledKeys,
  hiddenFields,
  checkDraft,
  customRequiredNow,
  draftFromItem,
  emptyDraft,
  toCreateItem,
  toItemChanges,
  unitCostText,
  type ItemDraft,
} from './item-form';

const ts = (ms = 0) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });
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
const SIZE = field('sizeAAAAAAAAAAAAAAA1', { label: 'Width', type: 'number', required: true });
const SINCE = field('sinceAAAAAAAAAAAAAA1', { label: 'Since', type: 'date' });
const OK = field('okAAAAAAAAAAAAAAAAA1', { label: 'Hazardous', type: 'boolean' });
const FIELDS = [FINISH, SIZE, SINCE, OK];

const draft = (patch: Partial<ItemDraft> = {}): ItemDraft => ({
  ...emptyDraft({ label: 'each', precision: 0 }),
  name: 'Primer',
  custom: { [SIZE.id]: '12' },
  ...patch,
});
const check = (d: ItemDraft, canSetLevels = true) =>
  checkDraft(d, { fields: FIELDS, canSetLevels });

describe('checking a draft (D-080)', () => {
  it('a valid draft has no errors', () => {
    expect(check(draft())).toEqual({});
  });

  it('name required; SKU and description bounded; quantities fit the decimals', () => {
    expect(check(draft({ name: '  ' })).name).toBe('Give the item a name.');
    expect(check(draft({ sku: 'x'.repeat(65) })).sku).toBeDefined();
    expect(check(draft({ quantity: '' })).quantity).toBe('Enter a quantity.');
    expect(check(draft({ quantity: 'lots' })).quantity).toBe('Enter a number, like 12 or 3.5.');
    expect(check(draft({ quantity: '-1' })).quantity).toBe('It can’t be below 0.');
    expect(check(draft({ quantity: '2.5' })).quantity).toBe(
      'Use a whole number (this item has no decimals).',
    );
    expect(check(draft({ quantity: '2.555', precision: '2' })).quantity).toBe(
      'Use at most 2 decimals.',
    );
    expect(check(draft({ minQuantity: '1.5' })).minQuantity).toBeDefined();
  });

  it('stock levels are only checked for people who can set them', () => {
    expect(check(draft({ minQuantity: 'x' }), false)).toEqual({});
  });

  it('a new "Other" unit is checked with the shared unit rules', () => {
    expect(check(draft({ unit: { other: { label: '=SUM(A1)', precision: 0 } } })).unit).toBe(
      'A unit cannot start with =, +, - or @.',
    );
    expect(check(draft({ unit: { label: '' } })).unit).toBe('Choose a unit.');
  });

  it('custom values: required on create, by type, archived options only if already there', () => {
    expect(check(draft({ custom: {} })).custom).toEqual({
      [SIZE.id]: 'Fill this in: it’s required for new items.',
    });
    expect(
      check(draft({ custom: { [SIZE.id]: 'wide', [SINCE.id]: '22/10', [OK.id]: 'maybe' } })).custom,
    ).toEqual({
      [SIZE.id]: 'Enter a number, like 12 or 3.5.',
      [SINCE.id]: 'Enter a date.',
      [OK.id]: 'Choose yes or no.',
    });
    expect(check(draft({ custom: { [SIZE.id]: '1', [FINISH.id]: 'optGloss' } })).custom).toEqual({
      [FINISH.id]: 'Choose one of the options.',
    });
    const previous = draft({ custom: { [FINISH.id]: 'optGloss' } });
    expect(
      checkDraft(draft({ custom: { [FINISH.id]: 'optGloss' } }), {
        fields: FIELDS,
        canSetLevels: true,
        previous,
      }),
    ).toEqual({});
  });

  it('Edit: a required value can’t be removed; an item that never had one still saves', () => {
    const edit = (previous: ItemDraft, next: ItemDraft) =>
      checkDraft(next, { fields: FIELDS, canSetLevels: true, previous });
    // Had a width; emptied: blocked, by the field.
    expect(edit(draft({ custom: { [SIZE.id]: '12' } }), draft({ custom: {} })).custom).toEqual({
      [SIZE.id]: 'This field is required, so it can’t be left empty.',
    });
    expect(
      edit(draft({ custom: { [SIZE.id]: '12' } }), draft({ custom: { [SIZE.id]: ' ' } })).custom,
    ).toEqual({ [SIZE.id]: 'This field is required, so it can’t be left empty.' });
    // Never had one (made required later): another change saves.
    expect(edit(draft({ custom: {} }), draft({ name: 'Wider primer', custom: {} }))).toEqual({});
    // A field that isn't required can be emptied.
    expect(
      edit(
        draft({ custom: { [SIZE.id]: '12', [OK.id]: 'yes' } }),
        draft({ custom: { [SIZE.id]: '12' } }),
      ),
    ).toEqual({});
  });

  it('the asterisk follows the same rule', () => {
    expect(customRequiredNow(SIZE.field, { creating: true, previous: undefined })).toBe(true);
    expect(customRequiredNow(SIZE.field, { creating: false, previous: '12' })).toBe(true);
    expect(customRequiredNow(SIZE.field, { creating: false, previous: undefined })).toBe(false);
    expect(customRequiredNow(OK.field, { creating: true, previous: undefined })).toBe(false);
  });
});

describe('what create sends', () => {
  it('trimmed blanks left out; employees never send stock levels (D-077)', () => {
    const d = draft({
      sku: ' ',
      minQuantity: '4',
      categoryId: 'categoryAAAAAAAAAAA1',
      custom: { [SIZE.id]: '12.5', [SINCE.id]: '2026-10-22', [OK.id]: 'no', [FINISH.id]: '' },
    });
    expect(toCreateItem(d, { fields: FIELDS, canSetLevels: true })).toEqual({
      name: 'Primer',
      categoryId: 'categoryAAAAAAAAAAA1',
      supplierId: null,
      locationId: null,
      unit: { label: 'each' },
      precision: 0,
      quantity: 0,
      minQuantity: 4,
      custom: {
        [SIZE.id]: 12.5,
        [SINCE.id]: { date: Date.UTC(2026, 9, 22) },
        [OK.id]: false,
      },
    });
    const employee = toCreateItem(d, { fields: FIELDS, canSetLevels: false });
    expect(employee.minQuantity).toBeNull();
    // "Reorder up to" left every screen (D-136, D-137): never sent.
    expect(employee).not.toHaveProperty('reorderTarget');
  });

  it('an "Other" unit is sent as other, with its decimals', () => {
    expect(
      toCreateItem(draft({ unit: { other: { label: 'crate', precision: 1 } }, precision: '1' }), {
        fields: FIELDS,
        canSetLevels: true,
      }),
    ).toMatchObject({ unit: { other: { label: 'crate', precision: 1 } }, precision: 1 });
  });
});

describe('what an edit sends', () => {
  const item = {
    name: 'Primer',
    nameLower: 'primer',
    sku: 'PR-1',
    skuLower: 'pr-1',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: { [FINISH.id]: 'optGloss', [SINCE.id]: ts(Date.UTC(2026, 0, 2)), [OK.id]: true },
    unit: 'each',
    precision: 0,
    quantity: 3,
    minQuantity: 4,
    lowStock: true,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(),
    createdBy: 'aliceUid01',
    createdByName: 'Alice',
    updatedAt: ts(),
    updatedBy: 'aliceUid01',
    version: 3,
  } as unknown as ItemDoc;
  const stored = draftFromItem(item, FIELDS);

  it('the stored item becomes a draft', () => {
    expect(stored).toMatchObject({
      sku: 'PR-1',
      quantity: '3',
      minQuantity: '4',
      custom: { [FINISH.id]: 'optGloss', [SINCE.id]: '2026-01-02', [OK.id]: 'yes' },
    });
  });

  it('nothing changed: null; never the quantity', () => {
    expect(toItemChanges(stored, stored, FIELDS)).toBeNull();
    expect(toItemChanges({ ...stored, quantity: '99' }, stored, FIELDS)).toBeNull();
  });

  it('only what changed; a cleared field is null', () => {
    expect(
      toItemChanges({ ...stored, name: 'Primer, 1 L', sku: '', minQuantity: '' }, stored, FIELDS),
    ).toEqual({ name: 'Primer, 1 L', sku: null, minQuantity: null });
    expect(
      toItemChanges({ ...stored, unit: { label: 'kg' }, precision: '3' }, stored, FIELDS),
    ).toEqual({ unit: { label: 'kg' }, precision: 3 });
  });

  it('custom values are sent whole when any changes (archived fields are kept by the server)', () => {
    expect(
      toItemChanges({ ...stored, custom: { ...stored.custom, [OK.id]: 'no' } }, stored, FIELDS),
    ).toEqual({
      custom: {
        [FINISH.id]: 'optGloss',
        [SINCE.id]: { date: Date.UTC(2026, 0, 2) },
        [OK.id]: false,
      },
    });
  });
});

describe('the order link (D-097)', () => {
  const LINK = 'https://www.amazon.ca/dp/B0123';

  it('optional; checked with the shared rule, in plain words', () => {
    expect(check(draft({ orderLink: '' })).orderLink).toBeUndefined();
    expect(check(draft({ orderLink: '   ' })).orderLink).toBeUndefined();
    expect(check(draft({ orderLink: LINK })).orderLink).toBeUndefined();
    expect(check(draft({ orderLink: 'javascript:alert(1)' })).orderLink).toBe(
      'Use a web address, like shop.example.com/item. Other kinds of links can’t be used.',
    );
    // D-114: no scheme gets https://, and http:// becomes https://: neither is an error now.
    expect(check(draft({ orderLink: 'amazon.ca/dp/1' })).orderLink).toBeUndefined();
    expect(check(draft({ orderLink: 'http://amazon.ca/dp/1' })).orderLink).toBeUndefined();
    for (const other of ['data:text/html,x', 'ftp://shop.ca/a', 'mailto:me@shop.ca']) {
      expect(check(draft({ orderLink: other })).orderLink, other).toMatch(/^Use a web address/);
    }
    expect(check(draft({ orderLink: 'https://a b.ca' })).orderLink).toBe(
      'Remove the spaces from the address.',
    );
    expect(check(draft({ orderLink: 'https://me:pw@shop.ca' })).orderLink).toBe(
      'Remove the username or password from the address.',
    );
    expect(check(draft({ orderLink: `https://shop.ca/${'a'.repeat(500)}` })).orderLink).toBe(
      'Use at most 500 characters.',
    );
  });

  it('sent as completed (D-114): a bare address and http:// go out as https://', () => {
    const fields = { fields: FIELDS, canSetLevels: true };
    expect(toCreateItem(draft({ orderLink: ' amazon.ca/dp/1 ' }), fields).orderLink).toBe(
      'https://amazon.ca/dp/1',
    );
    expect(toCreateItem(draft({ orderLink: 'http://amazon.ca/dp/1' }), fields).orderLink).toBe(
      'https://amazon.ca/dp/1',
    );
    const stored = draft({ orderLink: 'https://amazon.ca/dp/1' });
    // Typing the stored link without its scheme is no change; another address is.
    expect(toItemChanges(draft({ orderLink: 'amazon.ca/dp/1' }), stored, FIELDS)).toBeNull();
    expect(toItemChanges(draft({ orderLink: 'amazon.ca/dp/2' }), stored, FIELDS)).toEqual({
      orderLink: 'https://amazon.ca/dp/2',
    });
    expect(toItemChanges(draft({ orderLink: '' }), stored, FIELDS)).toEqual({ orderLink: null });
  });

  it('sent on create when filled in, left out when blank', () => {
    const fields = { fields: FIELDS, canSetLevels: true };
    expect(toCreateItem(draft({ orderLink: LINK }), fields).orderLink).toBe(LINK);
    expect(toCreateItem(draft({ orderLink: '  ' }), fields)).not.toHaveProperty('orderLink');
  });

  it('edit: added, changed, cleared with null, or not sent when unchanged', () => {
    const stored = draft({ orderLink: LINK });
    expect(toItemChanges(draft({ orderLink: LINK }), stored, FIELDS)).toBeNull();
    expect(toItemChanges(draft({ orderLink: '' }), stored, FIELDS)).toEqual({ orderLink: null });
    expect(toItemChanges(draft({ orderLink: 'https://shop.ca/x' }), stored, FIELDS)).toEqual({
      orderLink: 'https://shop.ca/x',
    });
    expect(toItemChanges(draft({ orderLink: LINK }), draft(), FIELDS)).toEqual({ orderLink: LINK });
  });

  it('a stored item fills it in', () => {
    const stored = { name: 'Primer', unit: 'each', precision: 0, custom: {} };
    const withLink = { ...stored, orderLink: LINK, minQuantity: null } as unknown as ItemDoc;
    expect(draftFromItem(withLink, []).orderLink).toBe(LINK);
    const without = { ...stored, minQuantity: null } as unknown as ItemDoc;
    expect(draftFromItem(without, []).orderLink).toBe('');
  });
});

describe('fields taken off Add item (D-119)', () => {
  const removed = new Set(['sku', 'description', customKey(FINISH.id), customKey(SIZE.id)]);

  it('hides what was removed, except a required field and what a copy filled in', () => {
    const kept = filledKeys(draft({ description: 'Copied text', sku: ' ' }));
    // The draft helper fills Width too.
    expect([...kept]).toEqual(['description', customKey(SIZE.id)]);
    expect(hiddenFields(removed, kept, FIELDS)).toEqual(new Set(['sku', customKey(FINISH.id)]));
  });

  it('a hidden field is blank, so it is never sent', () => {
    const d = draft({
      sku: 'PR-1',
      orderLink: 'shop.example.com',
      custom: { [FINISH.id]: 'gloss', [SIZE.id]: '4' },
    });
    const sent = toCreateItem(blankHidden(d, new Set(['sku', customKey(FINISH.id)])), {
      fields: FIELDS,
      canSetLevels: true,
    });
    expect(sent).not.toHaveProperty('sku');
    expect(sent.orderLink).toBe('https://shop.example.com');
    expect(Object.keys(sent.custom)).toEqual([SIZE.id]);
  });
});

describe('the unit cost (D-136)', () => {
  const base = { ...emptyDraft({ label: 'each', precision: 0 }), name: 'Primer' };
  const opts = { fields: [], canSetLevels: true };

  it('managers: checked, never rounded; sent in minor units; blank sends none', () => {
    expect(checkDraft({ ...base, unitCost: '12.505' }, { ...opts, canSetCost: true })).toEqual({
      unitCost: 'Use at most 2 decimals.',
    });
    expect(checkDraft({ ...base, unitCost: '12,50' }, { ...opts, canSetCost: true })).toEqual({
      unitCost: 'Enter an amount, like 12.50.',
    });
    // Values a float gets wrong (1.15 * 100 is 114.99999999999999): never floats.
    for (const [typed, minor] of [
      ['0.30', 30],
      ['1.15', 115],
      ['0.29', 29],
      ['1,234.13', 123_413],
    ] as const) {
      expect(
        toCreateItem({ ...base, unitCost: typed }, { ...opts, canSetCost: true }),
      ).toMatchObject({ unitCost: minor });
    }
    expect(toCreateItem(base, { ...opts, canSetCost: true })).not.toHaveProperty('unitCost');
  });

  it('employees: never checked, never sent, whatever the draft holds', () => {
    expect(checkDraft({ ...base, unitCost: 'nonsense' }, opts)).toEqual({});
    expect(toCreateItem({ ...base, unitCost: '12.50' }, opts)).not.toHaveProperty('unitCost');
    expect(toItemChanges({ ...base, unitCost: '' }, { ...base, unitCost: '12.50' }, [])).toBeNull();
  });

  it('edit: a change is minor units, clearing is null, "12.5" over "12.50" is no change', () => {
    const stored = { ...base, unitCost: unitCostText(1250) };
    const edit = (unitCost: string) =>
      toItemChanges({ ...stored, unitCost }, stored, [], { canSetCost: true });
    expect(stored.unitCost).toBe('12.50');
    expect(edit('13')).toEqual({ unitCost: 1300 });
    expect(edit('')).toEqual({ unitCost: null });
    expect(edit('12.5')).toBeNull();
  });
});
