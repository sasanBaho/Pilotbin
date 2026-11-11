import { EVENT_MAX_AGE_HOURS } from '../schemas/jobs';

/**
 * Which events become emails, to whom, and how often (D-180 §2–§3). Pure, so the rules are
 * unit-tested; the scheduled dispatcher reads and writes around them.
 */

/** The launch set: an item went low (or out), or someone reported it low. */
export const ALERT_EVENT_TYPES = ['item.low_stock', 'request.created'] as const;
export type AlertEventType = (typeof ALERT_EVENT_TYPES)[number];

const HOUR_MS = 60 * 60 * 1000;
/** One email per item per person in this window, whichever alert came first. */
export const ALERT_WINDOW_MS = 12 * HOUR_MS;
/** Events older than this are never read (D-069): a backlog never sends stale alerts. */
export const ALERT_EVENT_MAX_AGE_MS = EVENT_MAX_AGE_HOURS * HOUR_MS;
/** A delivery not sent by then is dropped (`too_late`): half a day late is noise. */
export const DELIVERY_MAX_AGE_MS = 12 * HOUR_MS;
/** Waits before each retry, after the 1st … 5th failed try; then `failed`. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * HOUR_MS, 6 * HOUR_MS];
/** Delivery documents are deleted (TTL) this long after they're made. */
export const DELIVERY_RETENTION_MS = 30 * 24 * HOUR_MS;

export function isAlertEventType(type: string): type is AlertEventType {
  return (ALERT_EVENT_TYPES as readonly string[]).includes(type);
}

const ITEM_ID = /^[A-Za-z0-9]{20}$/;

/** The item an alert is about, from the event's payload; null when it has none. */
export function alertItemId(payload: Record<string, unknown>): string | null {
  const id = payload['itemId'];
  return typeof id === 'string' && ITEM_ID.test(id) ? id : null;
}

export type AlertChannel = 'email' | 'sms';

/**
 * The delivery's document ID: channel, person, item and 12-hour window, so a repeat is the same
 * one. Texts (D-180 §12) have their own window, beside the email's.
 */
export function alertDeliveryId(
  uid: string,
  itemId: string,
  eventCreatedAtMs: number,
  channel: AlertChannel = 'email',
): string {
  return `${channel}_${uid}_item_${itemId}_${String(Math.floor(eventCreatedAtMs / ALERT_WINDOW_MS))}`;
}

/** Which channel a delivery is, from its ID's prefix (ours, so it's never ambiguous). */
export function deliveryChannel(deliveryId: string): AlertChannel {
  return deliveryId.startsWith('sms_') ? 'sms' : 'email';
}

export interface AlertRecipient {
  uid: string;
  role: string;
  status: string;
  /** The person's own choice for this company; null means the default (on, for managers). */
  stockAlerts: 'immediate' | 'off' | null;
  /** Texts (D-180 §12): only an explicit `on` texts; missing means off. */
  smsAlerts?: 'on' | 'off' | null;
}

/**
 * Who gets an email about this event: the company's active managers who haven't turned stock
 * alerts off, except the person who reported it. Nobody when the company isn't active.
 */
export function planAlertRecipients(input: {
  type: string;
  payload: Record<string, unknown>;
  companyActive: boolean;
  managers: readonly AlertRecipient[];
}): string[] {
  if (!isAlertEventType(input.type) || !input.companyActive) return [];
  if (alertItemId(input.payload) === null) return [];
  const reporter =
    input.type === 'request.created' && typeof input.payload['requestedBy'] === 'string'
      ? input.payload['requestedBy']
      : null;
  return input.managers
    .filter(
      (m) =>
        m.role === 'manager' &&
        m.status === 'active' &&
        m.uid !== reporter &&
        m.stockAlerts !== 'off',
    )
    .map((m) => m.uid);
}

/**
 * Who gets a text about this event (D-180 §12): the same people as the emails, but only those who
 * turned texts on, whatever their email choice. The plan, the number and STOP are checked at send.
 */
export function planSmsRecipients(input: {
  type: string;
  payload: Record<string, unknown>;
  companyActive: boolean;
  managers: readonly AlertRecipient[];
}): string[] {
  const everyone = planAlertRecipients({
    ...input,
    managers: input.managers.map((m) => ({ ...m, stockAlerts: null })),
  });
  return input.managers
    .filter((m) => m.smsAlerts === 'on' && everyone.includes(m.uid))
    .map((m) => m.uid);
}

/**
 * The text (D-180 §12, SECURITY §10): a link, never the item's name. The company's name is kept to
 * plain ASCII and 30 characters, so the text stays one GSM-7 segment (about US$0.016).
 */
export function alertSmsText(companyName: string, itemUrl: string): string {
  const name =
    companyName
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/[\s]+/g, ' ')
      .trim()
      .slice(0, 30)
      .trim() || 'your company';
  return `Pilotbin: an item at ${name} is low on stock. Open: ${itemUrl} Reply STOP to stop.`;
}

/** When to try again after `attempts` failed tries, or null when they're used up. */
export function nextRetryAt(attempts: number, nowMs: number): number | null {
  const delay = RETRY_DELAYS_MS[attempts - 1];
  return delay === undefined ? null : nowMs + delay;
}

/**
 * The dev allowlist (D-180 §15): no list sends to anyone; otherwise an address must equal an
 * entry or end with an `@domain` entry. Case doesn't matter.
 */
export function emailAllowed(email: string, allowlist: readonly string[] | undefined): boolean {
  if (allowlist === undefined) return true;
  const address = email.trim().toLowerCase();
  return allowlist.some((entry) => {
    const e = entry.trim().toLowerCase();
    return e.startsWith('@') ? address.endsWith(e) : address === e;
  });
}
