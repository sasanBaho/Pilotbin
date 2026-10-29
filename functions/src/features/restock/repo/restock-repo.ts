import type { CollectionReference, DocumentReference, Query } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** companies/{cid}/purchaseRequests/{id} of the verified company (D-125). */
export function purchaseRequestRef(context: CompanyContext, id: string): DocumentReference {
  return companyCollection(context, 'purchaseRequests').doc(id);
}

/** …/purchaseRequests/{id}/history: append-only, one entry per write (FR-PUR-07). */
export function historyOf(context: CompanyContext, id: string): CollectionReference {
  return purchaseRequestRef(context, id).collection('history');
}

export function historyEntryRef(
  context: CompanyContext,
  id: string,
  entryId: string,
): DocumentReference {
  return historyOf(context, id).doc(entryId);
}

/**
 * The entry a call wrote, found by its `opId` (a retried call carries the same requestId): one
 * equality filter on the automatic single-field index, at most one result.
 */
export function entryByOp(context: CompanyContext, id: string, opId: string): Query {
  return historyOf(context, id).where('opId', '==', opId).limit(1);
}

/** companies/{cid}/purchaseOrders/{id}: an order group, written once (D-125). */
export function purchaseOrderRef(context: CompanyContext, id: string): DocumentReference {
  return companyCollection(context, 'purchaseOrders').doc(id);
}
