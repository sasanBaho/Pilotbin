import { describe, expect, it } from 'vitest';

import {
  categoryDocSchema,
  customFieldDocSchema,
  GUARD_ID_PATTERN,
  itemDocSchema,
  locationDocSchema,
  multilineTextSchema,
  nameKey,
  supplierDocSchema,
  uniqGuardDocSchema,
} from './inventory';
import { validDocs } from './test-fixtures';

const category = validDocs['companies/{cid}/categories/{categoryId}'];
const supplier = validDocs['companies/{cid}/suppliers/{supplierId}'];
const location = validDocs['companies/{cid}/locations/{locationId}'];
const field = validDocs['companies/{cid}/customFields/{fieldId}'];
const item = validDocs['companies/{cid}/items/{itemId}'];
/** A copy of `value` without the given keys. */
const without = (value: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('nameKey (D-072)', () => {
  it.each([
    ['  Paint  Cans ', 'paint cans'],
    ['PAINT\tcans', 'paint cans'],
    ['Ｐａｉｎｔ', 'paint'],
    ['Café', 'café'],
  ])('%j → %j', (name, key) => {
    expect(nameKey(name)).toBe(key);
  });

  it('two names that look the same share a key', () => {
    expect(nameKey('Back  Shelf')).toBe(nameKey('back shelf'));
  });
});

describe('categories, suppliers and locations', () => {
  it('a stored name and its key must agree', () => {
    expect(ok(categoryDocSchema, { ...category, nameLower: 'Paint' })).toBe(false);
    expect(ok(categoryDocSchema, { ...category, name: 'Paints' })).toBe(false);
  });

  it('names are 1–80 characters of single-line text', () => {
    const long = 'x'.repeat(81);
    expect(ok(categoryDocSchema, { ...category, name: long, nameLower: long })).toBe(false);
    expect(ok(categoryDocSchema, { ...category, name: 'A\u0000B', nameLower: 'a\u0000b' })).toBe(
      false,
    );
    expect(ok(categoryDocSchema, { ...category, status: 'deleted' })).toBe(false);
  });

  it('supplier contact details: email lowercased, phone checked, notes keep line breaks', () => {
    const parsed = supplierDocSchema.parse({ ...supplier, email: ' Orders@Example.COM ' });
    expect(parsed.email).toBe('orders@example.com');
    expect(parsed.notes).toBe('Orders before noon\nship same day');
    expect(ok(supplierDocSchema, { ...supplier, email: 'not-an-email' })).toBe(false);
    expect(ok(supplierDocSchema, { ...supplier, phone: 'call me' })).toBe(false);
    expect(ok(supplierDocSchema, { ...supplier, notes: 'x'.repeat(501) })).toBe(false);
    expect(ok(supplierDocSchema, { ...supplier, notes: 'tab\there' })).toBe(false);
  });

  it('a location may be archived and keep its notes', () => {
    expect(ok(locationDocSchema, { ...location, notes: 'Left of the door' })).toBe(true);
  });

  it('multi-line text unifies line endings and refuses other control characters', () => {
    expect(multilineTextSchema(50).parse(' a\r\nb\rc ')).toBe('a\nb\nc');
    expect(multilineTextSchema(50).safeParse('a\u0007b').success).toBe(false);
    expect(multilineTextSchema(50).safeParse('a​b').success).toBe(false);
    expect(multilineTextSchema(50).safeParse('   ').success).toBe(false);
  });
});

describe('custom fields (FR-INV-07, D-072)', () => {
  const text = { ...field, type: 'text' };
  it('options exist exactly for select fields', () => {
    expect(ok(customFieldDocSchema, field)).toBe(true);
    expect(ok(customFieldDocSchema, text)).toBe(false);
    expect(ok(customFieldDocSchema, without(text, 'options'))).toBe(true);
    expect(ok(customFieldDocSchema, without(field, 'options'))).toBe(false);
  });

  it('option IDs and labels are unique (labels ignoring case); archived options stay listed', () => {
    const dupId = [
      { id: 'optMatte', label: 'Matte', status: 'active' },
      { id: 'optMatte', label: 'Satin', status: 'active' },
    ];
    const dupLabel = [
      { id: 'optMatte', label: 'Matte', status: 'active' },
      { id: 'optOther', label: ' MATTE ', status: 'archived' },
    ];
    expect(ok(customFieldDocSchema, { ...field, options: dupId })).toBe(false);
    expect(ok(customFieldDocSchema, { ...field, options: dupLabel })).toBe(false);
  });

  it('at most 100 options; option IDs are 8 letters or digits; known types only', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      id: `opt${String(i).padStart(5, '0')}`,
      label: `Option ${String(i)}`,
      status: 'active',
    }));
    expect(ok(customFieldDocSchema, { ...field, options: many })).toBe(false);
    expect(ok(customFieldDocSchema, { ...field, options: many.slice(0, 100) })).toBe(true);
    expect(
      ok(customFieldDocSchema, {
        ...field,
        options: [{ id: 'bad id!!', label: 'X', status: 'active' }],
      }),
    ).toBe(false);
    expect(ok(customFieldDocSchema, { ...text, type: 'colour' })).toBe(false);
  });
});

describe('items (FR-INV-01, FR-INV-02, FR-INV-04)', () => {
  it('the fixture is a valid low-stock item', () => {
    expect(ok(itemDocSchema, item)).toBe(true);
  });

  it('name and SKU keys must agree; a SKU and its key come together', () => {
    expect(ok(itemDocSchema, { ...item, nameLower: 'other' })).toBe(false);
    expect(ok(itemDocSchema, { ...item, skuLower: 'PR-100' })).toBe(false);
    expect(ok(itemDocSchema, without(item, 'skuLower'))).toBe(false);
    expect(ok(itemDocSchema, without(item, 'sku', 'skuLower'))).toBe(true);
  });

  it('quantities must fit the item precision', () => {
    expect(ok(itemDocSchema, { ...item, quantity: 3.255, lowStock: true })).toBe(false);
    expect(ok(itemDocSchema, { ...item, minQuantity: 4.001 })).toBe(false);
    expect(ok(itemDocSchema, { ...item, reorderTarget: 10.5 })).toBe(true);
    expect(ok(itemDocSchema, { ...item, reorderTarget: 10.555 })).toBe(false);
    expect(ok(itemDocSchema, { ...item, precision: 4 })).toBe(false);
  });

  it('lowStock is derived from quantity and minQuantity', () => {
    expect(ok(itemDocSchema, { ...item, lowStock: false })).toBe(false);
    expect(ok(itemDocSchema, { ...item, minQuantity: null, lowStock: false })).toBe(true);
    expect(ok(itemDocSchema, { ...item, minQuantity: null, lowStock: true })).toBe(false);
    expect(ok(itemDocSchema, { ...item, quantity: 4, lowStock: true })).toBe(true);
    expect(ok(itemDocSchema, { ...item, quantity: 5, lowStock: false })).toBe(true);
  });

  it('a negative minimum or reorder target is refused (stock may go negative, thresholds may not)', () => {
    expect(ok(itemDocSchema, { ...item, minQuantity: -1, lowStock: false })).toBe(false);
    expect(ok(itemDocSchema, { ...item, reorderTarget: -1 })).toBe(false);
    expect(ok(itemDocSchema, { ...item, quantity: -2, lowStock: true })).toBe(true);
  });

  it('references are an ID or null, never missing', () => {
    expect(ok(itemDocSchema, without(item, 'supplierId'))).toBe(false);
    expect(ok(itemDocSchema, { ...item, supplierId: '../suppliers/x' })).toBe(false);
  });

  it('custom values: keyed by field ID, bounded', () => {
    expect(ok(itemDocSchema, { ...item, custom: { 'not an id': 'x' } })).toBe(false);
    expect(ok(itemDocSchema, { ...item, custom: { fieldAAAAAAAAAAAAAA1: 'x'.repeat(501) } })).toBe(
      false,
    );
    const many = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`field${String(i).padStart(15, '0')}`, true]),
    );
    expect(ok(itemDocSchema, { ...item, custom: many })).toBe(false);
  });

  it('procurement: an open request has an ID, none has none', () => {
    expect(
      ok(itemDocSchema, {
        ...item,
        procurement: { state: 'none', requestId: 'requestAAAAAAAAAAAA1' },
      }),
    ).toBe(false);
    expect(ok(itemDocSchema, { ...item, procurement: { state: 'reported' } })).toBe(false);
    expect(
      ok(itemDocSchema, {
        ...item,
        procurement: { state: 'reported', requestId: 'requestAAAAAAAAAAAA1' },
      }),
    ).toBe(true);
  });

  it('photos: JPEG, PNG or WebP, bounded size and dimensions', () => {
    const photo = {
      path: 'companies/x/items/y/photo',
      contentType: 'image/webp',
      sizeBytes: 120_000,
      width: 1200,
      height: 900,
      uploadedAt: item.createdAt,
    };
    expect(ok(itemDocSchema, { ...item, photo })).toBe(true);
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, contentType: 'image/gif' } })).toBe(
      false,
    );
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, sizeBytes: 11 * 1024 * 1024 } })).toBe(
      false,
    );
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, width: 20_000 } })).toBe(false);
  });
});

describe('uniqueness guards', () => {
  it('guard IDs are {kind}_{sha256 hex}', () => {
    expect(GUARD_ID_PATTERN.test(`sku_${'a'.repeat(64)}`)).toBe(true);
    expect(GUARD_ID_PATTERN.test(`item_${'a'.repeat(64)}`)).toBe(false);
    expect(GUARD_ID_PATTERN.test(`sku_${'a'.repeat(63)}`)).toBe(false);
  });

  it('guards hold a kind and an entry ID only', () => {
    const guard = validDocs['companies/{cid}/uniq/{guardId}'];
    expect(ok(uniqGuardDocSchema, { ...guard, kind: 'item' })).toBe(false);
    expect(ok(uniqGuardDocSchema, { ...guard, name: 'PR-100' })).toBe(false);
  });
});
