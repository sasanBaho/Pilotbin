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
 * counts (aggregations) and recent activity (10 at most), for every member. A manager adds the cost
 * cards: 12 monthly `sum()`s, two `count()`s for the selected month, and one list of the top items'
 * month documents (at most 10, plus one to know if there are more); each top item then costs one
 * document read for its name, not counted here. The same again each time the page comes back into
 * view. A test holds the page to these numbers.
 */
export const DASHBOARD_QUERIES = { employee: 4, manager: 19 } as const;
