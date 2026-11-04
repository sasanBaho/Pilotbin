import {
  isCompanyId,
  isSwitchableCapability,
  isMemberRole,
  mayHoldCapability,
  uidSchema,
  type Capability,
  type CompanyId,
  type EmployeeSwitches,
  type MemberRole,
  type OperationClass,
  type Clock,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from './admin';
import type { AuthContext } from './callable';
import { checkCompanyAccess } from './entitlement';
import { AppError } from './errors';

declare const verified: unique symbol;

/**
 * Proof that the caller is an active member of `companyId` with `capability` (SECURITY §3.1
 * step 4–5). For a switchable capability (D-135) the membership check alone is provisional: the
 * entitlement step applies the company's switch as soon as it reads the company document, and
 * every callable runs it. Only `withCompanyContext` creates one; tenant repositories and the audit writer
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
  // A switchable capability passes here provisionally; its switch is decided with the company
  // document (checkCompanyAccess, D-135).
  if (!isMemberRole(role) || !mayHoldCapability(role, capability)) {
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
 * The committer's context for an import's chunk task (D-153), which has no caller: only Cloud
 * Tasks invokes it (private). The task carries the company and job IDs, checked for shape here;
 * who commits comes from the job document (`committedBy`, `committedByName`), never from the task.
 * Nothing about the committer is verified here: every transaction that writes through the context
 * runs `reverifyAccessInTransaction` first, so a committer removed or demoted, or a company turned
 * read-only, writes nothing (the commit pauses). Null when there is no such job or no committer.
 * ESLint allows this import only in features/imports/service/commit.ts.
 */
export async function contextForImportCommitter(
  companyId: string,
  jobId: string,
): Promise<CompanyContext | null> {
  if (!isCompanyId(companyId) || !/^[A-Za-z0-9]{20}$/.test(jobId)) {
    throw new AppError('INTERNAL', 'bad_task_ids');
  }
  const snapshot = await db().doc(`companies/${companyId}/importJobs/${jobId}`).get();
  const uid: unknown = snapshot.get('committedBy');
  if (!snapshot.exists || typeof uid !== 'string' || !uidSchema.safeParse(uid).success) {
    return null;
  }
  const name: unknown = snapshot.get('committedByName');
  return {
    companyId,
    uid,
    role: 'manager',
    capability: 'import_data',
    displayName: typeof name === 'string' ? name : null,
  } as CompanyContext;
}

/**
 * Re-checks membership inside a write transaction, so a member removed or demoted after the
 * pipeline check cannot complete the write (the transaction retries if the doc changes). Role
 * only: a switchable capability (D-135) is refused with INTERNAL, because its switch would go
 * unchecked; services use `reverifyAccessInTransaction`.
 */
export async function reverifyInTransaction(
  tx: Transaction,
  context: CompanyContext,
): Promise<void> {
  if (isSwitchableCapability(context.capability)) {
    throw new AppError('INTERNAL', 'switchable_needs_access_check');
  }
  await reverifyRole(tx, context);
}

async function reverifyRole(tx: Transaction, context: CompanyContext): Promise<void> {
  const decision = await decide(
    (ref) => tx.get(ref),
    context.companyId,
    context.uid,
    context.capability,
  );
  if (!decision.ok) throw new AppError('PERMISSION_DENIED', decision.reason);
  if (decision.role !== context.role) throw new AppError('PERMISSION_DENIED', 'role_changed');
}

/**
 * The transaction's whole access re-check (D-135), the one write services use: membership and
 * role (the member document), then for every class but `account` the company's switch and access
 * mode (the company document and billing/subscription), all read through `tx` so a change to any
 * of them makes the transaction retry. Returns the company's employee switches for checks inside
 * the operation (stock levels, the fields an employee may edit); `null` for `account` operations,
 * which never hold a switchable capability.
 */
export async function reverifyAccessInTransaction(
  tx: Transaction,
  context: CompanyContext,
  operationClass: 'account',
): Promise<null>;
export async function reverifyAccessInTransaction(
  tx: Transaction,
  context: CompanyContext,
  operationClass: Exclude<OperationClass, 'account'>,
  clock?: Clock,
): Promise<EmployeeSwitches>;
export async function reverifyAccessInTransaction(
  tx: Transaction,
  context: CompanyContext,
  operationClass: OperationClass,
  clock?: Clock,
): Promise<EmployeeSwitches | null> {
  await reverifyRole(tx, context);
  return checkCompanyAccess(context, operationClass, {
    read: (ref) => tx.get(ref),
    ...(clock === undefined ? {} : { clock }),
  });
}
