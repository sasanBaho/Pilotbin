import {
  inviteDocSchema,
  systemClock,
  type Clock,
  type InviteMemberResult,
  type inviteMemberInputSchema,
} from '@pilotbin/shared';
import { Timestamp, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { generateInviteToken, hashInviteToken } from '../../../core/invite-token';
import { assertWithinLimit, readPlanLimitsInTransaction } from '../../../core/plan-limits';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { assertRecentSignIn } from '../../../core/recent-sign-in';
import { readUsageInTransaction, writeUsage } from '../../../core/usage';
import {
  membersWithEmail,
  newInviteRef,
  overduePendingInvites,
  pendingInvitesFor,
} from '../repo/members-repo';

type Input = z.output<typeof inviteMemberInputSchema>;

export interface InviteMemberDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
  generateToken: () => string;
}

const defaultDeps: InviteMemberDeps = {
  clock: systemClock,
  writeAudit,
  generateToken: generateInviteToken,
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many overdue invites one call may expire to make room (lazy expiry, D-067). */
const EXPIRE_BATCH = 20;

/**
 * Invites someone by email (D-063, D-067). Manager only (`manage_members`), a `write` operation.
 * In one transaction, after re-checking membership and access mode:
 *
 * - Inviting a manager needs a recent sign-in (D-064).
 * - An email that belongs to an active member is MEMBER_EXISTS.
 * - A pending invite for the same email is replaced: revoked, and a new token issued.
 * - `maxMembers` counts active members plus pending invites (D-061). At the limit, up to 20
 *   overdue pending invites are marked expired first, which frees their places.
 * - The company's daily invite quota is consumed (D-066).
 *
 * Only the token's SHA-256 is stored; the token is returned once, here. Audit entries carry the
 * invite ID and role only — never the email, the token or its hash.
 */
export async function inviteMember(
  context: CompanyContext,
  auth: AuthContext,
  input: Input,
  requestId: string,
  deps: InviteMemberDeps = defaultDeps,
): Promise<InviteMemberResult> {
  const token = deps.generateToken();
  const tokenHash = hashInviteToken(token);
  const created = await db().runTransaction(async (tx) => {
    await reverifyInTransaction(tx, context);
    await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);
    const nowMs = deps.clock.now().getTime();
    const config = await readPlatformConfigInTransaction(tx);
    if (input.role === 'manager') {
      assertRecentSignIn(auth.authTime, nowMs, config.recentSignInMinutes);
    }
    const now = Timestamp.fromMillis(nowMs);

    // All reads before any write (Firestore transactions).
    const limits = await readPlanLimitsInTransaction(tx, context);
    const usage = await readUsageInTransaction(tx, context);
    const quota = await readCounter(tx, 'invitesPerDayPerCompany', context.companyId, nowMs);
    const members = await membersWithEmail(tx, context, input.email);
    if (members.docs.some((member) => member.get('status') === 'active')) {
      throw new AppError('MEMBER_EXISTS');
    }
    const replaced = (await pendingInvitesFor(tx, context, input.email)).docs;
    let pending = Math.max(0, usage.pendingInviteCount - replaced.length);
    let expired: QueryDocumentSnapshot[] = [];
    if (usage.activeMemberCount + pending + 1 > limits.maxMembers) {
      const replacedIds = new Set(replaced.map((invite) => invite.id));
      expired = (await overduePendingInvites(tx, context, now, EXPIRE_BATCH)).docs.filter(
        (invite) => !replacedIds.has(invite.id),
      );
      pending = Math.max(0, pending - expired.length);
    }
    assertWithinLimit(limits, 'maxMembers', usage.activeMemberCount + pending);
    consumeCounter(tx, quota, config.rateLimits.invitesPerDayPerCompany);

    for (const old of replaced) {
      tx.update(old.ref, { status: 'revoked', revokedAt: now, revokedBy: context.uid });
      const role: unknown = old.get('role');
      deps.writeAudit(tx, context, {
        action: 'invite.replaced',
        summary: 'Replaced a pending invitation with a new link',
        targetType: 'invite',
        targetId: old.id,
        metadata: { inviteId: old.id, role: typeof role === 'string' ? role : null },
        requestId,
      });
    }
    for (const overdue of expired) tx.update(overdue.ref, { status: 'expired' });

    const ref = newInviteRef(context);
    const expiresAtMs = nowMs + config.inviteExpiryDays * DAY_MS;
    tx.create(
      ref,
      inviteDocSchema.parse({
        email: input.email,
        role: input.role,
        status: 'pending',
        tokenHash,
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        createdBy: context.uid,
        ...(context.displayName === null
          ? {}
          : { createdByName: context.displayName.slice(0, 80) }),
        createdAt: now,
      }),
    );
    writeUsage(tx, context, { ...usage, pendingInviteCount: pending + 1 });
    deps.writeAudit(tx, context, {
      action: 'invite.created',
      summary: 'Invited a member',
      targetType: 'invite',
      targetId: ref.id,
      metadata: { inviteId: ref.id, role: input.role },
      requestId,
    });
    return { inviteId: ref.id, expiresAt: expiresAtMs };
  });
  return { inviteId: created.inviteId, token, expiresAt: created.expiresAt };
}
