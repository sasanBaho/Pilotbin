import { INVITE_ID_PATTERN, uidSchema } from '@pilotbin/shared';
import type {
  DocumentReference,
  QuerySnapshot,
  Timestamp,
  Transaction,
} from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc } from '../../../core/repo';

/**
 * Member and invite documents (DATABASE_SCHEMA §3.2, §3.4, §3.5), reached only through a
 * CompanyContext. Uids and invite IDs are validated before they become path segments.
 */

export function companyRef(context: CompanyContext): DocumentReference {
  return companyDoc(context);
}

export function subscriptionRef(context: CompanyContext): DocumentReference {
  return companyCollection(context, 'billing').doc('subscription');
}

export function memberRef(context: CompanyContext, uid: string): DocumentReference {
  if (!uidSchema.safeParse(uid).success) throw new AppError('INVALID_INPUT');
  return companyCollection(context, 'members').doc(uid);
}

/** users/{uid}/memberships/{cid}: the member's own mirror of the membership. */
export function mirrorRef(context: CompanyContext, uid: string): DocumentReference {
  if (!uidSchema.safeParse(uid).success) throw new AppError('INVALID_INPUT');
  return db().doc(`users/${uid}/memberships/${context.companyId}`);
}

export function inviteRef(context: CompanyContext, inviteId: string): DocumentReference {
  if (!INVITE_ID_PATTERN.test(inviteId)) throw new AppError('INVALID_INPUT');
  return companyCollection(context, 'invites').doc(inviteId);
}

/** A new invite with a Firestore auto-ID (20 alphanumerics), unrelated to the token. */
export function newInviteRef(context: CompanyContext): DocumentReference {
  return companyCollection(context, 'invites').doc();
}

/** Members (any status) whose email snapshot is `email`; the caller checks the status. */
export function membersWithEmail(
  tx: Transaction,
  context: CompanyContext,
  email: string,
): Promise<QuerySnapshot> {
  return tx.get(companyCollection(context, 'members').where('email', '==', email));
}

/** Pending invites for `email` (normally at most one; a re-invite replaces it). */
export function pendingInvitesFor(
  tx: Transaction,
  context: CompanyContext,
  email: string,
): Promise<QuerySnapshot> {
  return tx.get(
    companyCollection(context, 'invites')
      .where('email', '==', email)
      .where('status', '==', 'pending'),
  );
}

/**
 * Up to two active managers, read inside the transaction (the last-manager rule, D-067). The
 * query reads the member documents themselves, never a counter, so it cannot drift; the
 * transaction locks what it read, so two concurrent demotions cannot both see two managers.
 */
export function activeManagers(tx: Transaction, context: CompanyContext): Promise<QuerySnapshot> {
  return tx.get(
    companyCollection(context, 'members')
      .where('status', '==', 'active')
      .where('role', '==', 'manager')
      .limit(2),
  );
}

/** Pending invites past their expiry (lazy expiry when a company is at its member limit). */
export function overduePendingInvites(
  tx: Transaction,
  context: CompanyContext,
  now: Timestamp,
  limit: number,
): Promise<QuerySnapshot> {
  return tx.get(
    companyCollection(context, 'invites')
      .where('status', '==', 'pending')
      .where('expiresAt', '<=', now)
      .limit(limit),
  );
}
