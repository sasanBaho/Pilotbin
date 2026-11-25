import {
  stockMovementDocSchema,
  type CompanyId,
  type ItemCountKind,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { getCountFromServer, getDocs } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { restockCountQuery } from '../../restock/queries/restock-counts';
import { itemCountQuery, recentMovementsQuery } from './dashboard-query';

async function countItems(companyId: CompanyId, kind: ItemCountKind): Promise<number> {
  const snapshot = await getCountFromServer(itemCountQuery(getDb(), companyId, kind));
  return snapshot.data().count;
}

/**
 * Incoming items (D-208): the items a manager has ordered and not yet received in full, the
 * Restock On order tab's own `count()` (`purchaseRequests` `status=='ordered'`; one open request
 * per item, so one per item). About one read per 1,000, and at least one.
 */
async function countIncoming(companyId: CompanyId): Promise<number> {
  const snapshot = await getCountFromServer(restockCountQuery(getDb(), companyId, 'ordered'));
  return snapshot.data().count;
}

export interface RecentMovement {
  id: string;
  movement: StockMovementDoc;
}

/**
 * The latest movements. Names come from what each movement stores (`performedByName`,
 * `itemName`), never from the member list, which employees can't read.
 */
async function recentActivity(companyId: CompanyId): Promise<RecentMovement[]> {
  const snapshot = await getDocs(recentMovementsQuery(getDb(), companyId));
  return snapshot.docs.flatMap((d) => {
    const parsed = stockMovementDocSchema.safeParse(d.data());
    return parsed.success ? [{ id: d.id, movement: parsed.data }] : [];
  });
}

/** The dashboard's reads (component tests replace this module, or Firestore under it). */
export const dashboardApi = { countItems, countIncoming, recentActivity };

/**
 * Queries one load of the dashboard issues (D-116, D-195; DATABASE_SCHEMA §7.1): the three item
 * counts and the incoming count (D-208; aggregations) and recent activity (10 at most), for every
 * member. A manager adds the cost cards; for This month (the default) that is two lists of month
 * documents (this month's, and the month of the days before, about one read per item used in
 * each), then one item read per top item for its name (at most 10, not counted here). Longer
 * periods read `sum()`s instead (one per whole month). The same again each time the page comes back into view. A test holds the
 * page to these numbers.
 */
export const DASHBOARD_QUERIES = { employee: 5, manager: 7 } as const;
