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

/** The delivery's document ID: person, item and 12-hour window, so a repeat is the same one. */
export function alertDeliveryId(uid: string, itemId: string, eventCreatedAtMs: number): string {
  return `email_${uid}_item_${itemId}_${String(Math.floor(eventCreatedAtMs / ALERT_WINDOW_MS))}`;
}

export interface AlertRecipient {
  uid: string;
  role: string;
  status: string;
  /** The person's own choice for this company; null means the default (on, for managers). */
  stockAlerts: 'immediate' | 'off' | null;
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
