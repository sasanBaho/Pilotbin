import { z } from 'zod';

import {
  ITEM_NAME_MAX,
  matchesWordStart,
  NAME_WORD_KEY_MAX,
  nameKey,
  SKU_MAX,
} from '../schemas/inventory';

/**
 * The item list (FR-INV-05, D-013, D-076): every query shape the UI can produce is defined here,
 * as data. The web turns a spec into a Firestore query on `companies/{cid}/items` (nothing
 * else); a test derives each spec's composite index and checks firestore.indexes.json against
 * the whole set, since the emulator does not enforce indexes.
 */

/** Items per page, and pages one screen may load before asking to narrow the list (D-076). */
export const ITEM_PAGE_SIZE = 25;
export const MAX_ITEM_PAGES = 8;

export const ITEM_SORTS = ['name', 'quantity', 'updated'] as const;
export type ItemSort = (typeof ITEM_SORTS)[number];

/** One facet at a time (D-076). */
export const ITEM_FACETS = ['categoryId', 'supplierId', 'locationId'] as const;
export type ItemFacet = (typeof ITEM_FACETS)[number];

/** What the list screen asks for. Archived items are listed only when asked for. */
export const itemListRequestSchema = z
  .strictObject({
    status: z.enum(['active', 'archived']).default('active'),
    /**
     * Free text, ignoring case (see searchPrefix): matched at the start of any word of the name
     * (D-214), or at the start of the SKU.
     */
    search: z.string().max(1000).default(''),
    facet: z
      .strictObject({ field: z.enum(ITEM_FACETS), id: z.string().regex(/^[A-Za-z0-9]{20}$/) })
      .nullable()
      .default(null),
    lowStockOnly: z.boolean().default(false),
    /** At 0 or below (D-116): a range on quantity, so always in quantity order and never searched. */
    outOfStockOnly: z.boolean().default(false),
    sort: z.enum(ITEM_SORTS).default('name'),
  })
  .refine((r) => !(r.lowStockOnly && r.status === 'archived'), {
    error: 'Low stock applies to active items only.',
  })
  .refine((r) => !(r.outOfStockOnly && (r.status === 'archived' || r.lowStockOnly)), {
    error: 'Out of stock applies to active items only, and not with low stock.',
  })
  .refine((r) => !(r.outOfStockOnly && searchPrefix(r.search).prefix !== null), {
    error: 'Out of stock is not searched.',
  });
export type ItemListRequest = z.output<typeof itemListRequestSchema>;

/**
 * Upper bound for a prefix range. Firestore orders strings by UTF-8 bytes, so the common
 * '' sentinel would miss names whose next character is above U+F8FF (an emoji, say);
 * U+10FFFF is the highest code point, so `key < prefix + PREFIX_END` keeps every continuation.
 */
export const PREFIX_END = '\u{10FFFF}';

/**
 * The search as a stored-key prefix: the same normalization as `nameLower`/`skuLower`
 * (NFKC, whitespace collapsed, trimmed, lower case). Firestore has no pattern characters, so %,
 * *, _ and the like are matched as plain text: there is nothing to escape. Empty → no search
 * (the plain list). Longer than any name could be → `tooLong` (no query, no reads).
 */
export function searchPrefix(search: string): { prefix: string | null; tooLong: boolean } {
  const prefix = nameKey(search);
  if (prefix === '') return { prefix: null, tooLong: false };
  return { prefix, tooLong: prefix.length > ITEM_NAME_MAX };
}

export interface WhereClause {
  field: string;
  op: '==' | '>' | '>=' | '<' | '<=' | 'array-contains';
  value: string | boolean | number;
}
export interface OrderClause {
  field: string;
  direction: 'asc' | 'desc';
}
/** One Firestore query on the company's items collection; `__name__` breaks ties for cursors. */
export interface ItemQuerySpec {
  /** Which branch of a search, or the plain list. */
  branch: 'list' | 'name' | 'sku';
  where: WhereClause[];
  orderBy: OrderClause[];
  limit: number;
}

const SORT_ORDER: Record<ItemSort, OrderClause> = {
  name: { field: 'nameLower', direction: 'asc' },
  quantity: { field: 'quantity', direction: 'asc' },
  updated: { field: 'updatedAt', direction: 'desc' },
};

/**
 * The key a name search looks up in `nameWords` (D-214): the search itself, or its first
 * NAME_WORD_KEY_MAX characters when longer (the rest is checked by nameMatchesSearch).
 */
export function nameWordKey(prefix: string): string {
  const chars = Array.from(prefix);
  return chars.length <= NAME_WORD_KEY_MAX
    ? prefix
    : chars.slice(0, NAME_WORD_KEY_MAX).join('').trimEnd();
}

/**
 * The queries for one page. The plain list is one query in the chosen sort. A search is two
 * queries, each in its own key order, merged by mergeSearchPage; the chosen sort doesn't apply
 * to a search. The name query finds the search at the start of any word of the name (D-214:
 * `nameWords` contains its key; in name order); the SKU query is a prefix range on `skuLower`
 * (skipped when the prefix is longer than any SKU). A search too long to match anything is no
 * query at all.
 */
export function itemQuerySpecs(request: ItemListRequest): ItemQuerySpec[] {
  const equality: WhereClause[] = [{ field: 'status', op: '==', value: request.status }];
  if (request.facet !== null) {
    equality.push({ field: request.facet.field, op: '==', value: request.facet.id });
  }
  if (request.lowStockOnly) equality.push({ field: 'lowStock', op: '==', value: true });

  if (request.outOfStockOnly) {
    // D-116: the range is on quantity, so quantity must lead the order (any other sort would
    // need an index of its own). It uses the "Lowest stock first" indexes, facets included.
    return [
      {
        branch: 'list',
        where: [...equality, { field: 'quantity', op: '<=', value: 0 }],
        orderBy: [
          { field: 'quantity', direction: 'asc' },
          { field: '__name__', direction: 'asc' },
        ],
        limit: ITEM_PAGE_SIZE,
      },
    ];
  }

  const { prefix, tooLong } = searchPrefix(request.search);
  if (tooLong) return [];
  if (prefix === null) {
    const order = SORT_ORDER[request.sort];
    return [
      {
        branch: 'list',
        where: equality,
        orderBy: [order, { field: '__name__', direction: order.direction }],
        limit: ITEM_PAGE_SIZE,
      },
    ];
  }
  const name: ItemQuerySpec = {
    branch: 'name',
    where: [{ field: 'nameWords', op: 'array-contains', value: nameWordKey(prefix) }, ...equality],
    orderBy: [
      { field: 'nameLower', direction: 'asc' },
      { field: '__name__', direction: 'asc' },
    ],
    limit: ITEM_PAGE_SIZE,
  };
  const sku: ItemQuerySpec = {
    branch: 'sku',
    where: [
      ...equality,
      { field: 'skuLower', op: '>=', value: prefix },
      { field: 'skuLower', op: '<', value: `${prefix}${PREFIX_END}` },
    ],
    orderBy: [
      { field: 'skuLower', direction: 'asc' },
      { field: '__name__', direction: 'asc' },
    ],
    limit: ITEM_PAGE_SIZE,
  };
  return prefix.length > SKU_MAX ? [name] : [name, sku];
}

/** A composite index as firestore.indexes.json writes it. */
export interface CompositeIndex {
  collectionGroup: 'items';
  queryScope: 'COLLECTION';
  fields: Array<
    | { fieldPath: string; order: 'ASCENDING' | 'DESCENDING' }
    | { fieldPath: string; arrayConfig: 'CONTAINS' }
  >;
}

/**
 * The composite index a spec needs: its array-contains field (D-214), its equality fields, then
 * its order fields. `__name__` is
 * implied when it follows the last field's direction, and must be listed when it doesn't. Every
 * spec has the `status` equality and an order on another field, so every one needs a composite
 * index.
 */
export function requiredIndex(spec: ItemQuerySpec): CompositeIndex {
  const contains = spec.where.filter((w) => w.op === 'array-contains').map((w) => w.field);
  const equalities = spec.where.filter((w) => w.op === '==').map((w) => w.field);
  const fields = spec.orderBy.filter((o) => o.field !== '__name__');
  const tieBreak = spec.orderBy.find((o) => o.field === '__name__');
  const orders =
    tieBreak !== undefined && tieBreak.direction !== fields.at(-1)?.direction
      ? [...fields, tieBreak]
      : fields;
  return {
    collectionGroup: 'items',
    queryScope: 'COLLECTION',
    fields: [
      ...contains.map((fieldPath) => ({ fieldPath, arrayConfig: 'CONTAINS' as const })),
      ...equalities.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' as const })),
      ...orders.map((o) => ({
        fieldPath: o.field,
        order: o.direction === 'asc' ? ('ASCENDING' as const) : ('DESCENDING' as const),
      })),
    ],
  };
}

/**
 * Every request shape the UI can produce, with a placeholder search and facet ID: statuses ×
 * no facet or one of three × low-stock or not (active only) × three sorts, or a search; and
 * out of stock (active only) with each facet, in its one order.
 */
export function allItemListShapes(): ItemListRequest[] {
  const facets: Array<ItemListRequest['facet']> = [
    null,
    ...ITEM_FACETS.map((field) => ({ field, id: 'facetAAAAAAAAAAAAAA1' })),
  ];
  const shapes: ItemListRequest[] = [];
  for (const status of ['active', 'archived'] as const) {
    for (const facet of facets) {
      for (const lowStockOnly of status === 'active' ? [false, true] : [false]) {
        for (const sort of ITEM_SORTS) {
          shapes.push({ status, search: '', facet, lowStockOnly, outOfStockOnly: false, sort });
        }
        shapes.push({
          status,
          search: 'pr',
          facet,
          lowStockOnly,
          outOfStockOnly: false,
          sort: 'name',
        });
      }
      if (status === 'active') {
        shapes.push({
          status,
          search: '',
          facet,
          lowStockOnly: false,
          outOfStockOnly: true,
          sort: 'quantity',
        });
      }
    }
  }
  return shapes;
}

/** Reads one page costs at most: one per document, and at least one per query (D-076). */
export function maxReadsPerPage(request: ItemListRequest): number {
  return itemQuerySpecs(request).length * ITEM_PAGE_SIZE;
}

/**
 * Whether a name found by the name query matches the whole search (D-214): its key holds the
 * search at a word start. Always so for a search of up to NAME_WORD_KEY_MAX characters; a longer
 * one was looked up by its first characters only.
 */
export function nameMatchesSearch(nameLower: string, search: string): boolean {
  const { prefix } = searchPrefix(search);
  return prefix === null || matchesWordStart(nameLower, prefix);
}

/**
 * One page of a search: the name matches, then SKU matches that aren't already shown (an item
 * whose name and SKU both match appears once). `seen` carries across pages.
 */
export function mergeSearchPage<T extends { id: string }>(
  nameMatches: readonly T[],
  skuMatches: readonly T[],
  seen: ReadonlySet<string>,
): { items: T[]; seen: Set<string> } {
  const next = new Set(seen);
  const items: T[] = [];
  for (const item of [...nameMatches, ...skuMatches]) {
    if (next.has(item.id)) continue;
    next.add(item.id);
    items.push(item);
  }
  return { items, seen: next };
}

/**
 * The dashboard's item counts (FR-DASH-01, FR-DASH-04, D-116): each is a `count()` over the
 * filter of the Items list its card opens (All, Low stock, Out of stock), never a counter on a
 * document. An out-of-stock item counts only as out (D-121, owner): the Low-stock card counts
 * the stored flag with stock above 0 (`OUT_EXCLUDED`), on the Low stock list's own index
 * (status, lowStock, quantity). The Items Low stock list itself still shows out items too.
 */
export const ITEM_COUNTS = {
  active: {},
  low: { lowStockOnly: true },
  out: { outOfStockOnly: true },
} as const satisfies Record<string, z.input<typeof itemListRequestSchema>>;
export type ItemCountKind = keyof typeof ITEM_COUNTS;
export const ITEM_COUNT_KINDS = Object.keys(ITEM_COUNTS) as ItemCountKind[];

/** Out-of-stock items left out of the Low-stock card's count (D-121). */
export const OUT_EXCLUDED: WhereClause = { field: 'quantity', op: '>', value: 0 };

/**
 * A count's filter: the list query's where clauses, without its order or limit; for `low`, also
 * stock above 0 (D-121).
 */
export function itemCountWhere(kind: ItemCountKind): WhereClause[] {
  const [spec] = itemQuerySpecs(itemListRequestSchema.parse(ITEM_COUNTS[kind]));
  const where = spec?.where ?? [];
  return kind === 'low' ? [...where, OUT_EXCLUDED] : where;
}

/**
 * The dashboard's low-stock list (FR-DASH-02, D-117): the Low stock list in "Lowest stock first"
 * order, cut to its first 10. The same query shape as that list, so the same index. It shows
 * out-of-stock items too, marked Out (owner, D-121), though the Low-stock card doesn't count them.
 */
export const LOW_LIST_SIZE = 10;

export function lowStockListSpec(): ItemQuerySpec {
  const [spec] = itemQuerySpecs(
    itemListRequestSchema.parse({ lowStockOnly: true, sort: 'quantity' }),
  );
  if (spec === undefined) throw new Error('The low-stock list has no query.');
  return { ...spec, limit: LOW_LIST_SIZE };
}

/** The dashboard's recent activity (FR-DASH-03, D-117): the company's latest stock movements. */
export const RECENT_MOVEMENTS_SIZE = 10;
