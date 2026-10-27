import type {
  AggregateField,
  AggregateQuery,
  CollectionReference,
  DocumentReference,
  Query,
} from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** companies/{cid}/confirmRequests/{rid} of the verified company (D-093, D-109). */
export function confirmRequestRef(context: CompanyContext, id: string): DocumentReference {
  return companyCollection(context, 'confirmRequests').doc(id);
}

/** …/confirmRequests/{rid}/requestItems: one document per item asked about (not `items`, D-109). */
export function requestItemsOf(context: CompanyContext, id: string): CollectionReference {
  return confirmRequestRef(context, id).collection('requestItems');
}

export function requestItemRef(
  context: CompanyContext,
  id: string,
  itemId: string,
): DocumentReference {
  return requestItemsOf(context, id).doc(itemId);
}

/**
 * How many requests of the company are open, for the 100-open cap (D-110): one `count()`, read
 * inside the send transaction (1 read per 1,000 index entries, not one per request).
 */
export function openRequestCount(
  context: CompanyContext,
): AggregateQuery<{ count: AggregateField<number> }> {
  return companyCollection(context, 'confirmRequests').where('status', '==', 'open').count();
}

/**
 * The active items of a category or location, at most `limit` (one more than the 200 cap, so a
 * 201st is seen). Equality filters only: served by the automatic single-field indexes.
 */
export function activeItemsIn(
  context: CompanyContext,
  field: 'categoryId' | 'locationId',
  id: string,
  limit: number,
): Query {
  return companyCollection(context, 'items')
    .where('status', '==', 'active')
    .where(field, '==', id)
    .limit(limit);
}
