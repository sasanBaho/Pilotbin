import {
  inviteDocSchema,
  systemClock,
  type Clock,
  type RevokeInviteResult,
  type revokeInviteInputSchema,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readUsageInTransaction, writeUsage } from '../../../core/usage';
import { inviteRef } from '../repo/members-repo';

type Input = z.output<typeof revokeInviteInputSchema>;

export interface RevokeInviteDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: RevokeInviteDeps = { clock: systemClock, writeAudit };

/**
 * Revokes a pending invite (D-067). Manager only, class `account`: it only reduces access, so it
 * works in read-only and blocked companies too (a leaked link can always be killed). An invite
 * that is not pending (or does not exist) is `revoked: false`, so retries are harmless.
 */
export async function revokeInvite(
  context: CompanyContext,
  input: Input,
  requestId: string,
  deps: RevokeInviteDeps = defaultDeps,
): Promise<RevokeInviteResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const snapshot = await tx.get(inviteRef(context, input.inviteId));
    if (!snapshot.exists) return { revoked: false };
    const parsed = inviteDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'invite_unreadable');
    if (parsed.data.status !== 'pending') return { revoked: false };
    const usage = await readUsageInTransaction(tx, context);

    const now = Timestamp.fromDate(deps.clock.now());
    tx.update(snapshot.ref, { status: 'revoked', revokedAt: now, revokedBy: context.uid });
    writeUsage(tx, context, {
      ...usage,
      pendingInviteCount: Math.max(0, usage.pendingInviteCount - 1),
    });
    deps.writeAudit(tx, context, {
      action: 'invite.revoked',
      summary: 'Revoked an invitation',
      targetType: 'invite',
      targetId: snapshot.id,
      metadata: { inviteId: snapshot.id, role: parsed.data.role },
      requestId,
    });
    return { revoked: true };
  });
}
