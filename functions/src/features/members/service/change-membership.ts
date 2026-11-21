import {
  systemClock,
  type Clock,
  type LeaveCompanyResult,
  type MemberChangeResult,
  type removeMemberInputSchema,
  type updateMemberRoleInputSchema,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { assertRecentSignIn } from '../../../core/recent-sign-in';
import { readUsageInTransaction, writeUsage } from '../../../core/usage';
import { memberRef } from '../repo/members-repo';
import { leaderboardRef } from '../../leaderboard/repo/leaderboard-repo';
import { assertNotLastManager, readTargetMember, writeRemoval } from './membership';

export interface MembershipDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: MembershipDeps = { clock: systemClock, writeAudit };

/**
 * Changes a member's role (D-067). Manager only, class `write`; needs a recent sign-in (D-064)
 * for promotions and demotions alike. Demoting an active manager is refused while they are the
 * last one (LAST_MANAGER). Setting the role a member already has is `changed: false`.
 */
export async function updateMemberRole(
  context: CompanyContext,
  auth: AuthContext,
  input: z.output<typeof updateMemberRoleInputSchema>,
  requestId: string,
  deps: MembershipDeps = defaultDeps,
): Promise<MemberChangeResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const nowMs = deps.clock.now().getTime();
    const config = await readPlatformConfigInTransaction(tx);
    assertRecentSignIn(auth.authTime, nowMs, config.recentSignInMinutes);

    const target = await readTargetMember(tx, context, input.uid);
    if (target.data.status !== 'active') throw new AppError('MEMBER_NOT_FOUND');
    if (target.data.role === input.role) return { changed: false };
    if (target.data.role === 'manager') await assertNotLastManager(tx, context);

    tx.update(memberRef(context, input.uid), { role: input.role });
    if (target.mirror.exists) tx.update(target.mirror.ref, { role: input.role });
    // Managers aren't ranked (D-201): a promotion takes the person off the leaderboard.
    if (input.role === 'manager') tx.delete(leaderboardRef(context, input.uid));
    deps.writeAudit(tx, context, {
      action: 'member.role_changed',
      summary: input.role === 'manager' ? 'Made a member a manager' : 'Made a manager an employee',
      targetType: 'member',
      targetId: input.uid,
      metadata: { from: target.data.role, to: input.role, targetName: target.data.displayName },
      requestId,
    });
    return { changed: true };
  });
}

/**
 * Removes another member (D-067). Manager only, class `account` (it only reduces access, so it
 * works in read-only and blocked companies); needs a recent sign-in (D-064). Removing yourself
 * is INVALID_INPUT (use leaveCompany); the last active manager cannot be removed. Removing an
 * already-removed member is `changed: false`. Takes effect immediately: rules and callables
 * re-read members/{uid} on every request.
 */
export async function removeMember(
  context: CompanyContext,
  auth: AuthContext,
  input: z.output<typeof removeMemberInputSchema>,
  requestId: string,
  deps: MembershipDeps = defaultDeps,
): Promise<MemberChangeResult> {
  if (input.uid === context.uid) throw new AppError('INVALID_INPUT', 'remove_self');
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const nowMs = deps.clock.now().getTime();
    const config = await readPlatformConfigInTransaction(tx);
    assertRecentSignIn(auth.authTime, nowMs, config.recentSignInMinutes);

    const target = await readTargetMember(tx, context, input.uid);
    if (target.data.status !== 'active') return { changed: false };
    if (target.data.role === 'manager') await assertNotLastManager(tx, context);
    const usage = await readUsageInTransaction(tx, context);

    writeRemoval(tx, context, target, context.uid, Timestamp.fromMillis(nowMs));
    writeUsage(tx, context, {
      ...usage,
      activeMemberCount: Math.max(0, usage.activeMemberCount - 1),
    });
    deps.writeAudit(tx, context, {
      action: 'member.removed',
      summary: 'Removed a member',
      targetType: 'member',
      targetId: input.uid,
      metadata: { role: target.data.role, targetName: target.data.displayName },
      requestId,
    });
    return { changed: true };
  });
}

/**
 * Leaves a company (D-067). Managers only (D-102: employees are removed by a manager; the role is
 * re-checked in the transaction, so a manager demoted meanwhile is refused). Class `account`
 * (works in every access mode); no recent sign-in. The last active manager cannot leave
 * (LAST_MANAGER).
 */
export async function leaveCompany(
  context: CompanyContext,
  requestId: string,
  deps: MembershipDeps = defaultDeps,
): Promise<LeaveCompanyResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const self = await readTargetMember(tx, context, context.uid);
    if (self.data.role === 'manager') await assertNotLastManager(tx, context);
    const usage = await readUsageInTransaction(tx, context);

    writeRemoval(tx, context, self, context.uid, Timestamp.fromDate(deps.clock.now()));
    writeUsage(tx, context, {
      ...usage,
      activeMemberCount: Math.max(0, usage.activeMemberCount - 1),
    });
    deps.writeAudit(tx, context, {
      action: 'member.left',
      summary: 'Left the company',
      targetType: 'member',
      targetId: context.uid,
      metadata: { role: self.data.role },
      requestId,
    });
    return { left: true };
  });
}
