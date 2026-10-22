import {
  ITEM_FACETS,
  ITEM_SORTS,
  itemListRequestSchema,
  type ItemFacet,
  type ItemListRequest,
  type ItemSort,
} from '@pilotbin/shared';

/** What the list shows: everything active, low stock only, or archived (managers). */
export type ItemShow = 'all' | 'low' | 'archived';

/** The list's state as page parameters (D-079), so going back from an item restores it. */
export interface ListParams {
  q: string;
  show: ItemShow;
  facet: { field: ItemFacet; id: string } | null;
  sort: ItemSort;
}

export const DEFAULT_PARAMS: ListParams = { q: '', show: 'all', facet: null, sort: 'name' };

/** Reads the parameters; anything odd falls back to the default. Archived is for managers. */
export function readListParams(
  search: Pick<URLSearchParams, 'get'>,
  isManager: boolean,
): ListParams {
  const show = search.get('show');
  const sort = search.get('sort');
  const facet = /^([a-zA-Z]+):([A-Za-z0-9]{20})$/.exec(search.get('facet') ?? '');
  const field = facet?.[1] as ItemFacet | undefined;
  return {
    q: (search.get('q') ?? '').slice(0, 200),
    show: show === 'low' || (show === 'archived' && isManager) ? show : 'all',
    facet:
      field !== undefined && ITEM_FACETS.includes(field) && facet?.[2] !== undefined
        ? { field, id: facet[2] }
        : null,
    sort: ITEM_SORTS.includes(sort as ItemSort) ? (sort as ItemSort) : 'name',
  };
}

/** Only what differs from the defaults goes into the address. */
export function listParamsQuery(params: ListParams): Record<string, string> {
  const out: Record<string, string> = {};
  if (params.q.trim() !== '') out['q'] = params.q;
  if (params.show !== 'all') out['show'] = params.show;
  if (params.facet !== null) out['facet'] = `${params.facet.field}:${params.facet.id}`;
  if (params.sort !== 'name') out['sort'] = params.sort;
  return out;
}

export function toRequest(params: ListParams): ItemListRequest {
  return itemListRequestSchema.parse({
    status: params.show === 'archived' ? 'archived' : 'active',
    search: params.q,
    facet: params.facet,
    lowStockOnly: params.show === 'low',
    sort: params.sort,
  });
}
