import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  allItemListShapes,
  ITEM_COUNT_KINDS,
  ITEM_PAGE_SIZE,
  itemCountWhere,
  LOW_LIST_SIZE,
  lowStockListSpec,
  itemListRequestSchema,
  itemQuerySpecs,
  maxReadsPerPage,
  mergeSearchPage,
  nameMatchesSearch,
  nameWordKey,
  PREFIX_END,
  requiredIndex,
  searchPrefix,
} from './item-list';

const request = (input: Record<string, unknown> = {}) => itemListRequestSchema.parse(input);

describe('firestore.indexes.json matches the query shapes exactly (D-076)', () => {
  const file = JSON.parse(
    readFileSync(new URL('../../../../firebase/firestore.indexes.json', import.meta.url), 'utf8'),
  ) as { indexes: Array<{ collectionGroup: string }> };
  const key = (index: unknown) => JSON.stringify(index);

  /**
   * Indexes that belong to other queries, each with its owner. Anything else in the file must be
   * derived from an item list shape.
   */
  const OWNED_ELSEWHERE = new Map([
    ['members', 'members list by status and role (D-067)'],
    ['invites', 'pending invites by email and by expiry (D-067)'],
    ['billing', 'trial sweep collection-group query (D-069)'],
    ['events', 'the email dispatcher: pending events of the last day (D-180)'],
    ['notificationDeliveries', 'the email dispatcher: deliveries due (D-180)'],
    [
      'stockMovements',
      "an item's History and its filters (D-083, D-100); the integrity sum (D-092)",
    ],
    ['auditLog', "an item's History for managers, and its filters (D-083, D-100)"],
    [
      'confirmRequests',
      "the Requests list (D-093, D-109); a member's open requests and banner (D-111)",
    ],
    [
      'purchaseRequests',
      "Restock: Reported, On order and Closed, the overdue count (D-125); an item's reports in its History (D-137)",
    ],
    [
      'usageMonths',
      "the dashboard's Material costs: a month's total and top 10, and the partial note (D-195)",
    ],
  ]);

  const needed = new Map<string, string>();
  for (const shape of allItemListShapes()) {
    for (const spec of itemQuerySpecs(request(shape))) {
      needed.set(key(requiredIndex(spec)), JSON.stringify({ shape, branch: spec.branch }));
    }
  }

  it('every shape has its composite index in the file', () => {
    const present = new Set(file.indexes.map(key));
    const missing = [...needed.entries()].filter(([index]) => !present.has(index));
    expect(missing.map(([, shape]) => shape)).toEqual([]);
  });

  it('the file has no item index that no shape uses, and no other unowned index', () => {
    const unused = file.indexes.filter(
      (index) =>
        !needed.has(key(index)) &&
        !(index.collectionGroup !== 'items' && OWNED_ELSEWHERE.has(index.collectionGroup)),
    );
    expect(unused).toEqual([]);
  });

  it('40 item indexes for 52 shapes (well under the 200-index limit)', () => {
    // Out of stock (D-116) adds four shapes and no index: it runs on "Lowest stock first"'s.
    // The word search (D-214) adds 8: no facet or one of three, with or without low stock.
    expect(allItemListShapes()).toHaveLength(52);
    expect(needed.size).toBe(40);
  });
});

describe('query specs', () => {
  it('the default is active items by name, one page, scoped by status', () => {
    const [spec] = itemQuerySpecs(request());
    expect(spec).toEqual({
      branch: 'list',
      where: [{ field: 'status', op: '==', value: 'active' }],
      orderBy: [
        { field: 'nameLower', direction: 'asc' },
        { field: '__name__', direction: 'asc' },
      ],
      limit: ITEM_PAGE_SIZE,
    });
  });

  it('archived items only on request; low stock only for active items', () => {
    expect(itemQuerySpecs(request({ status: 'archived' }))[0]?.where).toEqual([
      { field: 'status', op: '==', value: 'archived' },
    ]);
    expect(
      itemListRequestSchema.safeParse({ status: 'archived', lowStockOnly: true }).success,
    ).toBe(false);
  });

  it('one facet plus low stock; sorts by name, quantity or most recently updated', () => {
    const [spec] = itemQuerySpecs(
      request({
        facet: { field: 'supplierId', id: 'supplierAAAAAAAAAAA1' },
        lowStockOnly: true,
        sort: 'updated',
      }),
    );
    expect(spec?.where.map((w) => w.field)).toEqual(['status', 'supplierId', 'lowStock']);
    expect(spec?.orderBy).toEqual([
      { field: 'updatedAt', direction: 'desc' },
      { field: '__name__', direction: 'desc' },
    ]);
    expect(itemListRequestSchema.safeParse({ facet: [{}, {}] }).success).toBe(false);
  });
});

describe('out of stock (D-116)', () => {
  it('active items at 0 or below, lowest first whatever the sort, with a facet', () => {
    for (const sort of ['name', 'quantity', 'updated'] as const) {
      expect(itemQuerySpecs(request({ outOfStockOnly: true, sort }))).toEqual([
        {
          branch: 'list',
          where: [
            { field: 'status', op: '==', value: 'active' },
            { field: 'quantity', op: '<=', value: 0 },
          ],
          orderBy: [
            { field: 'quantity', direction: 'asc' },
            { field: '__name__', direction: 'asc' },
          ],
          limit: ITEM_PAGE_SIZE,
        },
      ]);
    }
    const [faceted] = itemQuerySpecs(
      request({ outOfStockOnly: true, facet: { field: 'locationId', id: 'locationAAAAAAAAAAA1' } }),
    );
    expect(faceted?.where.map((w) => w.field)).toEqual(['status', 'locationId', 'quantity']);
  });

  it('never archived, never with low stock, never searched (that would need an index)', () => {
    for (const input of [
      { outOfStockOnly: true, status: 'archived' },
      { outOfStockOnly: true, lowStockOnly: true },
      { outOfStockOnly: true, search: 'pr' },
    ]) {
      expect(itemListRequestSchema.safeParse(input).success).toBe(false);
    }
    expect(itemListRequestSchema.safeParse({ outOfStockOnly: true, search: '  ' }).success).toBe(
      true,
    );
  });
});

describe('the dashboard counts (FR-DASH-01, D-116)', () => {
  it('each is the filter of the list its card opens: active, low stock, out of stock', () => {
    expect(ITEM_COUNT_KINDS).toEqual(['active', 'low', 'out']);
    expect(itemCountWhere('active')).toEqual([{ field: 'status', op: '==', value: 'active' }]);
    // Low: the flag, and still in stock; an out-of-stock item counts only as out (D-121).
    expect(itemCountWhere('low')).toEqual([
      { field: 'status', op: '==', value: 'active' },
      { field: 'lowStock', op: '==', value: true },
      { field: 'quantity', op: '>', value: 0 },
    ]);
    expect(itemCountWhere('out')).toEqual([
      { field: 'status', op: '==', value: 'active' },
      { field: 'quantity', op: '<=', value: 0 },
    ]);
  });
});

describe('the dashboard low-stock list (FR-DASH-02, D-117)', () => {
  it('active low items, out of stock too, lowest first, the first 10 (D-117, D-121)', () => {
    expect(LOW_LIST_SIZE).toBe(10);
    expect(lowStockListSpec()).toEqual({
      branch: 'list',
      where: [
        { field: 'status', op: '==', value: 'active' },
        { field: 'lowStock', op: '==', value: true },
      ],
      orderBy: [
        { field: 'quantity', direction: 'asc' },
        { field: '__name__', direction: 'asc' },
      ],
      limit: 10,
    });
  });
});

describe('search (D-013, D-076, D-214)', () => {
  it('ignores case and spacing via the stored keys: any word of the name, the start of the SKU', () => {
    const specs = itemQuerySpecs(request({ search: '  Exterior   PRIMER ', sort: 'quantity' }));
    expect(specs.map((s) => s.branch)).toEqual(['name', 'sku']);
    expect(specs[0]?.where).toEqual([
      { field: 'nameWords', op: 'array-contains', value: 'exterior primer' },
      { field: 'status', op: '==', value: 'active' },
    ]);
    expect(specs[1]?.where.slice(1)).toEqual([
      { field: 'skuLower', op: '>=', value: 'exterior primer' },
      { field: 'skuLower', op: '<', value: `exterior primer${PREFIX_END}` },
    ]);
    // A search is in name order (the SKU query in SKU order); the chosen sort doesn't apply.
    expect(specs[0]?.orderBy[0]).toEqual({ field: 'nameLower', direction: 'asc' });
    expect(specs[1]?.orderBy[0]).toEqual({ field: 'skuLower', direction: 'asc' });
  });

  it('the name query has the facet and low stock too; its index leads with the word keys', () => {
    const [name] = itemQuerySpecs(
      request({
        search: 'ink',
        facet: { field: 'locationId', id: 'locationAAAAAAAAAAA1' },
        lowStockOnly: true,
      }),
    );
    expect(name?.where.map((w) => w.field)).toEqual([
      'nameWords',
      'status',
      'locationId',
      'lowStock',
    ]);
    expect(name === undefined ? null : requiredIndex(name).fields).toEqual([
      { fieldPath: 'nameWords', arrayConfig: 'CONTAINS' },
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'locationId', order: 'ASCENDING' },
      { fieldPath: 'lowStock', order: 'ASCENDING' },
      { fieldPath: 'nameLower', order: 'ASCENDING' },
    ]);
  });

  it('a search longer than the stored keys looks up its first 20 characters; the page checks the rest', () => {
    expect(nameWordKey('blue ink')).toBe('blue ink');
    expect(nameWordKey('exterior primer gray 1 l')).toBe('exterior primer gray');
    // Never ends with a space, as no stored key does.
    expect(nameWordKey('exterior primer gra y')).toBe('exterior primer gra');
    expect(nameMatchesSearch('exterior primer gray 1 l', 'Primer GRAY 1')).toBe(true);
    expect(nameMatchesSearch('exterior primer gray 2 l', 'primer gray 1')).toBe(false);
    expect(nameMatchesSearch('anything', '  ')).toBe(true);
  });

  it('% * _ and quotes are plain text: Firestore has no pattern characters', () => {
    for (const text of ['50%', 'a*b', 'x_y', "it's", 'C:\\path']) {
      expect(searchPrefix(text).prefix).toBe(text.toLowerCase());
      expect(itemQuerySpecs(request({ search: text }))[0]?.where[0]?.value).toBe(
        text.toLowerCase(),
      );
    }
  });

  it('the upper bound keeps names that continue with an emoji or any high character', () => {
    // UTF-8 byte order (production): U+10FFFF is above every character, unlike the usual U+F8FF.
    // The emulator orders emoji below U+F8FF, so its tests can't catch this; this test does.
    const bound = `paint${PREFIX_END}`;
    for (const name of ['paint 🎨', 'paint\uFFFD', 'paintａ', 'paint\u{1F600}']) {
      expect(Buffer.compare(Buffer.from(name), Buffer.from(bound))).toBe(-1);
    }
    expect(Buffer.compare(Buffer.from('paint🎨'), Buffer.from('paint\uf8ff'))).toBe(1);
  });

  it('an empty or blank search is the plain list', () => {
    expect(searchPrefix('   ').prefix).toBeNull();
    expect(itemQuerySpecs(request({ search: ' \t ', sort: 'quantity' }))[0]?.branch).toBe('list');
  });

  it('a search longer than a SKU skips the SKU query; longer than a name runs no query', () => {
    expect(itemQuerySpecs(request({ search: 'x'.repeat(65) })).map((s) => s.branch)).toEqual([
      'name',
    ]);
    expect(itemQuerySpecs(request({ search: 'x'.repeat(121) }))).toEqual([]);
    expect(itemListRequestSchema.safeParse({ search: 'x'.repeat(1001) }).success).toBe(false);
  });
});

describe('read-cost budget (D-076)', () => {
  it('25 reads per page for a list, 50 for a search, 0 for an impossible search', () => {
    expect(maxReadsPerPage(request())).toBe(25);
    expect(maxReadsPerPage(request({ lowStockOnly: true, sort: 'quantity' }))).toBe(25);
    expect(maxReadsPerPage(request({ search: 'pr' }))).toBe(50);
    expect(maxReadsPerPage(request({ search: 'x'.repeat(200) }))).toBe(0);
  });
});

describe('merging a search page', () => {
  it('name matches first, then SKU matches not already shown, across pages', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const c = { id: 'c' };
    const first = mergeSearchPage([a, b], [b, c], new Set());
    expect(first.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    const second = mergeSearchPage([c, { id: 'd' }], [a], first.seen);
    expect(second.items.map((i) => i.id)).toEqual(['d']);
  });
});
