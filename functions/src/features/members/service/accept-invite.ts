import {
  companyDocSchema,
  displayNameSchema,
  initialDisplayName,
  inviteDocSchema,
  memberDocSchema,
  membershipMirrorDocSchema,
  resolveAccessMode,
  subscriptionDocSchema,
  systemClock,
  usageDocSchema,
  type AcceptInviteResult,
  type acceptInviteInputSchema,
  type Clock,
} from '@pilotbin/shared';
import { Timestamp, type DocumentSnapshot } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { contextForInvitee } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { inviteTokenMatches } from '../../../core/invite-token';
import { usageRef, writeUsage } from '../../../core/usage';
import { userRef } from '../../profile/repo/users-repo';
import { companyRef, inviteRef, memberRef, mirrorRef, subscriptionRef } from '../repo/members-repo';

type Input = z.output<typeof acceptInviteInputSchema>;

export interface AcceptInviteDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: AcceptInviteDeps = { clock: systemClock, writeAudit };

const data = (snapshot: DocumentSnapshot | undefined): unknown =>
  snapshot?.exists === true ? snapshot.data() : undefined;

const invalid = (reason: string) => new AppError('INVITE_INVALID', reason);

type Outcome = { kind: 'result'; result: AcceptInviteResult } | { kind: 'expired' };

/**
 * Accepts an invite (D-063, D-067). Not company-scoped: the caller is not a member yet. Identity
 * comes only from the verified token: the email must be verified and equal, exactly, to the
 * invited address (both lower-cased).
 *
 * One transaction reads the same documents for every outcome, computes the token hash every
 * time, and checks in this order:
 * 1. the company exists and is active;
 * 2. the invite exists and the token hash matches (constant time);
 * 3. the invite is pending (an invite this caller already accepted, while still a member,
 *    returns the same company again);
 * 4. it has not expired (otherwise it is marked expired, and the answer is still INVITE_INVALID);
 * 5. the company is not blocked (a read-only company may still be joined);
 * 6. the caller's email matches: otherwise INVITE_EMAIL_MISMATCH, reachable only with the token.
 * Every failure of 1–5 is the same INVITE_INVALID, so nobody learns whether a company or an
 * invite exists. The role always comes from the invite.
 */
export async function acceptInvite(
  auth: AuthContext,
  input: Input,
  requestId: string,
  deps: AcceptInviteDeps = defaultDeps,
): Promise<AcceptInviteResult> {
  if (auth.email === null) throw new AppError('EMAIL_REQUIRED');
  if (!auth.emailVerified) throw new AppError('EMAIL_NOT_VERIFIED');
  const email = auth.email;

  const outcome = await db().runTransaction(async (tx): Promise<Outcome> => {
    const probe = contextForInvitee(auth.uid, input.companyId, 'employee', null);
    const [company, invite, subscription, member, mirror, usage, profile] = await tx.getAll(
      companyRef(probe),
      inviteRef(probe, input.inviteId),
      subscriptionRef(probe),
      memberRef(probe, auth.uid),
      mirrorRef(probe, auth.uid),
      usageRef(probe),
      userRef(auth.uid),
    );
    const parsedInvite = inviteDocSchema.safeParse(data(invite));
    const tokenOk = inviteTokenMatches(
      input.token,
      parsedInvite.success ? parsedInvite.data.tokenHash : undefined,
    );
    const parsedCompany = companyDocSchema.safeParse(data(company));
    if (!parsedCompany.success || parsedCompany.data.status !== 'active') throw invalid('company');
    if (!parsedInvite.success || !tokenOk || invite === undefined) throw invalid('invite');
    const offer = parsedInvite.data;
    const existing = memberDocSchema.safeParse(data(member));
    const isActiveMember = existing.success && existing.data.status === 'active';

    if (offer.status === 'accepted' && offer.acceptedBy === auth.uid && isActiveMember) {
      return {
        kind: 'result',
        result: {
          companyId: input.companyId,
          companyName: parsedCompany.data.name,
          role: existing.data.role,
          joined: false,
        },
      };
    }
    if (offer.status !== 'pending') throw invalid(`status_${offer.status}`);

    const parsedUsage = usageDocSchema.safeParse(data(usage));
    if (!parsedUsage.success) throw new AppError('INTERNAL', 'usage_unavailable');
    const counts = parsedUsage.data;
    const nowMs = deps.clock.now().getTime();
    const now = Timestamp.fromMillis(nowMs);
    if (offer.expiresAt.toMillis() <= nowMs) {
      // Committed, then refused outside the transaction (a throw here would undo it).
      tx.update(invite.ref, { status: 'expired' });
      writeUsage(tx, probe, {
        ...counts,
        pendingInviteCount: Math.max(0, counts.pendingInviteCount - 1),
      });
      return { kind: 'expired' };
    }

    const sub = subscriptionDocSchema.safeParse(data(subscription));
    if (!sub.success) throw new AppError('INTERNAL', 'subscription_unavailable');
    const mode = resolveAccessMode(
      {
        status: sub.data.status,
        trialEndsAtMs: sub.data.trialEndsAt.toMillis(),
        currentPeriodEndMs: sub.data.currentPeriodEnd?.toMillis(),
        graceEndsAtMs: sub.data.graceEndsAt?.toMillis(),
      },
      nowMs,
    );
    if (mode === 'blocked') throw invalid('blocked');
    if (offer.email !== email) throw new AppError('INVITE_EMAIL_MISMATCH');

    const storedName = displayNameSchema.safeParse(
      (data(profile) as { displayName?: unknown } | undefined)?.displayName,
    );
    const displayName = storedName.success ? storedName.data : initialDisplayName(auth.name, email);
    const joined = !isActiveMember;
    const role = isActiveMember ? existing.data.role : offer.role;
    const context = contextForInvitee(auth.uid, input.companyId, role, displayName);

    tx.update(invite.ref, { status: 'accepted', acceptedBy: auth.uid, acceptedAt: now });
    if (joined) {
      // A removed member's document is replaced whole, which clears removedAt and removedBy.
      tx.set(
        memberRef(context, auth.uid),
        memberDocSchema.parse({
          uid: auth.uid,
          email,
          displayName,
          role: offer.role,
          status: 'active',
          joinedAt: now,
          invitedBy: offer.createdBy,
        }),
      );
      tx.set(
        mirror?.ref ?? mirrorRef(context, auth.uid),
        membershipMirrorDocSchema.parse({
          companyId: input.companyId,
          companyName: parsedCompany.data.name,
          role: offer.role,
          status: 'active',
          joinedAt: now,
        }),
      );
    }
    writeUsage(tx, context, {
      ...counts,
      activeMemberCount: counts.activeMemberCount + (joined ? 1 : 0),
      pendingInviteCount: Math.max(0, counts.pendingInviteCount - 1),
    });
    deps.writeAudit(tx, context, {
      action: 'invite.accepted',
      summary: joined
        ? 'Joined the company from an invitation'
        : 'Used an invitation (already a member)',
      targetType: 'invite',
      targetId: invite.id,
      metadata: { inviteId: invite.id, role: offer.role },
      requestId,
    });
    return {
      kind: 'result',
      result: { companyId: input.companyId, companyName: parsedCompany.data.name, role, joined },
    };
  });
  if (outcome.kind === 'expired') throw invalid('expired');
  return outcome.result;
}
