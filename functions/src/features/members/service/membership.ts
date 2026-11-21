import { memberDocSchema, type MemberDoc } from '@pilotbin/shared';
import type { DocumentSnapshot, Timestamp, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { leaderboardRef, thanksRef } from '../../leaderboard/repo/leaderboard-repo';
import { activeManagers, memberRef, mirrorRef } from '../repo/members-repo';

/** A member document read in the transaction, with its mirror (which may be missing). */
export interface TargetMember {
  data: MemberDoc;
  mirror: DocumentSnapshot;
}

/**
 * Reads a member and its mirror. A missing document is MEMBER_NOT_FOUND; a malformed one fails
 * closed (INTERNAL). Managers can read the member list, so neither leaks anything.
 */
export async function readTargetMember(
  tx: Transaction,
  context: CompanyContext,
  uid: string,
): Promise<TargetMember> {
  const [member, mirror] = await tx.getAll(memberRef(context, uid), mirrorRef(context, uid));
  if (member?.exists !== true || mirror === undefined) {
    throw new AppError('MEMBER_NOT_FOUND');
  }
  const parsed = memberDocSchema.safeParse(member.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'member_unreadable');
  return { data: parsed.data, mirror };
}

/**
 * The last-manager rule (PRODUCT_SPEC §2, D-067): an active manager may stop being one (demoted,
 * removed, or leaving) only while another active manager exists. Reads the managers inside the
 * caller's transaction; call it only when `target` is an active manager.
 */
export async function assertNotLastManager(
  tx: Transaction,
  context: CompanyContext,
): Promise<void> {
  const managers = await activeManagers(tx, context);
  if (managers.size < 2) throw new AppError('LAST_MANAGER');
}

/**
 * Marks a member removed, in the member document and its mirror (if the mirror exists), and takes
 * them off the monthly leaderboard with their thank-you (D-201).
 */
export function writeRemoval(
  tx: Transaction,
  context: CompanyContext,
  target: TargetMember,
  removedBy: string,
  now: Timestamp,
): void {
  tx.update(memberRef(context, target.data.uid), {
    status: 'removed',
    removedAt: now,
    removedBy,
  });
  if (target.mirror.exists) tx.update(target.mirror.ref, { status: 'removed' });
  tx.delete(leaderboardRef(context, target.data.uid));
  tx.delete(thanksRef(context, target.data.uid));
}
