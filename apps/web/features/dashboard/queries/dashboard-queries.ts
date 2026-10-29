import {
  confirmRequestDocSchema,
  itemDocSchema,
  stockMovementDocSchema,
  type CompanyId,
  type ItemCountKind,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { doc, getCountFromServer, getDoc, getDocs } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { memberRequestsApi } from '../../confirm/api/member-requests';
import { countRestock } from '../../restock/queries/restock-counts';
import type { ListedItem } from '../../items/queries/item-pages';
import {
  itemCountQuery,
  lowStockListQuery,
  openRequestsQuery,
  recentMovementsQuery,
} from './dashboard-query';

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

/** The low-stock list; a document that doesn't parse is left out. */
async function lowStockList(companyId: CompanyId): Promise<ListedItem[]> {
  const snapshot = await getDocs(lowStockListQuery(getDb(), companyId));
  return snapshot.docs.flatMap((d) => {
    const parsed = itemDocSchema.safeParse(d.data());
    return parsed.success ? [{ id: d.id, item: parsed.data }] : [];
  });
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

/** One item's quantity now (one read): only after the Update dialog met a conflict. */
async function itemQuantity(companyId: CompanyId, itemId: string): Promise<number> {
  const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', itemId));
  return itemDocSchema.parse(snapshot.data()).quantity;
}

/** The dashboard's reads (component tests replace this module, or Firestore under it). */
export const dashboardApi = {
  countItems,
  /** Restock's three counts (D-126). */
  countRestock,
  openRequests,
  lowStockList,
  recentActivity,
  itemQuantity,
  /** The banner's own reads (D-111): two `sum(remaining)`, one per audience key. */
  itemsToConfirm: memberRequestsApi.itemsToConfirm,
};

/**
 * Queries one load of the dashboard issues (D-116, D-117; DATABASE_SCHEMA §7.1): the three item
 * counts and the two to-confirm sums (aggregations), the low-stock list and recent activity (10
 * each at most); a manager adds the one open-requests list; Restock's three counts (D-126:
 * pending, ordered, overdue), for every member. The same again each time the page comes back into
 * view. A test holds the page to these numbers.
 */
export const DASHBOARD_QUERIES = { employee: 10, manager: 11 } as const;
