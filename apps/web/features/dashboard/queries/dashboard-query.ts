import {
  CONFIRM_REQUEST_MAX_OPEN,
  itemCountWhere,
  lowStockListSpec,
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

import { itemQuery } from '../../items/queries/item-pages';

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
 * Every open request (managers, D-116): the Requests list's own index (status, createdAt desc).
 * A company has at most 100 open (D-110), so this one list holds them all: their number, and the
 * soonest due date, which no aggregation gives. One read per open request, and at least one.
 */
export function openRequestsQuery(db: Firestore, companyId: CompanyId) {
  return query(
    collection(db, 'companies', companyId, 'confirmRequests'),
    where('status', '==', 'open'),
    orderBy('createdAt', 'desc'),
    limit(CONFIRM_REQUEST_MAX_OPEN),
  );
}

/**
 * The low-stock list (FR-DASH-02, D-117): active low items, lowest first, the first 10. The Low
 * stock list's own query in "Lowest stock first" order, so its index (status, lowStock,
 * quantity). At most 10 reads, at least 1.
 */
export function lowStockListQuery(db: Firestore, companyId: CompanyId) {
  return itemQuery(db, companyId, lowStockListSpec());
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
