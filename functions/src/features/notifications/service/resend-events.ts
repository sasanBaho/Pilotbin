import {
  isCompanyId,
  membershipMirrorDocSchema,
  notificationDeliveryDocSchema,
  type Clock,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { deliveryRef, settingsRef, userRef } from '../repo/notification-refs';

/** Resend events we act on (D-180 §10); anything else is recorded as ignored. */
export const HANDLED_RESEND_EVENTS = ['email.bounced', 'email.complained'] as const;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type ResendEventOutcome = 'applied' | 'ignored' | 'unknown_delivery' | 'duplicate';

const webhookEventRef = (id: string) => db().collection('notificationWebhookEvents').doc(id);

/** Our tags on the email, as Resend echoes them: an object, or a list of name and value. */
export function readTags(data: unknown): Record<string, string> {
  const tags = (data as { tags?: unknown } | null)?.tags;
  const out: Record<string, string> = {};
  if (Array.isArray(tags)) {
    for (const tag of tags as Array<{ name?: unknown; value?: unknown }>) {
      if (typeof tag.name === 'string' && typeof tag.value === 'string') out[tag.name] = tag.value;
    }
  } else if (typeof tags === 'object' && tags !== null) {
    for (const [name, value] of Object.entries(tags)) {
      if (typeof value === 'string') out[name] = value;
    }
  }
  return out;
}

const DELIVERY_ID = /^email_[A-Za-z0-9_-]{1,200}$/;

/**
 * One verified Resend event. A bounce marks the delivery failed and the person's address as
 * bouncing (Settings says so); a complaint (marked as spam) turns that person's low-stock emails
 * off in every company they belong to. The person is found from our own tags (delivery and
 * company IDs), never from the address. Recorded once per Svix message ID.
 */
export async function processResendEvent(
  svixId: string,
  event: unknown,
  deps: { clock: Clock },
): Promise<ResendEventOutcome> {
  const nowMs = deps.clock.now().getTime();
  const type = (event as { type?: unknown } | null)?.type;
  const typeText = typeof type === 'string' && /^[a-z_.]{1,60}$/.test(type) ? type : 'unknown';
  const tags = readTags((event as { data?: unknown } | null)?.data);
  const companyId = tags['company'];
  const deliveryId = tags['delivery'];

  return db().runTransaction(async (tx: Transaction): Promise<ResendEventOutcome> => {
    const record = (outcome: Exclude<ResendEventOutcome, 'duplicate'>) => {
      tx.create(webhookEventRef(svixId), {
        type: typeText,
        outcome,
        receivedAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromMillis(nowMs + RETENTION_MS),
      });
      return outcome;
    };
    const [seen] = await tx.getAll(webhookEventRef(svixId));
    if (seen?.exists === true) return 'duplicate';
    if (!(HANDLED_RESEND_EVENTS as readonly string[]).includes(typeText)) return record('ignored');
    if (!isCompanyId(companyId) || deliveryId === undefined || !DELIVERY_ID.test(deliveryId)) {
      return record('unknown_delivery');
    }
    const dRef = deliveryRef(companyId, deliveryId);
    const delivery = notificationDeliveryDocSchema.safeParse((await tx.get(dRef)).data());
    if (!delivery.success) return record('unknown_delivery');
    const uid = delivery.data.recipientUid;
    const userSnap = await tx.get(userRef(uid));

    if (typeText === 'email.bounced') {
      tx.update(dRef, {
        status: 'failed',
        errorCode: 'bounced',
        lastAttemptAt: Timestamp.fromMillis(nowMs),
      });
      if (userSnap.exists) tx.update(userRef(uid), { emailStatus: 'bounced' });
      return record('applied');
    }
    // Complained: off everywhere the person is a member.
    const memberships = await tx.get(userRef(uid).collection('memberships').limit(100));
    const companies = memberships.docs.flatMap((d) => {
      const m = membershipMirrorDocSchema.safeParse(d.data());
      return m.success && isCompanyId(m.data.companyId) ? [m.data.companyId] : [];
    });
    const settingsSnaps =
      companies.length === 0
        ? []
        : await tx.getAll(...companies.map((cid) => settingsRef(uid, cid)));
    companies.forEach((cid, i) => {
      const version = (settingsSnaps[i]?.data() as { version?: unknown } | undefined)?.version;
      tx.set(settingsRef(uid, cid), {
        email: { stockAlerts: 'off' },
        updatedAt: Timestamp.fromMillis(nowMs),
        version: typeof version === 'number' ? version + 1 : 1,
      });
    });
    if (userSnap.exists) tx.update(userRef(uid), { emailStatus: 'complained' });
    return record('applied');
  });
}
