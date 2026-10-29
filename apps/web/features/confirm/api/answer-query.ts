import { collection, documentId, query, where, type Firestore } from 'firebase/firestore';

/** Firestore's limit on an `in` filter: a page of 25 items always fits in one query. */
export const ANSWER_IDS_PER_QUERY = 30;

/**
 * Answers' movements by their IDs (D-121): `__name__ in […]` on `companies/{cid}/stockMovements`,
 * which every active member may read. At most 30 IDs.
 */
export function answerMovementsQuery(db: Firestore, companyId: string, ids: readonly string[]) {
  return query(
    collection(db, 'companies', companyId, 'stockMovements'),
    where(documentId(), 'in', [...ids]),
  );
}
