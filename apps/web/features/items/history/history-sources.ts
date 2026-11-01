import {
  auditEntryDocSchema,
  historyPlan,
  showsRestock,
  stockMovementDocSchema,
  type HistoryFilter,
  type SourcePlan,
  type AuditEntryDoc,
  type StockMovementDoc,
} from '@pilotbin/shared';
import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

import { HISTORY_PAGE_SIZE, type FetchSource, type HistoryEntry } from './history-pager';
import { restockSource, type RestockStepEntry } from './restock-source';

export {
  ALL_HISTORY,
  chipsFor,
  EDIT_ACTIONS,
  historyPlan,
  PHOTO_ACTIONS,
  showsRestock,
  STOCK_SOURCES,
  type HistoryChip,
  type HistoryFilter,
  type SourcePlan,
} from '@pilotbin/shared';

/**
 * The reads behind an item's History (D-083, D-085, D-100), each one-time, newest first, with the
 * document ID breaking ties so a cursor never repeats or skips an entry:
 * - movements: `stockMovements` where itemId == X, every member;
 * - audit entries: `auditLog` where targetType == 'item' and targetId == X, managers only: the
 *   page never runs it for an employee, and the rules refuse it anyway;
 * - restock steps (D-137): the item's reports newest first and their steps, every member, under
 *   All and Restock (`restock-source.ts`).
 * Filters (D-100) narrow the queries themselves, never the rows after reading, so a page holds up
 * to 25 matching entries and the 8-page cap counts matching entries only. Every shape has its
 * composite index (firestore.indexes.json). A document that fails its schema is skipped.
 */
export type HistoryItem =
  | (HistoryEntry & { kind: 'audit'; entry: AuditEntryDoc })
  | (HistoryEntry & { kind: 'movement'; movement: StockMovementDoc })
  | RestockStepEntry;

type Cursor = QueryDocumentSnapshot;

/** One page of a plan's query: newest first, 25, after the cursor. The rules tests run it too. */
export function historyQuery(
  db: Firestore,
  companyId: string,
  plan: SourcePlan,
  after: Cursor | null = null,
) {
  // A range bound is an instant in ms; Firestore compares Timestamps.
  const constraints: QueryConstraint[] = plan.filters.map(([field, op, value]) =>
    where(field, op, typeof value === 'number' ? Timestamp.fromMillis(value) : value),
  );
  return query(
    collection(db, 'companies', companyId, plan.source === 'audit' ? 'auditLog' : 'stockMovements'),
    ...constraints,
    orderBy('createdAt', 'desc'),
    orderBy(documentId(), 'desc'),
    ...(after === null ? [] : [startAfter(after)]),
    limit(HISTORY_PAGE_SIZE),
  );
}

async function page(db: Firestore, companyId: string, plan: SourcePlan, after: Cursor | null) {
  const snapshot = await getDocs(historyQuery(db, companyId, plan, after));
  const last = snapshot.docs.at(-1);
  return {
    docs: snapshot.docs,
    cursor: snapshot.docs.length === HISTORY_PAGE_SIZE && last !== undefined ? last : null,
  };
}

function movementSource(
  db: Firestore,
  companyId: string,
  plan: SourcePlan,
): FetchSource<HistoryItem, Cursor> {
  const { skipInitial } = plan;
  return async (after) => {
    const { docs, cursor } = await page(db, companyId, plan, after);
    const entries = docs.flatMap((d): HistoryItem[] => {
      const parsed = stockMovementDocSchema.safeParse(d.data());
      if (!parsed.success) return [];
      // Managers see the item's creation as its audit entry, which says the same (D-083).
      if (skipInitial && parsed.data.source.type === 'initial') return [];
      return [
        {
          key: `movement:${d.id}`,
          kind: 'movement',
          id: d.id,
          at: parsed.data.createdAt.toMillis(),
          movement: parsed.data,
        },
      ];
    });
    return { entries, cursor };
  };
}

function auditSource(
  db: Firestore,
  companyId: string,
  plan: SourcePlan,
): FetchSource<HistoryItem, Cursor> {
  return async (after) => {
    const { docs, cursor } = await page(db, companyId, plan, after);
    const entries = docs.flatMap((d): HistoryItem[] => {
      const parsed = auditEntryDocSchema.safeParse(d.data());
      if (!parsed.success) return [];
      return [
        {
          key: `audit:${d.id}`,
          kind: 'audit',
          id: d.id,
          at: parsed.data.createdAt.toMillis(),
          entry: parsed.data,
        },
      ];
    });
    return { entries, cursor };
  };
}

/** The sources a filter reads, ready for createHistoryPager. */
export function historySources(
  db: Firestore,
  companyId: string,
  itemId: string,
  isManager: boolean,
  filter: HistoryFilter,
): Array<FetchSource<HistoryItem, Cursor>> {
  const planned = historyPlan(itemId, isManager, filter).map((plan) =>
    plan.source === 'audit'
      ? auditSource(db, companyId, plan)
      : movementSource(db, companyId, plan),
  );
  if (!showsRestock(filter.chip)) return planned;
  const restock = restockSource(db, companyId, itemId, filter);
  // Under All a failed restock read (its index still building after a deploy, say) leaves the
  // steps out rather than the whole History; the Restock chip shows the failure (D-137).
  return filter.chip === 'all'
    ? [...planned, (after) => restock(after).catch(() => ({ entries: [], cursor: null }))]
    : [...planned, restock];
}
