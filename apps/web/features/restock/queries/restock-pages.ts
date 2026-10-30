import {
  purchaseRequestDocSchema,
  type CompanyId,
  type PurchaseRequestDoc,
  type PurchaseRequestStatus,
} from '@pilotbin/shared';
import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

/** Items → Restock's tabs (D-125 §11, D-128). */
export type RestockTab = 'reported' | 'on-order' | 'closed';
export const RESTOCK_TABS: readonly RestockTab[] = ['reported', 'on-order', 'closed'];

export const RESTOCK_PAGE_SIZE = 25;

/**
 * What Items → Restock reads when it opens (D-128, DATABASE_SCHEMA §7): the three tab counts
 * (`count()`s: pending, ordered, overdue; about 1 read each per 1,000) and one page of its tab
 * (at most 25 documents). On top of the bell's own queries; nothing is shared with the bell.
 */
export const RESTOCK_PAGE_QUERIES = 4;

/**
 * Each tab's query, as data so a test can hold it against the index file: the statuses it shows
 * and the field it is ordered by. Reported: newest first, on `(status, createdAt ↓)`. On order:
 * soonest first, so overdue ones come first, on `(status, overdueFrom ↑)`. Closed: newest first,
 * on `(status, closedAt ↓)` (an `in` on status). All three indexes exist since slice 1.
 */
export const TAB_QUERIES: Record<
  RestockTab,
  { statuses: readonly PurchaseRequestStatus[]; field: string; direction: 'asc' | 'desc' }
> = {
  reported: { statuses: ['pending'], field: 'createdAt', direction: 'desc' },
  'on-order': { statuses: ['ordered'], field: 'overdueFrom', direction: 'asc' },
  closed: { statuses: ['received', 'rejected', 'cancelled'], field: 'closedAt', direction: 'desc' },
};

export function readTab(value: string | null): RestockTab {
  return RESTOCK_TABS.includes(value as RestockTab) ? (value as RestockTab) : 'reported';
}

export interface ListedRequest {
  id: string;
  request: PurchaseRequestDoc;
}

export interface RestockPage {
  entries: ListedRequest[];
  /** Where the next page starts; null when this page was the last. */
  cursor: QueryDocumentSnapshot | null;
}

/**
 * One page of a tab (25, D-125 §15), from `companies/{cid}/purchaseRequests`, which every active
 * member reads. The document ID breaks ties in the order's direction, so pages never repeat or
 * skip one. Malformed documents are skipped.
 */
export async function fetchRestockPage(
  db: Firestore,
  companyId: CompanyId,
  tab: RestockTab,
  after: QueryDocumentSnapshot | null,
): Promise<RestockPage> {
  const spec = TAB_QUERIES[tab];
  const [only] = spec.statuses;
  const snapshot = await getDocs(
    query(
      collection(db, 'companies', companyId, 'purchaseRequests'),
      spec.statuses.length === 1 && only !== undefined
        ? where('status', '==', only)
        : where('status', 'in', spec.statuses),
      orderBy(spec.field, spec.direction),
      orderBy(documentId(), spec.direction),
      ...(after === null ? [] : [startAfter(after)]),
      limit(RESTOCK_PAGE_SIZE),
    ),
  );
  const entries: ListedRequest[] = [];
  for (const d of snapshot.docs) {
    const parsed = purchaseRequestDocSchema.safeParse(d.data());
    if (parsed.success) entries.push({ id: d.id, request: parsed.data });
  }
  return {
    entries,
    cursor: snapshot.docs.length === RESTOCK_PAGE_SIZE ? (snapshot.docs.at(-1) ?? null) : null,
  };
}
