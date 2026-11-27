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

/**
 * Whether any item of the company, archived ones included, holds a value for the field (D-210).
 * Read in the caller's transaction; items keep values under `custom.<fieldId>`.
 */
export async function fieldInUse(
  tx: Transaction,
  context: CompanyContext,
  fieldId: string,
): Promise<boolean> {
  const query = companyCollection(context, 'items')
    // Field IDs are 20 letters and digits (autoIdSchema), so the dotted path is exact.
    .where(`custom.${fieldId}`, '!=', null)
    .limit(1);
  return !(await tx.get(query)).empty;
}
