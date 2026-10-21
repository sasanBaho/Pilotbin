import {
  hasCapability,
  isCompanyId,
  isMemberRole,
  uidSchema,
  type Capability,
  type CompanyId,
  type MemberRole,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from './admin';
import type { AuthContext } from './callable';
import { AppError } from './errors';

declare const verified: unique symbol;

/**
 * Proof that the caller is an active member of `companyId` with `capability` (SECURITY §3.1
 * step 4–5). Only `withCompanyContext` creates one; tenant repositories and the audit writer
 * accept nothing else, so no code path reaches companies/{id} with an unchecked ID (§3.2).
 */
export interface CompanyContext {
  readonly companyId: CompanyId;
  readonly uid: string;
  readonly role: MemberRole;
  readonly capability: Capability;
  readonly displayName: string | null;
  readonly [verified]: true;
}

export type DenyReason = 'not_member' | 'not_active' | 'uid_mismatch' | 'role';

export type AccessDecision =
  { ok: true; role: MemberRole; displayName: string | null } | { ok: false; reason: DenyReason };

/**
 * The access decision, from the member document's data alone (`undefined` when it does not
 * exist). Role and status come only from Firestore — never from the token or the payload — and
 * anything unexpected denies. Whether the company exists is never consulted, so "no such
 * company" and "not a member" are the same case.
 */
export function decideAccess(member: unknown, uid: string, capability: Capability): AccessDecision {
  if (typeof member !== 'object' || member === null) return { ok: false, reason: 'not_member' };
  const data = member as Record<string, unknown>;
  if (data['status'] !== 'active') return { ok: false, reason: 'not_active' };
  if (data['uid'] !== uid) return { ok: false, reason: 'uid_mismatch' };
  const role = data['role'];
  if (!isMemberRole(role) || !hasCapability(role, capability)) {
    return { ok: false, reason: 'role' };
  }
  const displayName = typeof data['displayName'] === 'string' ? data['displayName'] : null;
  return { ok: true, role, displayName };
}

/** How a member document is read: a plain read in the pipeline, `tx.get` inside a transaction. */
type ReadDoc = (ref: DocumentReference) => Promise<DocumentSnapshot>;

const plainRead: ReadDoc = (ref) => ref.get();

/**
 * The one place a company path is built from a not-yet-verified ID. Callers have validated
 * both segments (company ID format, uid format), so neither can change the path's shape.
 */
function memberRef(companyId: CompanyId, uid: string): DocumentReference {
  return db().doc(`companies/${companyId}/members/${uid}`);
}

async function decide(
  read: ReadDoc,
  companyId: CompanyId,
  uid: string,
  capability: Capability,
): Promise<AccessDecision> {
  const snapshot = await read(memberRef(companyId, uid));
  return decideAccess(snapshot.exists ? snapshot.data() : undefined, uid, capability);
}

/**
 * Establishes the company context for a tenant operation. `companyId` is untrusted input: a
 * malformed value is rejected before any read; a well-formed one is checked only against
 * companies/{companyId}/members/{uid}. Every denial is the same PERMISSION_DENIED (the reason
 * goes to server logs only), so callers cannot tell whether a company exists.
 */
export async function withCompanyContext(
  auth: AuthContext,
  companyId: unknown,
  capability: Capability,
  read: ReadDoc = plainRead,
): Promise<CompanyContext> {
  if (!isCompanyId(companyId)) throw new AppError('INVALID_INPUT');
  // Firebase uids are opaque strings; one with a '/' would address a different document.
  if (!uidSchema.safeParse(auth.uid).success) throw new AppError('PERMISSION_DENIED', 'bad_uid');
  const decision = await decide(read, companyId, auth.uid, capability);
  if (!decision.ok) throw new AppError('PERMISSION_DENIED', decision.reason);
  return {
    companyId,
    uid: auth.uid,
    role: decision.role,
    capability,
    displayName: decision.displayName,
  } as CompanyContext;
}

/**
 * The founder's context for a company that `createCompany` is creating in the same transaction
 * (there is no member document to check yet). The caller derived `companyId` from its own uid
 * (D-034) and writes the founding manager membership in that transaction. ESLint allows this
 * import only in features/company.
 */
export function contextForNewCompany(
  uid: string,
  companyId: CompanyId,
  displayName: string,
): CompanyContext {
  return {
    companyId,
    uid,
    role: 'manager',
    capability: 'manage_settings',
    displayName,
  } as CompanyContext;
}

/**
 * The context acceptInvite works in (D-067): the caller is not a member yet, so nothing has been
 * verified about the company. acceptInvite uses it first only to address the documents it must
 * read to validate the invite (the same reads for every outcome), and writes through it only
 * after the token hash and the verified email matched in the same transaction. `companyId` was
 * validated by the input schema; it is checked again here so no other shape becomes a path.
 * ESLint allows this import only in features/members/service/accept-invite.ts.
 */
export function contextForInvitee(
  uid: string,
  companyId: string,
  role: MemberRole,
  displayName: string | null,
): CompanyContext {
  if (!isCompanyId(companyId)) throw new AppError('INVALID_INPUT');
  if (!uidSchema.safeParse(uid).success) throw new AppError('INVITE_INVALID', 'bad_uid');
  return {
    companyId,
    uid,
    role,
    capability: 'view_inventory',
    displayName,
  } as CompanyContext;
}

/**
 * Re-checks membership inside a write transaction, so a member removed or demoted after the
 * pipeline check cannot complete the write (the transaction retries if the doc changes).
 */
export async function reverifyInTransaction(
  tx: Transaction,
  context: CompanyContext,
): Promise<void> {
  const decision = await decide(
    (ref) => tx.get(ref),
    context.companyId,
    context.uid,
    context.capability,
  );
  if (!decision.ok) throw new AppError('PERMISSION_DENIED', decision.reason);
  if (decision.role !== context.role) throw new AppError('PERMISSION_DENIED', 'role_changed');
}
