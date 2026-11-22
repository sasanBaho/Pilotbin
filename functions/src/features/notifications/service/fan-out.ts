import {
  ALERT_EVENT_MAX_AGE_MS,
  alertDeliveryId,
  alertItemId,
  companyDocSchema,
  DELIVERY_RETENTION_MS,
  eventDocSchema,
  memberDocSchema,
  notificationSettingsDocSchema,
  planAlertRecipients,
  planSmsRecipients,
  smsDeliveryId,
  subscriptionDocSchema,
  type CompanyId,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import {
  activeManagers,
  companyRef,
  deliveryRef,
  eventRef,
  memberRef,
  settingsRef,
  subscriptionRef,
} from '../repo/notification-refs';

/** An event the collection-group query found: its company from the path, its ID. */
export interface PendingEvent {
  companyId: CompanyId;
  eventId: string;
}

export type FanOutResult = 'fanned_out' | 'skipped' | 'not_pending';

/**
 * One event in one transaction (D-180 §5 step 1): re-read it (stop unless still pending and
 * recent), read the company, its subscription and active managers with their settings (and, for
 * texts with "Chosen people", the chosen members, D-202), create the deliveries that don't exist
 * yet (an existing one is the de-duplication: 12 hours for an email, the company's day for a
 * text), and mark the event done. A type that doesn't notify, or a company that isn't active, is just marked done.
 */
export async function fanOutEvent(
  pending: PendingEvent,
  nowMs: number,
  /** Texts switched on for the project this run (D-180 §12): then a text beside each email. */
  options: { sms: boolean } = { sms: false },
): Promise<{ result: FanOutResult; created: number }> {
  return db().runTransaction(async (tx: Transaction) => {
    const ref = eventRef(pending.companyId, pending.eventId);
    const [eventSnap, companySnap, subSnap] = await tx.getAll(
      ref,
      companyRef(pending.companyId),
      subscriptionRef(pending.companyId),
    );
    const event = eventDocSchema.safeParse(eventSnap?.data());
    if (!event.success || event.data.processing !== 'pending') {
      return { result: 'not_pending' as const, created: 0 };
    }
    const createdAtMs = event.data.createdAt.toMillis();
    const company = companyDocSchema.safeParse(companySnap?.data());
    const sub = subscriptionDocSchema.safeParse(subSnap?.data());
    const companyActive =
      company.success &&
      company.data.status === 'active' &&
      sub.success &&
      sub.data.status !== 'suspended';

    const managersSnap = await tx.get(activeManagers(pending.companyId));
    const managers = managersSnap.docs.flatMap((d) => {
      const m = memberDocSchema.safeParse(d.data());
      return m.success ? [m.data] : [];
    });
    // D-202: the company's texts, and with "Chosen people" the chosen members (any role) who
    // aren't already among the managers.
    const smsAlerts = company.success ? company.data.settings.smsAlerts : undefined;
    const chosenUids =
      options.sms && smsAlerts?.enabled === true && smsAlerts.mode === 'chosen'
        ? smsAlerts.recipients.filter((uid) => !managers.some((m) => m.uid === uid))
        : [];
    const chosenSnaps =
      chosenUids.length === 0
        ? []
        : await tx.getAll(...chosenUids.map((uid) => memberRef(pending.companyId, uid)));
    const chosen = chosenSnaps.flatMap((snap) => {
      const m = memberDocSchema.safeParse(snap.data());
      return m.success ? [m.data] : [];
    });
    const people = [...managers, ...chosen];
    const settingsSnaps =
      people.length === 0
        ? []
        : await tx.getAll(...people.map((m) => settingsRef(m.uid, pending.companyId)));
    const recipients = people.map((m, i) => {
      const settings = notificationSettingsDocSchema.safeParse(settingsSnaps[i]?.data());
      return {
        uid: m.uid,
        role: m.role,
        status: m.status,
        stockAlerts: settings.success ? settings.data.email.stockAlerts : null,
        smsAlerts: settings.success ? (settings.data.sms?.stockAlerts ?? null) : null,
      };
    });
    const base = { type: event.data.type, payload: event.data.payload, companyActive };
    const fresh = nowMs - createdAtMs <= ALERT_EVENT_MAX_AGE_MS;
    const itemId = alertItemId(event.data.payload);
    const emails = planAlertRecipients({ ...base, managers: recipients.slice(0, managers.length) });
    const texts =
      options.sms && company.success
        ? planSmsRecipients({ ...base, smsAlerts, people: recipients })
        : [];
    const wanted =
      fresh && itemId !== null
        ? [
            ...emails.map((uid) => ({
              uid,
              channel: 'email' as const,
              id: alertDeliveryId(uid, itemId, createdAtMs),
            })),
            ...texts.map((uid) => ({
              uid,
              channel: 'sms' as const,
              // One a day per item (D-202), in the company's zone.
              id: smsDeliveryId(uid, itemId, createdAtMs, company.data?.timezone ?? 'UTC'),
            })),
          ]
        : [];
    const deliveryRefs = wanted.map(({ id }) => deliveryRef(pending.companyId, id));
    const existing = deliveryRefs.length === 0 ? [] : await tx.getAll(...deliveryRefs);

    let created = 0;
    deliveryRefs.forEach((dRef, i) => {
      if (existing[i]?.exists === true) return;
      tx.create(dRef, {
        eventId: pending.eventId,
        recipientUid: wanted[i]?.uid,
        channel: wanted[i]?.channel,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: Timestamp.fromMillis(nowMs),
        createdAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromMillis(nowMs + DELIVERY_RETENTION_MS),
      });
      created += 1;
    });
    tx.update(ref, { processing: 'done', processedAt: Timestamp.fromMillis(nowMs) });
    return { result: created > 0 ? ('fanned_out' as const) : ('skipped' as const), created };
  });
}
