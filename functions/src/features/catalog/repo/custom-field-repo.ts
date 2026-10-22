import type { DocumentReference, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** A custom field of the verified company (the ID is checked by the schema). */
export function customFieldRef(context: CompanyContext, id: string): DocumentReference {
  return companyCollection(context, 'customFields').doc(id);
}

/** The company's fields, at most `max` (the collection is capped at 100, D-074). */
export async function readCustomFields(
  tx: Transaction,
  context: CompanyContext,
  max: number,
): Promise<Array<{ id: string; data: unknown }>> {
  const snapshot = await tx.get(companyCollection(context, 'customFields').limit(max));
  return snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() }));
}
