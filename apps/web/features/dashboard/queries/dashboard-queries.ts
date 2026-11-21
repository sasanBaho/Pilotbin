import {
  stockMovementDocSchema,
  type CompanyId,
  type ItemCountKind,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { getCountFromServer, getDocs } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { itemCountQuery, recentMovementsQuery } from './dashboard-query';

async function countItems(companyId: CompanyId, kind: ItemCountKind): Promise<number> {
  const snapshot = await getCountFromServer(itemCountQuery(getDb(), companyId, kind));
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
export const dashboardApi = { countItems, recentActivity };

/**
 * Queries one load of the dashboard issues (D-116, D-195; DATABASE_SCHEMA §7.1): the three item
 * counts (aggregations) and recent activity (10 at most), for every member. A manager adds the
 * cost cards; for This month (the default) that is two lists of month documents (this month's,
 * and the month of the days before, about one read per item used in each), then one item read per
 * top item for its name (at most 10, not counted here). Longer periods read `sum()`s instead (one
 * per whole month). The same again each time the page comes back into view. A test holds the
 * page to these numbers.
 *
 * The leaderboard (D-201) adds, for every member, the board (10 at most) and last month's leader
 * (two lists of one); an employee their own points (a list of one) and their own thank-you (the
 * page's only document read); a manager whether last month's leader was thanked (a list of one).
 */
export const DASHBOARD_QUERIES = { employee: 9, manager: 10 } as const;
