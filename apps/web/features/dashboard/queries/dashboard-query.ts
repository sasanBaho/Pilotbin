import {
  CONFIRM_REQUEST_MAX_OPEN,
  itemCountWhere,
  type CompanyId,
  type ItemCountKind,
} from '@pilotbin/shared';
import { collection, limit, orderBy, query, where, type Firestore } from 'firebase/firestore';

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
