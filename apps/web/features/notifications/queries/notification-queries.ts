import type { CompanyId } from '@pilotbin/shared';
import { getCountFromServer } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { memberRequestsApi } from '../../confirm/api/member-requests';
import { countRestock } from '../../restock/queries/restock-counts';
import { openRequestCountQuery, requestAnswersCountQuery } from './notification-query';

/** A manager's open requests, counted (D-118): `count()`, never the list. */
async function openRequestCount(companyId: CompanyId): Promise<number> {
  const snapshot = await getCountFromServer(openRequestCountQuery(getDb(), companyId));
  return snapshot.data().count;
}

/** A manager's requests updated since they last looked (D-121): `count()`, never the list. */
async function requestAnswersCount(companyId: CompanyId, sinceMs: number): Promise<number> {
  const snapshot = await getCountFromServer(requestAnswersCountQuery(getDb(), companyId, sinceMs));
  return snapshot.data().count;
}

/** The bell's reads (component tests replace this module, or Firestore under it). */
export const notificationsApi = {
  /** The banner's two `sum(remaining)`, one per audience key (D-111). */
  itemsToConfirm: memberRequestsApi.itemsToConfirm,
  openRequestCount,
  requestAnswersCount,
  /** Managers' restock lines (D-126): pending reports, overdue orders. */
  restockCount: countRestock,
};

/**
 * Aggregations the shell issues on a page load for the bell (D-118, D-121; DATABASE_SCHEMA §7.1):
 * the two to-confirm sums (shared with the banner and the dashboard, which no longer read their
 * own), a manager's open-requests count (except on Home, where the dashboard's own list gives
 * it), and a manager's count of requests with new answers (none until a first look has been
 * recorded on this device), and a manager's pending low-stock reports and overdue orders (D-126;
 * not on Home, whose Restock section counts them). The same again whenever the page comes back
 * into view.
 */
export const BELL_QUERIES = { employee: 2, manager: 6 } as const;
