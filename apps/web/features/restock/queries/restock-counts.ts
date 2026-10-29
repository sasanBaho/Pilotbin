import type { CompanyId } from '@pilotbin/shared';
import {
  collection,
  getCountFromServer,
  query,
  Timestamp,
  where,
  type Firestore,
} from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';

/** What the dashboard's Restock cards and the managers' bell count (D-126). */
export type RestockCountKind = 'pending' | 'ordered' | 'overdue';
export const RESTOCK_COUNT_KINDS: readonly RestockCountKind[] = ['pending', 'ordered', 'overdue'];

/**
 * One restock count (D-126, DATABASE_SCHEMA §7): `count()` on `purchaseRequests`, which every
 * active member reads. Pending and ordered use the automatic `status` index; overdue
 * (`status == ordered && overdueFrom <= now`) the `(status, overdueFrom)` composite. About one read
 * per 1,000 matches, and at least one. "Now" is the device's clock: overdue is derived at read time.
 */
export function restockCountQuery(
  db: Firestore,
  companyId: CompanyId,
  kind: RestockCountKind,
  nowMs: number = Date.now(),
) {
  const requests = collection(db, 'companies', companyId, 'purchaseRequests');
  if (kind === 'pending') return query(requests, where('status', '==', 'pending'));
  if (kind === 'ordered') return query(requests, where('status', '==', 'ordered'));
  return query(
    requests,
    where('status', '==', 'ordered'),
    where('overdueFrom', '<=', Timestamp.fromMillis(nowMs)),
  );
}

export async function countRestock(companyId: CompanyId, kind: RestockCountKind): Promise<number> {
  const snapshot = await getCountFromServer(restockCountQuery(getDb(), companyId, kind));
  return snapshot.data().count;
}
