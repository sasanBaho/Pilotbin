import type { CollectionReference, DocumentReference } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** An item's unit cost (D-136): the item's own ID; missing means no cost. */
export function itemCostRef(context: CompanyContext, itemId: string): DocumentReference {
  return companyCollection(context, 'itemCosts').doc(itemId);
}

/** The cost's append-only history, one entry per change ("0001", "0002"…). */
export function itemCostHistoryRef(context: CompanyContext, itemId: string): CollectionReference {
  return itemCostRef(context, itemId).collection('costHistory');
}
