import { confirmRequestDocSchema, type CompanyId, type ItemCountKind } from '@pilotbin/shared';
import { getCountFromServer, getDocs } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { memberRequestsApi } from '../../confirm/api/member-requests';
import { itemCountQuery, openRequestsQuery } from './dashboard-query';

export interface OpenRequests {
  count: number;
  /** The soonest due date (ms) of those that parse; null when there are none. */
  soonestDueMs: number | null;
}

async function countItems(companyId: CompanyId, kind: ItemCountKind): Promise<number> {
  const snapshot = await getCountFromServer(itemCountQuery(getDb(), companyId, kind));
  return snapshot.data().count;
}

async function openRequests(companyId: CompanyId): Promise<OpenRequests> {
  const snapshot = await getDocs(openRequestsQuery(getDb(), companyId));
  let soonestDueMs: number | null = null;
  for (const d of snapshot.docs) {
    const parsed = confirmRequestDocSchema.safeParse(d.data());
    if (!parsed.success) continue;
    const due = parsed.data.dueAt.toMillis();
    if (soonestDueMs === null || due < soonestDueMs) soonestDueMs = due;
  }
  return { count: snapshot.size, soonestDueMs };
}

/** The dashboard's reads (component tests replace this module, or Firestore under it). */
export const dashboardApi = {
  countItems,
  openRequests,
  /** The banner's own reads (D-111): two `sum(remaining)`, one per audience key. */
  itemsToConfirm: memberRequestsApi.itemsToConfirm,
};

/**
 * Queries one load of the dashboard issues (D-116; DATABASE_SCHEMA §7): the three item counts
 * and the two to-confirm sums, all aggregations; a manager adds the one open-requests list. The
 * same again each time the page comes back into view. A test holds the page to these numbers.
 */
export const DASHBOARD_QUERIES = { employee: 5, manager: 6 } as const;
