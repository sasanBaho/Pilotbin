import type { CompanyId } from '@pilotbin/shared';
import { collection, query, Timestamp, where, type Firestore } from 'firebase/firestore';

/**
 * Open requests, to count (managers, D-118): `status == 'open'` on
 * `companies/{cid}/confirmRequests`, which a manager may read in full (an employee's query must
 * name an audience key, so this one is refused); the automatic single-field index. Counted, it
 * costs about one read (at most 100 open, D-110), and at least one.
 */
export function openRequestCountQuery(db: Firestore, companyId: CompanyId) {
  return query(
    collection(db, 'companies', companyId, 'confirmRequests'),
    where('status', '==', 'open'),
  );
}

/**
 * Requests updated since a time (managers, D-121): `updatedAt > since` on
 * `companies/{cid}/confirmRequests`. Every answer updates its request, so this counts the
 * requests with news since the manager last looked (a cancellation updates it too). The
 * automatic single-field index; about one read, and at least one.
 */
export function requestAnswersCountQuery(db: Firestore, companyId: CompanyId, sinceMs: number) {
  return query(
    collection(db, 'companies', companyId, 'confirmRequests'),
    where('updatedAt', '>', Timestamp.fromMillis(sinceMs)),
  );
}
