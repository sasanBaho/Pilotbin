import {
  confirmRequestDocSchema,
  confirmRequestItemDocSchema,
  stockMovementDocSchema,
  type ConfirmRequestDoc,
  type ConfirmRequestItemDoc,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { ANSWER_IDS_PER_QUERY, answerMovementsQuery } from './answer-query';

/** Requests and their items, 25 at a time (D-093, D-109). */
export const REQUESTS_PAGE_SIZE = 25;

export interface RequestEntry {
  id: string;
  request: ConfirmRequestDoc;
}

export interface RequestItemEntry {
  id: string;
  item: ConfirmRequestItemDoc;
}

export interface Page<T> {
  entries: T[];
  /** Documents that didn't parse: counted, never shown. */
  malformed: number;
  /** Where the next page starts; null when this one wasn't full. */
  cursor: QueryDocumentSnapshot | null;
}

function pageOf<T>(
  docs: QueryDocumentSnapshot[],
  parse: (d: QueryDocumentSnapshot) => T | null,
): Page<T> {
  const entries: T[] = [];
  let malformed = 0;
  for (const d of docs) {
    const parsed = parse(d);
    if (parsed === null) malformed += 1;
    else entries.push(parsed);
  }
  return {
    entries,
    malformed,
    cursor: docs.length === REQUESTS_PAGE_SIZE ? (docs.at(-1) ?? null) : null,
  };
}

/** Every request, newest first (open, done and cancelled; createdAt's automatic index). */
export async function fetchRequestsPage(
  db: Firestore,
  companyId: string,
  after: QueryDocumentSnapshot | null,
): Promise<Page<RequestEntry>> {
  const base = collection(db, 'companies', companyId, 'confirmRequests');
  const snapshot = await getDocs(
    after === null
      ? query(base, orderBy('createdAt', 'desc'), limit(REQUESTS_PAGE_SIZE))
      : query(base, orderBy('createdAt', 'desc'), startAfter(after), limit(REQUESTS_PAGE_SIZE)),
  );
  return pageOf(snapshot.docs, (d) => {
    const parsed = confirmRequestDocSchema.safeParse(d.data());
    return parsed.success ? { id: d.id, request: parsed.data } : null;
  });
}

/** One request; null when it doesn't exist or doesn't parse. */
export async function fetchRequest(
  db: Firestore,
  companyId: string,
  id: string,
): Promise<ConfirmRequestDoc | null> {
  const snapshot = await getDoc(doc(db, 'companies', companyId, 'confirmRequests', id));
  const parsed = confirmRequestDocSchema.safeParse(snapshot.data());
  return snapshot.exists() && parsed.success ? parsed.data : null;
}

/** A request's items by name (requestItems, D-109; itemName's automatic index). */
export async function fetchRequestItemsPage(
  db: Firestore,
  companyId: string,
  id: string,
  after: QueryDocumentSnapshot | null,
): Promise<Page<RequestItemEntry>> {
  const base = collection(db, 'companies', companyId, 'confirmRequests', id, 'requestItems');
  const snapshot = await getDocs(
    after === null
      ? query(base, orderBy('itemName'), limit(REQUESTS_PAGE_SIZE))
      : query(base, orderBy('itemName'), startAfter(after), limit(REQUESTS_PAGE_SIZE)),
  );
  return pageOf(snapshot.docs, (d) => {
    const parsed = confirmRequestItemDocSchema.safeParse(d.data());
    return parsed.success ? { id: d.id, item: parsed.data } : null;
  });
}

/** What an answer did, from its stock movement (D-121): never copied anywhere. */
export interface AnswerMovement {
  previousQuantity: number;
  newQuantity: number;
  delta: number;
  unit: string;
  note?: string;
}

/**
 * The movements that answered some of a request's items (D-121), by their IDs: one query on
 * `companies/{cid}/stockMovements` (`__name__ in […]`, every member reads movements) per 30
 * IDs, so one per page of items. A movement that doesn't parse is left out.
 */
export async function fetchAnswerMovements(
  db: Firestore,
  companyId: string,
  movementIds: readonly string[],
): Promise<Map<string, AnswerMovement>> {
  const found = new Map<string, AnswerMovement>();
  const ids = [...new Set(movementIds)];
  for (let i = 0; i < ids.length; i += ANSWER_IDS_PER_QUERY) {
    const snapshot = await getDocs(
      answerMovementsQuery(db, companyId, ids.slice(i, i + ANSWER_IDS_PER_QUERY)),
    );
    for (const d of snapshot.docs) {
      const parsed = stockMovementDocSchema.safeParse(d.data());
      if (!parsed.success) continue;
      const m = parsed.data;
      found.set(d.id, {
        previousQuantity: m.previousQuantity,
        newQuantity: m.newQuantity,
        delta: m.delta,
        unit: m.unit,
        ...(m.note === undefined ? {} : { note: m.note }),
      });
    }
  }
  return found;
}

/** The page's reads, bound to the app's Firestore (component tests replace this module). */
export const requestsApi = {
  page: (companyId: string, after: QueryDocumentSnapshot | null) =>
    fetchRequestsPage(getDb(), companyId, after),
  request: (companyId: string, id: string) => fetchRequest(getDb(), companyId, id),
  items: (companyId: string, id: string, after: QueryDocumentSnapshot | null) =>
    fetchRequestItemsPage(getDb(), companyId, id, after),
  answers: (companyId: string, movementIds: readonly string[]) =>
    fetchAnswerMovements(getDb(), companyId, movementIds),
};
