import { uidSchema } from '@pilotbin/shared';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { companyCollection, companyDoc } from '../../../core/repo';

export function readCompany(tx: Transaction, context: CompanyContext) {
  return tx.get(companyDoc(context));
}

/**
 * The membership mirrors (users/{uid}/memberships/{cid}) of the company's active members that
 * exist, read in the transaction. A rename refreshes their `companyName` (DATABASE_SCHEMA §3.2).
 * Member uids come from the member documents (server-written), and are validated before use.
 */
export async function activeMemberMirrors(
  tx: Transaction,
  context: CompanyContext,
): Promise<DocumentReference[]> {
  const members = await tx.get(
    companyCollection(context, 'members').where('status', '==', 'active'),
  );
  const refs = members.docs
    .map((member) => member.id)
    .filter((uid) => uidSchema.safeParse(uid).success)
    .map((uid) => db().doc(`users/${uid}/memberships/${context.companyId}`));
  if (refs.length === 0) return [];
  const mirrors = await tx.getAll(...refs);
  return mirrors.filter((mirror) => mirror.exists).map((mirror) => mirror.ref);
}

export function updateCompanyDoc(
  tx: Transaction,
  context: CompanyContext,
  fields: Record<string, unknown>,
): void {
  tx.update(companyDoc(context), fields);
}
