import { REFERENCE_COLLECTIONS, type ReferenceKind } from '@pilotbin/shared';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { companyCollection } from '../../../core/repo';

/** A category, supplier or location of the verified company (the ID is checked by the schema). */
export function referenceEntryRef(
  context: CompanyContext,
  kind: ReferenceKind,
  id: string,
): DocumentReference {
  return companyCollection(context, REFERENCE_COLLECTIONS[kind]).doc(id);
}

/** How many entries of one kind the company has, archived included: one read per 1,000. */
export async function countReferenceEntries(
  tx: Transaction,
  context: CompanyContext,
  kind: ReferenceKind,
): Promise<number> {
  const snapshot = await tx.get(companyCollection(context, REFERENCE_COLLECTIONS[kind]).count());
  return snapshot.data().count;
}
