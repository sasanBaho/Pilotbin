import { randomUUID } from 'node:crypto';

import { notificationSettingsDocSchema, type Clock } from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeJobAudit } from '../../../core/audit';
import { AppError } from '../../../core/errors';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { companyRef, settingsRef } from '../repo/notification-refs';
import { readUnsubscribeToken } from '../unsubscribe-token';

/**
 * The email's unsubscribe link (D-180 §8): no sign-in, the token is the proof. It turns that
 * person's low-stock emails for that company off, at once (CASL allows up to 10 business days),
 * and the company's audit log says a manager unsubscribed. The answer never says whose account it
 * was: every bad token is the same INVALID_INPUT.
 */
export async function unsubscribeEmail(
  token: string,
  deps: { clock: Clock; linkKey: () => string },
): Promise<{ done: true }> {
  const who = readUnsubscribeToken(deps.linkKey(), token);
  if (who === null) throw new AppError('INVALID_INPUT', 'unsubscribe_token');
  const nowMs = deps.clock.now().getTime();
  await db().runTransaction(async (tx: Transaction) => {
    const config = await readPlatformConfigInTransaction(tx);
    const [settingsSnap, companySnap] = await tx.getAll(
      settingsRef(who.uid, who.companyId),
      companyRef(who.companyId),
    );
    const counter = await readCounter(tx, 'unsubscribesPerHourPerUser', who.uid, nowMs);
    const max = config.rateLimits.unsubscribesPerHourPerUser;
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    const current = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    // Already off: nothing to write, the same answer.
    if (current.success && current.data.email.stockAlerts === 'off') return;
    consumeCounter(tx, counter, max);
    tx.set(settingsRef(who.uid, who.companyId), {
      email: { stockAlerts: 'off' },
      updatedAt: Timestamp.fromMillis(nowMs),
      version: current.success ? current.data.version + 1 : 1,
    });
    if (companySnap?.exists === true) {
      writeJobAudit(tx, who.companyId, 'system', {
        action: 'notifications.unsubscribed',
        summary: 'A manager unsubscribed from low-stock emails by the link in an email',
        targetType: 'member',
        targetId: who.uid,
        metadata: { channel: 'email' },
        requestId: randomUUID(),
      });
    }
  });
  return { done: true };
}
