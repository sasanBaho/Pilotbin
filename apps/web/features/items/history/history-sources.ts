import {
  auditEntryDocSchema,
  stockMovementDocSchema,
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
  where,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

import { HISTORY_PAGE_SIZE, type FetchSource, type HistoryEntry } from './history-pager';

/**
 * The two reads behind an item's History (D-083, D-085), each one-time, newest first, with the
 * document ID breaking ties so a cursor never repeats or skips an entry:
 * - movements: `stockMovements` where itemId == X (index itemId ↑, createdAt ↓), every member;
 * - audit entries: `auditLog` where targetType == 'item' and targetId == X (index targetType ↑,
 *   targetId ↑, createdAt ↓), managers only: the page never runs it for an employee, and the
 *   rules refuse it anyway.
 * A document that fails its schema is skipped, never shown.
 */
export type HistoryItem =
  | (HistoryEntry & { kind: 'audit'; entry: AuditEntryDoc })
  | (HistoryEntry & { kind: 'movement'; movement: StockMovementDoc });

type Cursor = QueryDocumentSnapshot;

async function page(
  db: Firestore,
  path: [string, ...string[]],
  filters: QueryConstraint[],
  after: Cursor | null,
) {
  const snapshot = await getDocs(
    query(
      collection(db, ...path),
      ...filters,
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
      ...(after === null ? [] : [startAfter(after)]),
      limit(HISTORY_PAGE_SIZE),
    ),
  );
  const last = snapshot.docs.at(-1);
  return {
    docs: snapshot.docs,
    cursor: snapshot.docs.length === HISTORY_PAGE_SIZE && last !== undefined ? last : null,
  };
}

export function movementSource(
  db: Firestore,
  companyId: string,
  itemId: string,
  { skipInitial }: { skipInitial: boolean },
): FetchSource<HistoryItem, Cursor> {
  return async (after) => {
    const { docs, cursor } = await page(
      db,
      ['companies', companyId, 'stockMovements'],
      [where('itemId', '==', itemId)],
      after,
    );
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

export function auditSource(
  db: Firestore,
  companyId: string,
  itemId: string,
): FetchSource<HistoryItem, Cursor> {
  return async (after) => {
    const { docs, cursor } = await page(
      db,
      ['companies', companyId, 'auditLog'],
      [where('targetType', '==', 'item'), where('targetId', '==', itemId)],
      after,
    );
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
