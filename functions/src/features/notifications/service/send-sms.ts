import {
  alertItemId,
  alertSmsText,
  companyDocSchema,
  DELIVERY_MAX_AGE_MS,
  eventDocSchema,
  itemDocSchema,
  memberDocSchema,
  nextRetryAt,
  notificationDeliveryDocSchema,
  notificationSettingsDocSchema,
  planDocSchema,
  planHasSms,
  smsOptOutDocSchema,
  smsPhoneDocSchema,
  smsRecipientRefusal,
  subscriptionDocSchema,
  type DeliveryErrorCode,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import type { SmsSender } from '../sms-sender';
import {
  companyRef,
  deliveryRef,
  eventRef,
  itemRef,
  memberRef,
  planRef,
  settingsRef,
  smsOptOutRef,
  smsPhoneRef,
  subscriptionRef,
} from '../repo/notification-refs';
import { recordOptOut } from './sms-settings';
import { CLAIM_MS, type DueDelivery, type SendOutcome } from './send';

/** What sending texts needs this run (D-180 §12); null fields mean texts are off. */
export interface SmsSendDeps {
  /** Null when texts are switched off or Twilio's credentials don't exist. */
  sender: SmsSender | null;
  from: string;
  caps: { user: number; company: number; global: number };
}

const ACTIVE = new Set(['pending', 'retrying']);

type Prepared =
  | { kind: 'skip' }
  | { kind: 'final'; status: 'failed' | 'suppressed'; code: DeliveryErrorCode }
  | { kind: 'send'; attempts: number; to: string; body: string };

/**
 * Everything a text needs, decided in one transaction: still due? the company's texts still on and
 * this person still one they go to (D-202), with texts on themselves, on a plan with texts, with a
 * verified number that hasn't replied STOP, the item still there, inside the caps? If it goes, it
 * is claimed (attempts + 1, hidden for CLAIM_MS) and counted. The text names the item and what's
 * left now (D-202): the item is read here, not taken from the event.
 */
async function prepare(due: DueDelivery, nowMs: number, deps: SmsSendDeps): Promise<Prepared> {
  return db().runTransaction(async (tx: Transaction): Promise<Prepared> => {
    const dRef = deliveryRef(due.companyId, due.deliveryId);
    const [deliverySnap] = await tx.getAll(dRef);
    const delivery = notificationDeliveryDocSchema.safeParse(deliverySnap?.data());
    if (!delivery.success || !ACTIVE.has(delivery.data.status)) return { kind: 'skip' };
    if (delivery.data.channel !== 'sms') return { kind: 'skip' };
    if (delivery.data.nextAttemptAt.toMillis() > nowMs) return { kind: 'skip' };
    const uid = delivery.data.recipientUid;
    const [eventSnap, companySnap, subSnap, memberSnap, settingsSnap, phoneSnap] = await tx.getAll(
      eventRef(due.companyId, delivery.data.eventId),
      companyRef(due.companyId),
      subscriptionRef(due.companyId),
      memberRef(due.companyId, uid),
      settingsRef(uid, due.companyId),
      smsPhoneRef(uid),
    );
    const sub = subscriptionDocSchema.safeParse(subSnap?.data());
    const planSnap = sub.success ? await tx.get(planRef(sub.data.planId)) : undefined;
    const phoneDoc = smsPhoneDocSchema.safeParse(phoneSnap?.data());
    const phone =
      phoneDoc.success && phoneDoc.data.consent !== undefined ? phoneDoc.data.phone : undefined;
    const optSnap = phone === undefined ? undefined : await tx.get(smsOptOutRef(phone));

    const finish = (status: 'failed' | 'suppressed', code: DeliveryErrorCode): Prepared => {
      tx.update(dRef, { status, errorCode: code, lastAttemptAt: Timestamp.fromMillis(nowMs) });
      return { kind: 'final', status, code };
    };
    if (deps.sender === null) return finish('suppressed', 'sms_unavailable');
    if (nowMs - delivery.data.createdAt.toMillis() > DELIVERY_MAX_AGE_MS) {
      return finish('failed', 'too_late');
    }
    const event = eventDocSchema.safeParse(eventSnap?.data());
    const itemId = event.success ? alertItemId(event.data.payload) : null;
    if (!event.success || itemId === null) return finish('failed', 'event_gone');
    const company = companyDocSchema.safeParse(companySnap?.data());
    if (!company.success || company.data.status !== 'active' || !sub.success) {
      return finish('suppressed', 'company_inactive');
    }
    if (sub.data.status === 'suspended') return finish('suppressed', 'company_inactive');
    const plan = planDocSchema.safeParse(planSnap?.data());
    if (!plan.success || !planHasSms(plan.data)) return finish('suppressed', 'not_on_plan');
    const member = memberDocSchema.safeParse(memberSnap?.data());
    const refusal = smsRecipientRefusal(
      company.data.settings.smsAlerts,
      member.success ? member.data : null,
    );
    if (refusal !== null) return finish('suppressed', refusal);
    const settings = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    if (!settings.success || settings.data.sms?.stockAlerts !== 'on') {
      return finish('suppressed', 'sms_off');
    }
    if (phone === undefined) return finish('suppressed', 'no_phone');
    const optOut = smsOptOutDocSchema.safeParse(optSnap?.data());
    if (optOut.success && optOut.data.status === 'opted_out') {
      return finish('suppressed', 'sms_opted_out');
    }
    // The item's name and quantity now (D-202); archived or deleted: nothing to say.
    const [itemSnap] = await tx.getAll(itemRef(due.companyId, itemId));
    const item = itemDocSchema.safeParse(itemSnap?.data());
    if (!item.success || item.data.status !== 'active') return finish('failed', 'item_gone');

    const perUser = await readCounter(tx, 'smsAlertsPerDayPerUser', uid, nowMs);
    const perCompany = await readCounter(tx, 'smsAlertsPer30DaysPerCompany', due.companyId, nowMs);
    const global = await readCounter(tx, 'smsAlertsPerDayGlobal', 'all', nowMs);
    if (perUser.count >= deps.caps.user) return finish('suppressed', 'cap_sms_user');
    if (perCompany.count >= deps.caps.company) return finish('suppressed', 'cap_sms_company');
    if (global.count >= deps.caps.global) return finish('suppressed', 'cap_sms_global');
    consumeCounter(tx, perUser, deps.caps.user);
    consumeCounter(tx, perCompany, deps.caps.company);
    consumeCounter(tx, global, deps.caps.global);

    const attempts = delivery.data.attempts + 1;
    tx.update(dRef, {
      attempts,
      lastAttemptAt: Timestamp.fromMillis(nowMs),
      nextAttemptAt: Timestamp.fromMillis(nowMs + CLAIM_MS),
    });
    return {
      kind: 'send',
      attempts,
      to: phone,
      body: alertSmsText({
        kind: event.data.type === 'request.created' ? 'reported' : 'low_stock',
        companyName: company.data.name,
        itemName: item.data.name,
        quantity: item.data.quantity,
        unit: item.data.unit,
      }),
    };
  });
}

/**
 * One due text (D-180 §12): prepare, send through Twilio, record. Twilio has no idempotency key,
 * so only a clear "not taken" (429, 5xx) is retried; a timeout is `provider_unknown`, never
 * retried. A number Twilio says opted out is recorded in smsOptOuts, and never texted again.
 */
export async function sendSmsDelivery(
  due: DueDelivery,
  nowMs: number,
  deps: SmsSendDeps,
): Promise<SendOutcome> {
  const prepared = await prepare(due, nowMs, deps);
  if (prepared.kind === 'skip') return 'skipped';
  if (prepared.kind === 'final') return prepared.status;
  // prepare returns 'send' only with a sender.
  if (deps.sender === null) return 'skipped';
  const result = await deps.sender.send({ to: prepared.to, from: deps.from, body: prepared.body });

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
    case 'opted_out':
      await recordOptOut(prepared.to, 'provider', nowMs);
      await record({ status: 'suppressed', errorCode: 'sms_opted_out', lastAttemptAt: at });
      return 'suppressed';
    case 'rejected':
      await record({ status: 'failed', errorCode: 'provider_rejected', lastAttemptAt: at });
      return 'failed';
    case 'unknown':
      await record({ status: 'failed', errorCode: 'provider_unknown', lastAttemptAt: at });
      return 'failed';
    case 'unauthorized':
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
