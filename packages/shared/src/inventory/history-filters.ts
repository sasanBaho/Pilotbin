/**
 * An item's History filters (D-100) as query plans: which sources a filter reads (movements,
 * every member; the item's audit entries, managers only) and with what filters. Filters narrow
 * the queries themselves, never the rows after reading. Pure: the web builds its queries from a
 * plan, the rules tests run the same queries, and cloud-check-items runs every shape over REST.
 */
export type HistoryChip = 'all' | 'stock' | 'restock' | 'edits' | 'photos' | 'corrections';

export interface HistoryFilter {
  chip: HistoryChip;
  /** "Only mine": the signed-in person's uid, or null. */
  mine: string | null;
  /** A company-calendar range as instants: from (inclusive) to (exclusive). */
  range: { from: number; to: number } | null;
}

export const ALL_HISTORY: HistoryFilter = { chip: 'all', mine: null, range: null };

/** Movement sources that are stock changes (corrections have their own chip). */
export const STOCK_SOURCES = ['manual', 'delivery', 'import', 'initial'] as const;
export const EDIT_ACTIONS = ['item.created', 'item.updated', 'item.archived', 'item.restored'];
export const PHOTO_ACTIONS = ['item.photo_added', 'item.photo_replaced', 'item.photo_removed'];

/**
 * The chips each role gets: Edits and Photos come from the audit log, managers only (D-100).
 * Restock (D-137) is every member's: the item's reports and their steps, which every member reads.
 */
export function chipsFor(isManager: boolean): HistoryChip[] {
  return isManager
    ? ['all', 'stock', 'restock', 'edits', 'photos', 'corrections']
    : ['all', 'stock', 'restock', 'corrections'];
}

/**
 * Whether a chip shows restock steps (D-137): All and Restock. The steps aren't a plan here: they
 * come from the item's reports and each report's history, read by the web's restock source.
 */
export function showsRestock(chip: HistoryChip): boolean {
  return chip === 'all' || chip === 'restock';
}

/** A string, a list of strings (`in`), or an instant in ms (a range on `createdAt`). */
export type HistoryFilterClause = [
  field: string,
  op: '==' | 'in' | '>=' | '<',
  value: string | readonly string[] | number,
];
type Filter = HistoryFilterClause;

export interface SourcePlan {
  source: 'movements' | 'audit';
  filters: Filter[];
  /** Managers see the item's creation as its audit entry under All (D-083). */
  skipInitial: boolean;
}

/** Which sources a filter reads, and with what filters (D-100). Pure; tested on its own. */
export function historyPlan(itemId: string, isManager: boolean, f: HistoryFilter): SourcePlan[] {
  const range: Filter[] =
    f.range === null
      ? []
      : [
          ['createdAt', '>=', f.range.from],
          ['createdAt', '<', f.range.to],
        ];
  const movements = (extra: Filter[], skipInitial = false): SourcePlan => ({
    source: 'movements',
    filters: [
      ['itemId', '==', itemId],
      ...extra,
      ...(f.mine === null ? [] : [['performedBy', '==', f.mine] as Filter]),
      ...range,
    ],
    skipInitial,
  });
  const audit = (extra: Filter[]): SourcePlan => ({
    source: 'audit',
    filters: [
      ['targetType', '==', 'item'],
      ['targetId', '==', itemId],
      ...extra,
      ...(f.mine === null ? [] : [['actorUid', '==', f.mine] as Filter]),
      ...range,
    ],
    skipInitial: false,
  });
  switch (f.chip) {
    case 'all':
      return isManager ? [audit([]), movements([], true)] : [movements([])];
    case 'stock':
      return [movements([['source.type', 'in', [...STOCK_SOURCES]]])];
    case 'corrections':
      return [movements([['source.type', '==', 'correction']])];
    // Restock steps only (D-137): no movement or audit query (see showsRestock).
    case 'restock':
      return [];
    case 'edits':
      return isManager ? [audit([['action', 'in', EDIT_ACTIONS]])] : [];
    case 'photos':
      return isManager ? [audit([['action', 'in', PHOTO_ACTIONS]])] : [];
  }
}
