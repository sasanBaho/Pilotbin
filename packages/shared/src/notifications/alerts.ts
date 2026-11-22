import { EVENT_MAX_AGE_HOURS } from '../schemas/jobs';
import type { CompanySmsAlerts } from '../schemas/sms';
import { zonedDayKey } from '../time/zoned';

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

/** An email's document ID: person, item and 12-hour window, so a repeat is the same one. */
export function alertDeliveryId(uid: string, itemId: string, eventCreatedAtMs: number): string {
  return `email_${uid}_item_${itemId}_${String(Math.floor(eventCreatedAtMs / ALERT_WINDOW_MS))}`;
}

/**
 * A text's document ID (D-202): person, item and the day in the company's time zone
 * ("2026-11-22"), so a person gets at most one text per item per calendar day.
 */
export function smsDeliveryId(
  uid: string,
  itemId: string,
  eventCreatedAtMs: number,
  timeZone: string,
): string {
  return `sms_${uid}_item_${itemId}_${zonedDayKey(eventCreatedAtMs, timeZone)}`;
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

/** Who reported the item low, for a report; nobody for an item that went low. */
function reporterOf(type: string, payload: Record<string, unknown>): string | null {
  return type === 'request.created' && typeof payload['requestedBy'] === 'string'
    ? payload['requestedBy']
    : null;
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
  const reporter = reporterOf(input.type, input.payload);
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
 * Why this person isn't someone the company's texts go to now (D-202), or null when they are:
 * the company's texts are off, or (with "All managers") they aren't an active manager, or (with
 * "Chosen people") they aren't chosen or aren't an active member. Checked at fan-out and again at
 * send.
 */
export function smsRecipientRefusal(
  settings: CompanySmsAlerts | undefined,
  member: { uid: string; role: string; status: string } | null,
): 'sms_company_off' | 'not_recipient' | null {
  if (settings === undefined || !settings.enabled) return 'sms_company_off';
  if (member === null || member.status !== 'active') return 'not_recipient';
  const included =
    settings.mode === 'managers'
      ? member.role === 'manager'
      : settings.recipients.includes(member.uid);
  return included ? null : 'not_recipient';
}

/**
 * Who gets a text about this event (D-202): with the company's texts on, its active managers
 * ("All managers") or its chosen people ("Chosen people"), and only those who turned texts on
 * themselves; never the reporter. The plan, the number and STOP are checked at send.
 */
export function planSmsRecipients(input: {
  type: string;
  payload: Record<string, unknown>;
  companyActive: boolean;
  smsAlerts: CompanySmsAlerts | undefined;
  /** The active managers and the chosen people, with their own text choice for the company. */
  people: readonly AlertRecipient[];
}): string[] {
  if (!isAlertEventType(input.type) || !input.companyActive) return [];
  if (alertItemId(input.payload) === null) return [];
  const reporter = reporterOf(input.type, input.payload);
  const uids = new Set<string>();
  for (const person of input.people) {
    if (person.smsAlerts !== 'on' || person.uid === reporter) continue;
    if (smsRecipientRefusal(input.smsAlerts, person) !== null) continue;
    uids.add(person.uid);
  }
  return [...uids];
}

/** "3", "1,250", "2.5": a quantity as an alert says it (at most 3 decimals). */
export function alertQuantityText(n: number): string {
  return Number.isInteger(n)
    ? n.toLocaleString('en-CA')
    : n.toLocaleString('en-CA', { maximumFractionDigits: 3 });
}

/** The longest item, company and unit names a text keeps (D-202), in characters. */
export const SMS_ITEM_NAME_MAX = 40;
export const SMS_COMPANY_NAME_MAX = 30;
const SMS_UNIT_MAX = 20;

/**
 * Something a phone would turn into a link: a scheme, "www.", or a word, a dot and letters
 * ("example.com"). Such a name is never put in a text (D-202): a text with a link a member typed
 * could send people anywhere, and carriers filter them.
 */
const LINK_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)|[\p{L}\p{N}-]+\.[a-z]{2,24}(?![\p{L}\p{N}])/iu;

/**
 * A name for a text: one line, no control or direction-changing characters, as typed otherwise
 * (accents and other alphabets kept), cut at `max` characters with "...". Null when nothing is
 * left or it looks like a link.
 */
export function smsName(value: string, max: number): string | null {
  const flat = value
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  if (flat === '' || LINK_LIKE.test(flat)) return null;
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}...` : flat;
}

const endSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * The text (D-202, replacing D-180 §12's link-only text): the item's name and what's left, no
 * link. "Pilotbin: Red tape is low at Bakery Co. (2 rolls left). Reply STOP to stop."
 * - out of stock: "… is out of stock at Bakery Co. Reply STOP to stop.";
 * - reported low: "… was reported low at Bakery Co. (2 rolls left). …" (never who reported it);
 * - a name that looks like a link is "An item"; a company's, "your company".
 * The quantity is the item's when the text is sent.
 */
export function alertSmsText(input: {
  kind: 'low_stock' | 'reported';
  companyName: string;
  itemName: string;
  quantity: number;
  unit: string;
}): string {
  const item = smsName(input.itemName, SMS_ITEM_NAME_MAX) ?? 'An item';
  const company = smsName(input.companyName, SMS_COMPANY_NAME_MAX) ?? 'your company';
  const stop = 'Reply STOP to stop.';
  if (input.kind === 'low_stock' && input.quantity <= 0) {
    return `Pilotbin: ${item} is out of stock at ${endSentence(company)} ${stop}`;
  }
  const unit = smsName(input.unit, SMS_UNIT_MAX);
  const left =
    input.quantity <= 0
      ? '(none left)'
      : `(${alertQuantityText(input.quantity)}${unit === null ? '' : ` ${unit}`} left)`;
  const verb = input.kind === 'reported' ? 'was reported low' : 'is low';
  return `Pilotbin: ${item} ${verb} at ${company} ${left}. ${stop}`;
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
