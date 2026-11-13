import {
  alertItemId,
  companyDocSchema,
  DELIVERY_MAX_AGE_MS,
  emailAllowed,
  eventDocSchema,
  memberDocSchema,
  nextRetryAt,
  notificationDeliveryDocSchema,
  notificationSettingsDocSchema,
  userDocSchema,
  type CompanyId,
  type DeliveryErrorCode,
  type NotificationsConfig,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { buildAlertEmail, type AlertContent } from '../email/alert-email';
import type { EmailSender } from '../email-sender';
import { ALERT_FROM, ALERT_REPLY_TO } from '../notify-config';
import {
  companyRef,
  deliveryRef,
  eventRef,
  itemRef,
  memberRef,
  settingsRef,
  userRef,
} from '../repo/notification-refs';
import { makeUnsubscribeToken } from '../unsubscribe-token';

/** A delivery the collection-group query found due. */
export interface DueDelivery {
  companyId: CompanyId;
  deliveryId: string;
}

export interface SendDeps {
  sender: EmailSender;
  linkKey: string;
  appOrigin: string;
  config: NotificationsConfig;
  /** The daily caps (rateLimits.alertEmails…, D-180 §3). */
  caps: { user: number; company: number; global: number };
}

export type SendOutcome =
  | 'sent'
  | 'retrying'
  | 'failed'
  | 'suppressed'
  | 'skipped'
  /** Our Resend key or domain is wrong: the run stops (and the log alerts). */
  | 'unauthorized';

/** A claimed delivery is hidden from other runs this long while it is being sent. */
export const CLAIM_MS = 10 * 60 * 1000;

const ACTIVE = new Set(['pending', 'retrying']);

type Prepared =
  | { kind: 'skip' }
  | { kind: 'final'; status: 'failed' | 'suppressed'; code: DeliveryErrorCode }
  | {
      kind: 'send';
      attempts: number;
      to: string;
      recipientUid: string;
      content: AlertContent;
      companyName: string;
      itemId: string;
      /** The item's order link as stored now (D-182); the template checks it. */
      orderLink: unknown;
    };

/**
 * Reads everything the email needs and decides in one transaction: still due? still a manager who
 * wants it, with a verified address that doesn't bounce, inside the caps and the dev allowlist?
 * If it goes, the delivery is claimed (attempts + 1, hidden for CLAIM_MS) and the caps counted.
 */
async function prepare(due: DueDelivery, nowMs: number, deps: SendDeps): Promise<Prepared> {
  return db().runTransaction(async (tx: Transaction): Promise<Prepared> => {
    const dRef = deliveryRef(due.companyId, due.deliveryId);
    const [deliverySnap] = await tx.getAll(dRef);
    const delivery = notificationDeliveryDocSchema.safeParse(deliverySnap?.data());
    if (!delivery.success || !ACTIVE.has(delivery.data.status)) return { kind: 'skip' };
    if (delivery.data.channel !== 'email') return { kind: 'skip' };
    if (delivery.data.nextAttemptAt.toMillis() > nowMs) return { kind: 'skip' };
    const uid = delivery.data.recipientUid;
    const [eventSnap, companySnap, memberSnap, settingsSnap, userSnap] = await tx.getAll(
      eventRef(due.companyId, delivery.data.eventId),
      companyRef(due.companyId),
      memberRef(due.companyId, uid),
      settingsRef(uid, due.companyId),
      userRef(uid),
    );
    const finish = (status: 'failed' | 'suppressed', code: DeliveryErrorCode): Prepared => {
      tx.update(dRef, { status, errorCode: code, lastAttemptAt: Timestamp.fromMillis(nowMs) });
      return { kind: 'final', status, code };
    };
    if (nowMs - delivery.data.createdAt.toMillis() > DELIVERY_MAX_AGE_MS) {
      return finish('failed', 'too_late');
    }
    const event = eventDocSchema.safeParse(eventSnap?.data());
    const itemId = event.success ? alertItemId(event.data.payload) : null;
    if (!event.success || itemId === null) return finish('failed', 'event_gone');
    const company = companyDocSchema.safeParse(companySnap?.data());
    if (!company.success || company.data.status !== 'active') {
      return finish('suppressed', 'company_inactive');
    }
    const member = memberDocSchema.safeParse(memberSnap?.data());
    if (!member.success || member.data.role !== 'manager' || member.data.status !== 'active') {
      return finish('suppressed', 'not_manager');
    }
    const settings = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    if (settings.success && settings.data.email.stockAlerts === 'off') {
      return finish('suppressed', 'settings_off');
    }
    const user = userDocSchema.safeParse(userSnap?.data());
    if (!user.success || !user.data.emailVerified) return finish('suppressed', 'no_verified_email');
    if (user.data.emailStatus === 'bounced') return finish('suppressed', 'email_bounced');
    if (user.data.emailStatus === 'complained') return finish('suppressed', 'email_complained');
    if (!emailAllowed(user.data.email, deps.config.emailAllowlist)) {
      return finish('suppressed', 'not_allowlisted');
    }

    // The reporter's name, for "Maya reported … low" (a member's snapshot name, never an email).
    let reporterName = '';
    const payload = event.data.payload;
    if (event.data.type === 'request.created' && typeof payload['requestedBy'] === 'string') {
      const [reporterSnap] = await tx.getAll(memberRef(due.companyId, payload['requestedBy']));
      const reporter = memberDocSchema.safeParse(reporterSnap?.data());
      reporterName = reporter.success ? reporter.data.displayName : '';
    }
    // D-182: the item's current order link (it may have changed since the event); an item that's
    // gone just has none. Read before the counters below write.
    const [itemSnap] = await tx.getAll(itemRef(due.companyId, itemId));
    const orderLink: unknown = itemSnap?.data()?.['orderLink'];

    const perUser = await readCounter(tx, 'alertEmailsPerDayPerUser', uid, nowMs);
    const perCompany = await readCounter(tx, 'alertEmailsPerDayPerCompany', due.companyId, nowMs);
    const global = await readCounter(tx, 'alertEmailsPerDayGlobal', 'all', nowMs);
    if (perUser.count >= deps.caps.user) return finish('suppressed', 'cap_user');
    if (perCompany.count >= deps.caps.company) return finish('suppressed', 'cap_company');
    if (global.count >= deps.caps.global) return finish('suppressed', 'cap_global');
    consumeCounter(tx, perUser, deps.caps.user);
    consumeCounter(tx, perCompany, deps.caps.company);
    consumeCounter(tx, global, deps.caps.global);

    const attempts = delivery.data.attempts + 1;
    tx.update(dRef, {
      attempts,
      lastAttemptAt: Timestamp.fromMillis(nowMs),
      nextAttemptAt: Timestamp.fromMillis(nowMs + CLAIM_MS),
    });
    const num = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) ? value : null;
    const str = (value: unknown) => (typeof value === 'string' ? value : '');
    const content: AlertContent =
      event.data.type === 'request.created'
        ? { kind: 'reported', itemName: str(payload['itemName']), reporterName }
        : {
            kind: 'low_stock',
            itemName: str(payload['itemName']),
            quantity: num(payload['quantity']) ?? 0,
            minQuantity: num(payload['minQuantity']),
            unit: str(payload['unit']),
          };
    return {
      kind: 'send',
      attempts,
      to: user.data.email,
      recipientUid: uid,
      content,
      companyName: company.data.name,
      itemId,
      orderLink,
    };
  });
}

/** One due delivery: prepare, send through Resend with its ID as the idempotency key, record. */
export async function sendDelivery(
  due: DueDelivery,
  nowMs: number,
  deps: SendDeps,
): Promise<SendOutcome> {
  const prepared = await prepare(due, nowMs, deps);
  if (prepared.kind === 'skip') return 'skipped';
  if (prepared.kind === 'final') return prepared.status;

  const query = (extra: Record<string, string>) =>
    new URLSearchParams({ company: due.companyId, ...extra }).toString();
  const unsubscribeUrl = `${deps.appOrigin}/u/?t=${makeUnsubscribeToken(deps.linkKey, prepared.recipientUid, due.companyId)}`;
  const email = buildAlertEmail({
    content: prepared.content,
    companyName: prepared.companyName,
    itemUrl: `${deps.appOrigin}/c/items/item/?${query({ item: prepared.itemId })}`,
    unsubscribeUrl,
    settingsUrl: `${deps.appOrigin}/c/settings/?${query({})}#settings-notifications`,
    orderLink: prepared.orderLink,
  });
  const result = await deps.sender.send(
    {
      from: ALERT_FROM,
      replyTo: ALERT_REPLY_TO,
      to: prepared.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>` },
      tags: [
        { name: 'delivery', value: due.deliveryId },
        { name: 'company', value: due.companyId },
      ],
    },
    due.deliveryId,
  );

  const dRef = deliveryRef(due.companyId, due.deliveryId);
  const at = Timestamp.fromMillis(nowMs);
  const record = (data: Record<string, unknown>) =>
    db().runTransaction((tx: Transaction) => {
      tx.update(dRef, data);
      return Promise.resolve();
    });
  switch (result.kind) {
    case 'sent':
      await record({ status: 'sent', providerMessageId: result.messageId, lastAttemptAt: at });
      return 'sent';
    case 'rejected':
      await record({ status: 'failed', errorCode: 'provider_rejected', lastAttemptAt: at });
      return 'failed';
    case 'unauthorized':
      // Not the delivery's fault: give the claim back so the next run tries again.
      await record({ attempts: prepared.attempts - 1, nextAttemptAt: at });
      return 'unauthorized';
    case 'retry': {
      const next = nextRetryAt(prepared.attempts, nowMs);
      await record(
        next === null
          ? { status: 'failed', errorCode: 'retries_exhausted', lastAttemptAt: at }
          : {
              status: 'retrying',
              errorCode: 'provider_unavailable',
              nextAttemptAt: Timestamp.fromMillis(next),
              lastAttemptAt: at,
            },
      );
      return next === null ? 'failed' : 'retrying';
    }
  }
}
