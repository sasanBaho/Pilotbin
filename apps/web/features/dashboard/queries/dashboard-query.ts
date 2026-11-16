import {
  itemCountWhere,
  RECENT_MOVEMENTS_SIZE,
  type CompanyId,
  type ItemCountKind,
} from '@pilotbin/shared';
import {
  collection,
  documentId,
  limit,
  orderBy,
  query,
  where,
  type Firestore,
} from 'firebase/firestore';

/**
 * One item count (FR-DASH-04, D-116): `count()` over the filter of the Items list the card opens,
 * on `companies/{cid}/items` (every active member reads it). About one read per 1,000 items it
 * matches, and at least one.
 */
export function itemCountQuery(db: Firestore, companyId: CompanyId, kind: ItemCountKind) {
  return query(
    collection(db, 'companies', companyId, 'items'),
    ...itemCountWhere(kind).map((w) => where(w.field, w.op, w.value)),
  );
}

/**
 * Recent activity (FR-DASH-03, D-117): the company's latest 10 stock movements, newest first, on
 * `companies/{cid}/stockMovements` (every active member reads it) and the automatic single-field
 * index on `createdAt`; `__name__` breaks ties. At most 10 reads, at least 1.
 */
export function recentMovementsQuery(db: Firestore, companyId: CompanyId) {
  return query(
    collection(db, 'companies', companyId, 'stockMovements'),
    orderBy('createdAt', 'desc'),
    orderBy(documentId(), 'desc'),
    limit(RECENT_MOVEMENTS_SIZE),
  );
}
