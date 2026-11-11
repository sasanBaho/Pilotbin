import {
  ALERT_EVENT_MAX_AGE_MS,
  deliveryChannel,
  isCompanyId,
  parsePlatformConfigData,
  smsAvailable,
  type Clock,
  type CompanyId,
} from '@pilotbin/shared';
import { Timestamp, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { platformConfigRef } from '../../../core/platform-config';
import type { EmailSender } from '../email-sender';
import type { SmsSender } from '../sms-sender';
import { fanOutEvent, type PendingEvent } from './fan-out';
import { sendDelivery, type DueDelivery, type SendOutcome } from './send';
import { sendSmsDelivery } from './send-sms';

/** Bounds per run (every 5 minutes): far above the launch's expected volume. */
export const EVENTS_PER_RUN = 500;
export const SENDS_PER_RUN = 200;
const PAGE = 100;

export type FindPendingEvents = (sinceMs: number, limit: number) => Promise<PendingEvent[]>;
export type FindDueDeliveries = (nowMs: number, limit: number) => Promise<DueDelivery[]>;

/** companies/{cid}/<collection>/{id}: the company and document ID of a collection-group result. */
function located(doc: QueryDocumentSnapshot): { companyId: CompanyId; id: string } | null {
  const companyId = doc.ref.parent.parent?.id;
  return isCompanyId(companyId) ? { companyId, id: doc.id } : null;
}

/** Pending events of the last day, oldest first (collection group `events`, D-180 index). */
export const findPendingEvents: FindPendingEvents = async (sinceMs, limit) => {
  const snap = await db()
    .collectionGroup('events')
    .where('processing', '==', 'pending')
    .where('createdAt', '>=', Timestamp.fromMillis(sinceMs))
    .orderBy('createdAt', 'asc')
    .limit(limit)
    .get();
  return snap.docs.flatMap((d) => {
    const at = located(d);
    return at === null ? [] : [{ companyId: at.companyId, eventId: at.id }];
  });
};

/** Deliveries due now (collection group `notificationDeliveries`, D-180 index). */
export const findDueDeliveries: FindDueDeliveries = async (nowMs, limit) => {
  const snap = await db()
    .collectionGroup('notificationDeliveries')
    .where('status', 'in', ['pending', 'retrying'])
    .where('nextAttemptAt', '<=', Timestamp.fromMillis(nowMs))
    .orderBy('nextAttemptAt', 'asc')
    .limit(limit)
    .get();
  return snap.docs.flatMap((d) => {
    const at = located(d);
    return at === null ? [] : [{ companyId: at.companyId, deliveryId: at.id }];
  });
};

export interface DispatchDeps {
  clock: Clock;
  findPendingEvents: FindPendingEvents;
  findDueDeliveries: FindDueDeliveries;
  /** Made only when something is to be sent, so a quiet run never touches the secrets. */
  sender: () => EmailSender;
  /**
   * Twilio (D-180 §12), made only when a text is due and texts are on; null when its credentials
   * don't exist (then the texts are suppressed as `sms_unavailable`).
   */
  smsSender: () => Promise<SmsSender | null>;
  linkKey: () => string;
  appOrigin: () => string;
  onFailure: (step: 'fan_out' | 'send', companyId: CompanyId, error: unknown) => void;
}

export interface DispatchResult {
  enabled: boolean;
  events: number;
  created: number;
  sent: number;
  retrying: number;
  failed: number;
  suppressed: number;
  errors: number;
  /** Resend refused our key or domain: the run stopped early. */
  unauthorized: boolean;
  /** Enabled, but a daily cap is missing from rateLimits: nothing was sent. */
  capsMissing: boolean;
  /** Texts were on this run: the switch, a sending number and their three caps (D-180 §12). */
  sms: boolean;
  /** Twilio refused our credentials: texts stopped for this run (emails went on). */
  smsUnauthorized: boolean;
}

/**
 * One run of the email dispatcher (D-180 §5): fan out the pending events into deliveries, then
 * send what's due. Off (and nothing read beyond the config) unless platformConfig.notifications is
 * present and enabled. One bad event or delivery never stops the others.
 */
export async function dispatchNotifications(deps: DispatchDeps): Promise<DispatchResult> {
  const result: DispatchResult = {
    enabled: false,
    events: 0,
    created: 0,
    sent: 0,
    retrying: 0,
    failed: 0,
    suppressed: 0,
    errors: 0,
    unauthorized: false,
    capsMissing: false,
    sms: false,
    smsUnauthorized: false,
  };
  const snap = await platformConfigRef().get();
  const parsed = parsePlatformConfigData(snap.exists ? snap.data() : undefined);
  const config = parsed.success ? parsed.data.notifications : undefined;
  if (config === undefined || !config.enabled || !parsed.success) return result;
  const limits = parsed.data.rateLimits;
  const user = limits.alertEmailsPerDayPerUser;
  const company = limits.alertEmailsPerDayPerCompany;
  const global = limits.alertEmailsPerDayGlobal;
  // Fails closed: no caps, no email.
  if (user === undefined || company === undefined || global === undefined) {
    result.capsMissing = true;
    return result;
  }
  result.enabled = true;
  const platform = parsed.data;
  const smsCaps = {
    user: limits.smsAlertsPerDayPerUser,
    company: limits.smsAlertsPer30DaysPerCompany,
    global: limits.smsAlertsPerDayGlobal,
  };
  const smsOn =
    smsAvailable(platform) &&
    smsCaps.user !== undefined &&
    smsCaps.company !== undefined &&
    smsCaps.global !== undefined;
  result.sms = smsOn;

  const nowMs = deps.clock.now().getTime();
  for (let read = 0; read < EVENTS_PER_RUN; read += PAGE) {
    const page = await deps.findPendingEvents(nowMs - ALERT_EVENT_MAX_AGE_MS, PAGE);
    for (const pending of page) {
      try {
        const done = await fanOutEvent(pending, nowMs, { sms: smsOn });
        result.events += 1;
        result.created += done.created;
      } catch (error) {
        result.errors += 1;
        deps.onFailure('fan_out', pending.companyId, error);
      }
    }
    // Each handled event leaves the query; a page that comes back short is the last.
    if (page.length < PAGE) break;
  }

  const due = await deps.findDueDeliveries(nowMs, SENDS_PER_RUN);
  if (due.length === 0) return result;
  const emails = due.filter((d) => deliveryChannel(d.deliveryId) === 'email');
  const texts = due.filter((d) => deliveryChannel(d.deliveryId) === 'sms');
  const tally = (outcome: SendOutcome) => {
    if (outcome === 'sent') result.sent += 1;
    else if (outcome === 'retrying') result.retrying += 1;
    else if (outcome === 'failed') result.failed += 1;
    else if (outcome === 'suppressed') result.suppressed += 1;
  };

  if (texts.length > 0) {
    // Texts switched off since they were made: suppressed by sendSmsDelivery (no sender).
    const smsDeps = {
      sender: smsOn ? await deps.smsSender() : null,
      from: platform.sms?.fromNumber ?? '',
      appOrigin: deps.appOrigin(),
      caps: { user: smsCaps.user ?? 0, company: smsCaps.company ?? 0, global: smsCaps.global ?? 0 },
    };
    for (const delivery of texts) {
      let outcome: SendOutcome;
      try {
        outcome = await sendSmsDelivery(delivery, nowMs, smsDeps);
      } catch (error) {
        result.errors += 1;
        deps.onFailure('send', delivery.companyId, error);
        continue;
      }
      if (outcome === 'unauthorized') {
        result.smsUnauthorized = true;
        break;
      }
      tally(outcome);
    }
  }
  if (emails.length === 0) return result;

  const sendDeps = {
    sender: deps.sender(),
    linkKey: deps.linkKey(),
    appOrigin: deps.appOrigin(),
    config,
    caps: { user, company, global },
  };
  for (const delivery of emails) {
    let outcome: SendOutcome;
    try {
      outcome = await sendDelivery(delivery, nowMs, sendDeps);
    } catch (error) {
      result.errors += 1;
      deps.onFailure('send', delivery.companyId, error);
      continue;
    }
    if (outcome === 'unauthorized') {
      result.unauthorized = true;
      break;
    }
    tally(outcome);
  }
  return result;
}
