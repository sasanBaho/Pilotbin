import {
  isOverdue,
  RESTOCK_NOTE_MAX,
  roundToPrecision,
  type Precision,
  type FollowUpAvailability,
  type ItemDoc,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { formatDateTime } from '../../lib/format/dates';
import { MEMBER_MESSAGES } from '../members/member-errors';
import { READ_ONLY_REFUSAL } from '../company/read-only-text';

/**
 * Restock's words (D-125, D-126). One family, never sharing a word with count checks: these
 * screens never say "request", "confirm" or "check" (a test reads every string here).
 */
export const RESTOCK_MESSAGES = {
  report: 'Report low stock',
  followUp: 'Follow up',
  withdraw: 'Withdraw report',
  sheetTitle: (name: string) => `Report low stock: “${name}”`,
  sheetIntro: 'The managers see your report at once.',
  quantityLabel: 'How many to order (optional)',
  noteLabel: 'Note (optional)',
  everyone: 'Everyone in the company can read this.',
  noteMax: RESTOCK_NOTE_MAX,
  submit: 'Report',
  submitting: 'Reporting…',
  reported: (name: string) => `Reported “${name}”. The managers can see it now.`,
  followedUp: 'Follow-up sent to the managers.',
  withdrawn: 'Report withdrawn.',
  withdrawTitle: 'Withdraw this report?',
  withdrawBody: 'The managers will no longer see it. You can report the item again later.',
  alreadyReported: (name: string) => `“${name}” already has a low-stock report.`,
  seeReport: 'See the report',
  quantityInvalid: (unit: string) => `Enter a number above 0, in ${unit}.`,
  quantityDecimals: (n: number) =>
    n === 0 ? 'Use a whole number.' : `Use at most ${String(n)} decimal places.`,
  cardTitle: 'Restock',
  none: 'Not reported. If this item is running low, let the managers know.',
  archived: 'This item is archived, so it can’t be reported.',
  reportedBy: (name: string, when: string) => `Reported by ${name || 'a member'}, ${when}`,
  wanted: (amount: string) => `Asked for ${amount}`,
  followUps: (n: number, last: string) =>
    `${n === 1 ? 'Followed up once' : `Followed up ${String(n)} times`}, last ${last}`,
  availableFrom: (when: string) => `You can follow up from ${when}.`,
  followUpsOff: 'Follow-ups are turned off for this company.',
  followUpsUsed: (n: number) =>
    `This report has had all its follow-ups (${String(n)}). The managers have been reminded.`,
  withdrawWho: 'Only the person who reported it, or a manager, can withdraw it.',
  orderedBy: (name: string, when: string) => `Ordered by ${name || 'a manager'}, ${when}`,
  arrives: (when: string) => `Arrives ${when}`,
  wasDue: (when: string) => `Was due ${when}`,
  supplier: (name: string) => `From ${name}`,
  orderedAmount: (amount: string) => `Ordered: ${amount}`,
  receivedSoFar: (amount: string) => `Received so far: ${amount}`,
  ordersLater: 'Receiving a delivery comes in a later update; for now, add it with Update.',
  loadFailed: "Couldn't load the report.",
  retry: 'Try again',
} as const;

/** A date key ("2026-11-05", the company's calendar) as "Thu 5 Nov". */
export function dayLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

/** The estimate as typed: "Thu 5 Nov" or "Thu 5 Nov, 14:30". */
export function arrivalLabel(date: string, time: string | undefined): string {
  return time === undefined ? dayLabel(date) : `${dayLabel(date)}, ${time}`;
}

export type RestockBadge =
  | { kind: 'reported'; text: string }
  | { kind: 'ordered'; text: string }
  | { kind: 'overdue'; text: string };

/**
 * The item's restock badge, from the item document alone (no read): "Reported", "Ordered · Thu 5
 * Nov", "Overdue · was due Thu 5 Nov". Null when nothing is open. Overdue is derived here, from
 * `overdueFrom` and the device's clock (D-125).
 */
export function restockBadge(
  item: Pick<ItemDoc, 'procurement'>,
  nowMs: number,
): RestockBadge | null {
  const p = item.procurement;
  if (p.state === 'reported') return { kind: 'reported', text: 'Reported' };
  if (p.state !== 'ordered' || p.expectedArrivalDate === undefined) return null;
  const day = dayLabel(p.expectedArrivalDate);
  return isOverdue(p.overdueFrom?.toMillis(), nowMs)
    ? { kind: 'overdue', text: `Overdue · was due ${day}` }
    : { kind: 'ordered', text: `Ordered · ${day}` };
}

/**
 * The short restock chip of the dashboard's low-stock rows (D-126, owner): "Reported", "On order"
 * or "Overdue", beside "Low" or "Out", from the item document alone. Null when nothing is open.
 */
export function restockChip(
  item: Pick<ItemDoc, 'procurement'>,
  nowMs: number,
): { kind: RestockBadge['kind']; text: 'Reported' | 'On order' | 'Overdue' } | null {
  const badge = restockBadge(item, nowMs);
  if (badge === null) return null;
  const text = { reported: 'Reported', ordered: 'On order', overdue: 'Overdue' } as const;
  return { kind: badge.kind, text: text[badge.kind] };
}

/** Why Follow up is off, in words, or null when it is on. */
export function followUpBlock(
  availability: FollowUpAvailability,
  timeZone: string | null,
): string | null {
  if (availability.ok) return null;
  switch (availability.reason) {
    case 'too_soon':
      return RESTOCK_MESSAGES.availableFrom(formatDateTime(availability.availableAtMs, timeZone));
    case 'none_allowed':
      return RESTOCK_MESSAGES.followUpsOff;
    case 'limit_reached':
      return null;
    case 'not_pending':
      return null;
  }
}

/** A refused restock call, in words; `name` is the item's. */
export function restockErrorText(error: unknown, name: string, timeZone: string | null): string {
  switch (callableErrorCode(error)) {
    case 'REQUEST_ALREADY_OPEN':
      return RESTOCK_MESSAGES.alreadyReported(name);
    case 'FOLLOW_UP_TOO_SOON': {
      const at = (error as { details?: { availableAtMs?: unknown } } | null)?.details
        ?.availableAtMs;
      return typeof at === 'number'
        ? RESTOCK_MESSAGES.availableFrom(formatDateTime(at, timeZone))
        : 'It’s too soon to follow up. Try again later.';
    }
    case 'FOLLOW_UP_LIMIT_REACHED':
      return 'This report has had all its follow-ups.';
    case 'FOLLOW_UPS_OFF':
      return RESTOCK_MESSAGES.followUpsOff;
    case 'REQUEST_NOT_PENDING':
      return 'This report was ordered or closed meanwhile. Reload the page to see it.';
    case 'ITEM_ARCHIVED':
      return `“${name}” was archived meanwhile, so it can’t be reported.`;
    case 'ENTRY_NOT_FOUND':
      return `“${name}” or its report doesn’t exist any more.`;
    case 'INVALID_INPUT':
      return 'The quantity or the note isn’t valid. Fix it and try again.';
    case 'PERMISSION_DENIED':
      return RESTOCK_MESSAGES.withdrawWho;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'ENTITLEMENT_READ_ONLY':
      return READ_ONLY_REFUSAL;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    default:
      // A lost answer, or the server gave up under contention: the same submission is safe again.
      return 'That didn’t go through. Make sure you’re online and try again; it won’t be sent twice.';
  }
}

/** The open report on the item, as the server named it (REQUEST_ALREADY_OPEN's detail). */
export function openReportOf(error: unknown): string | null {
  if (callableErrorCode(error) !== 'REQUEST_ALREADY_OPEN') return null;
  const id = (error as { details?: { purchaseRequestId?: unknown } } | null)?.details
    ?.purchaseRequestId;
  return typeof id === 'string' ? id : null;
}

/** The sheet's prefilled amount (D-125): reorder-up-to minus what's there, when that is above 0. */
export function suggestedQuantity(
  item: Pick<ItemDoc, 'reorderTarget' | 'quantity' | 'precision'>,
): number | null {
  if (item.reorderTarget === undefined) return null;
  const gap = roundToPrecision(
    item.reorderTarget - Math.max(item.quantity, 0),
    item.precision as Precision,
  );
  return gap > 0 ? gap : null;
}
