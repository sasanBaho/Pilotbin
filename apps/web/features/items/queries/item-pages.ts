import {
  itemDocSchema,
  itemQuerySpecs,
  MAX_ITEM_PAGES,
  mergeSearchPage,
  nameMatchesSearch,
  type CompanyId,
  type ItemDoc,
  type ItemListRequest,
  type ItemQuerySpec,
} from '@pilotbin/shared';
import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';

/** One listed item. */
export interface ListedItem {
  id: string;
  item: ItemDoc;
}

/** Where each query branch stopped: a cursor, or 'done' once it returned a short page. */
export interface ItemPagingState {
  cursors: Partial<Record<ItemQuerySpec['branch'], DocumentSnapshot | 'done'>>;
  seen: ReadonlySet<string>;
  pages: number;
}

export const FIRST_PAGE: ItemPagingState = { cursors: {}, seen: new Set(), pages: 0 };

/**
 * The Firestore query for one spec (D-076): always `companies/{companyId}/items`, the members-read
 * collection (rules v3), never a collection group. `__name__` orders ties so cursors never repeat
 * or skip an item.
 */
export function itemQuery(
  db: Firestore,
  companyId: CompanyId,
  spec: ItemQuerySpec,
  after?: DocumentSnapshot,
) {
  const constraints = [
    ...spec.where.map((w) => where(w.field, w.op, w.value)),
    ...spec.orderBy.map((o) =>
      orderBy(o.field === '__name__' ? documentId() : o.field, o.direction),
    ),
    ...(after === undefined ? [] : [startAfter(after)]),
    limit(spec.limit),
  ];
  return query(collection(db, 'companies', companyId, 'items'), ...constraints);
}

/**
 * The next page: one query for the list, two for a search (merged: name matches, then SKU
 * matches not yet shown). A name match must hold the whole search at a word start (D-214): a
 * search longer than the stored keys is looked up by its first characters. A branch that
 * returned a short page is done. At most MAX_ITEM_PAGES
 * per screen; malformed documents are skipped.
 */
export async function fetchItemPage(
  db: Firestore,
  companyId: CompanyId,
  request: ItemListRequest,
  state: ItemPagingState,
): Promise<{ items: ListedItem[]; state: ItemPagingState; more: boolean }> {
  const specs = itemQuerySpecs(request);
  if (state.pages >= MAX_ITEM_PAGES) return { items: [], state, more: false };
  const cursors = { ...state.cursors };
  const results = await Promise.all(
    specs.map(async (spec) => {
      const cursor = cursors[spec.branch];
      if (cursor === 'done') return { spec, docs: [] };
      const snapshot = await getDocs(itemQuery(db, companyId, spec, cursor));
      const last = snapshot.docs.at(-1);
      cursors[spec.branch] =
        snapshot.docs.length < spec.limit || last === undefined ? 'done' : last;
      return { spec, docs: snapshot.docs };
    }),
  );
  const parse = (docs: DocumentSnapshot[]): ListedItem[] =>
    docs.flatMap((d) => {
      const parsed = itemDocSchema.safeParse(d.data());
      return parsed.success ? [{ id: d.id, item: parsed.data }] : [];
    });
  const of = (branch: ItemQuerySpec['branch']) =>
    parse(results.find((r) => r.spec.branch === branch)?.docs ?? []);
  const merged =
    specs.length === 1 && specs[0]?.branch === 'list'
      ? { items: of('list'), seen: state.seen }
      : mergeSearchPage(
          of('name').filter(({ item }) => nameMatchesSearch(item.nameLower, request.search)),
          of('sku'),
          state.seen,
        );
  const pages = state.pages + 1;
  const more = pages < MAX_ITEM_PAGES && specs.some((spec) => cursors[spec.branch] !== 'done');
  return { items: merged.items, state: { cursors, seen: merged.seen, pages }, more };
}
