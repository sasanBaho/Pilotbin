import {
  AUDIENCE_EVERYONE,
  CONFIRM_REQUEST_MAX_OPEN,
  confirmRequestDocSchema,
  type CompanyId,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getAggregateFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  sum,
  where,
  type Query,
} from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { mergeRequests, type RequestEntry } from '../member-lines';

/**
 * What a member reads of the confirm requests meant for them (D-111): every query names one
 * audience key with `array-contains`, `'everyone'` or their uid, so Security Rules can prove it
 * and a request not meant for them is never listed, summed or found (rather than refused). The
 * two keys never match the same request: a request goes to everyone or to chosen people, and
 * `'everyone'` is never a uid. Managers read with the same two keys: their banner, list and
 * Confirm are the requests they were asked, not every request (that is Activity → Requests).
 */
function keysOf(uid: string): [string, string] {
  return [AUDIENCE_EVERYONE, uid];
}

const requests = (companyId: CompanyId) =>
  collection(getDb(), 'companies', companyId, 'confirmRequests');

/** Open requests for one key (the index `audienceKeys CONTAINS, status, createdAt desc`). */
function openFor(companyId: CompanyId, key: string): Query {
  return query(
    requests(companyId),
    where('audienceKeys', 'array-contains', key),
    where('status', '==', 'open'),
    orderBy('createdAt', 'desc'),
    // Every open request at once: a company has at most 100 (D-110).
    limit(CONFIRM_REQUEST_MAX_OPEN),
  );
}

const parse = (id: string, data: unknown): RequestEntry | null => {
  const parsed = confirmRequestDocSchema.safeParse(data);
  return parsed.success ? { id, request: parsed.data } : null;
};

/** The member's open requests: both keys, merged by request ID, soonest due first. */
async function openRequests(companyId: CompanyId, uid: string): Promise<RequestEntry[]> {
  const snapshots = await Promise.all(keysOf(uid).map((key) => getDocs(openFor(companyId, key))));
  return mergeRequests(snapshots.flatMap((s) => s.docs.map((d) => parse(d.id, d.data()))));
}

/**
 * Items left to confirm: `sum(remaining)` over the open requests for each key, added. The keys
 * never share a request (above), and an item is in at most one open request (the server skips
 * an item already waiting, D-093), so nothing is counted twice.
 */
async function itemsToConfirm(companyId: CompanyId, uid: string): Promise<number> {
  const sums = await Promise.all(
    keysOf(uid).map((key) =>
      getAggregateFromServer(
        query(
          requests(companyId),
          where('audienceKeys', 'array-contains', key),
          where('status', '==', 'open'),
        ),
        { remaining: sum('remaining') },
      ),
    ),
  );
  return sums.reduce((total, s) => total + s.data().remaining, 0);
}

/**
 * An item's open request, if it is meant for this member: by the request's stored ID
 * (`confirmRequestId`) with each key. Not by document ID, which the rules judge as a read of
 * that document and refuse when it isn't meant for them. Missing, closed, unreadable or not
 * for them: null, and never an error (a stock change never waits on this).
 */
async function requestForItem(
  companyId: CompanyId,
  uid: string,
  confirmRequestId: string,
): Promise<RequestEntry | null> {
  const found = await Promise.all(
    keysOf(uid).map((key) =>
      getDocs(
        query(
          requests(companyId),
          where('confirmRequestId', '==', confirmRequestId),
          where('audienceKeys', 'array-contains', key),
        ),
      ).catch(() => null),
    ),
  );
  for (const snapshot of found) {
    for (const d of snapshot?.docs ?? []) {
      const entry = parse(d.id, d.data());
      if (entry !== null && entry.request.status === 'open') return entry;
    }
  }
  return null;
}

/** Whether a stock change answered a request: its movement records `confirm` (D-109). */
async function answered(companyId: CompanyId, movementId: string): Promise<boolean> {
  const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'stockMovements', movementId));
  const confirm: unknown = snapshot.get('confirm');
  return typeof confirm === 'object' && confirm !== null && 'requestId' in confirm;
}

export const memberRequestsApi = { openRequests, itemsToConfirm, requestForItem, answered };
