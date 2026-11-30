import { describe, expect, it } from 'vitest';

import {
  categoryDocSchema,
  customFieldDocSchema,
  GUARD_ID_PATTERN,
  itemDocSchema,
  locationDocSchema,
  matchesWordStart,
  multilineTextSchema,
  NAME_WORD_KEY_MAX,
  nameKey,
  nameWords,
  supplierDocSchema,
  uniqGuardDocSchema,
} from './inventory';
import { validDocs } from './test-fixtures';

const category = validDocs['companies/{cid}/categories/{categoryId}'];
const supplier = validDocs['companies/{cid}/suppliers/{supplierId}'];
const location = validDocs['companies/{cid}/locations/{locationId}'];
const field = validDocs['companies/{cid}/customFields/{fieldId}'];
const item = validDocs['companies/{cid}/items/{itemId}'];
const at = item.createdAt;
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

describe('nameWords: the search keys of a name (D-214)', () => {
  it('every prefix from each word start, so "ink" finds "Blue ink"', () => {
    expect(nameWords('Blue ink')).toEqual([
      'b',
      'bl',
      'blu',
      'blue',
      'blue i',
      'blue in',
      'blue ink',
      'i',
      'in',
      'ink',
    ]);
  });

  it('a word starts after any punctuation, with the same key as nameLower', () => {
    const words = nameWords('  BLUE-Ink (10 pk) ');
    for (const word of ['blue-ink', 'ink', 'ink (10', '10 pk', 'pk)']) {
      expect(words).toContain(word);
    }
    expect(words).not.toContain('nk');
    expect(words).not.toContain('(10');
  });

  it('none ends with a space, none is longer than 20 characters, none repeats', () => {
    const words = nameWords('Exterior primer gray, 1 L can for the warehouse shelf');
    expect(words.every((w) => !w.endsWith(' ') && Array.from(w).length <= NAME_WORD_KEY_MAX)).toBe(
      true,
    );
    expect(words).toContain('exterior primer gray');
    expect(new Set(words).size).toBe(words.length);
    expect(nameWords('ink ink ink').filter((w) => w === 'ink')).toHaveLength(1);
  });

  it('counts characters, never splitting an emoji or an accent', () => {
    const words = nameWords('🎨 Café paint');
    expect(words).toContain('🎨');
    expect(words).toContain('café');
    // No lone surrogate: every key survives a UTF-8 round trip unchanged.
    expect(words.every((w) => Buffer.from(w, 'utf8').toString('utf8') === w)).toBe(true);
  });

  it('a 120-character name stays well inside the stored field’s bound', () => {
    const long = Array.from({ length: 60 }, (_, i) => String.fromCharCode(97 + (i % 26))).join(' ');
    expect(long).toHaveLength(119);
    const ok = itemDocSchema.safeParse({
      ...item,
      name: long,
      nameLower: nameKey(long),
      nameWords: nameWords(long),
    });
    expect(ok.success).toBe(true);
  });

  it('matchesWordStart: the search at the start of the name or of any word', () => {
    expect(matchesWordStart('blue ink 700 ml', 'ink 7')).toBe(true);
    expect(matchesWordStart('blue ink 700 ml', 'blue')).toBe(true);
    expect(matchesWordStart('blue ink 700 ml', 'nk')).toBe(false);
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

  it('an order link is stored only in its normalised https form (D-097)', () => {
    expect(ok(itemDocSchema, { ...item, orderLink: 'https://www.amazon.ca/dp/B0123' })).toBe(true);
    for (const orderLink of [
      'javascript:alert(1)',
      'http://shop.example.com/',
      'HTTPS://shop.example.com/',
      'https://shop.example.com',
      '',
      null,
    ]) {
      expect(ok(itemDocSchema, { ...item, orderLink }), String(orderLink)).toBe(false);
    }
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
        procurement: { state: 'reported', requestId: 'requestAAAAAAAAAAAA1', reportedAt: at },
      }),
    ).toBe(true);
  });

  it('procurement (D-125): a report says when; only an order has its date and overdue time', () => {
    const rid = 'requestAAAAAAAAAAAA1';
    const ordered = {
      state: 'ordered',
      requestId: rid,
      orderedAt: at,
      expectedArrivalDate: '2026-11-05',
      overdueFrom: at,
    };
    const cases: Array<[Record<string, unknown>, boolean]> = [
      [{ state: 'reported', requestId: rid }, false],
      [{ state: 'reported', requestId: rid, reportedAt: at, overdueFrom: at }, false],
      [{ state: 'none', reportedAt: at }, false],
      [ordered, true],
      [{ ...ordered, reportedAt: at, expectedArrivalTime: '14:30', receivedSoFar: 6 }, true],
      [without(ordered, 'overdueFrom'), false],
      [without(ordered, 'expectedArrivalDate'), false],
      [{ ...ordered, expectedArrivalDate: '2026-02-30' }, false],
      [{ ...ordered, expectedArrivalTime: '24:00' }, false],
      // The Phase 5 placeholder's fields are gone (D-125).
      [{ ...ordered, expectedArrivalAt: at }, false],
      [{ ...ordered, expectedArrivalHasTime: true }, false],
    ];
    for (const [procurement, valid] of cases) {
      expect(
        ok(itemDocSchema, { ...item, procurement }),
        JSON.stringify(Object.keys(procurement)),
      ).toBe(valid);
    }
  });

  it('photos (D-094): JPEG files with download URLs, bounded size and dimensions', () => {
    const url = (file: string) =>
      `https://firebasestorage.googleapis.com/v0/b/pilotbin-dev.firebasestorage.app/o/companies%2Fc%2Fitems%2Fi%2Fphotos%2Fintent%2F${file}?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e`;
    const photo = {
      intentId: 'intentAAAAAAAAAAAAA1',
      url: url('photo.jpg'),
      thumbUrl: url('thumb.jpg'),
      width: 1600,
      height: 1200,
      sizeBytes: 320_000,
      thumbSizeBytes: 24_000,
      uploadedBy: 'uid-1',
      uploadedAt: item.createdAt,
    };
    expect(ok(itemDocSchema, { ...item, photo })).toBe(true);
    // The emulator's host is allowed too; nothing else is.
    const emulator = url('photo.jpg').replace(
      'https://firebasestorage.googleapis.com',
      'http://127.0.0.1:10199',
    );
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, url: emulator } })).toBe(true);
    for (const bad of [
      url('photo.jpg').replace('firebasestorage.googleapis.com', 'evil.example'),
      'javascript:alert(1)',
      url('photo.jpg').replace(/&token=.*/, ''),
      `${url('photo.jpg')}&x=1`,
    ]) {
      expect(ok(itemDocSchema, { ...item, photo: { ...photo, url: bad } }), bad).toBe(false);
    }
    expect(
      ok(itemDocSchema, { ...item, photo: { ...photo, sizeBytes: 2 * 1024 * 1024 + 1 } }),
    ).toBe(false);
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, width: 1601 } })).toBe(false);
    expect(ok(itemDocSchema, { ...item, photo: { ...photo, contentType: 'image/png' } })).toBe(
      false,
    );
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
