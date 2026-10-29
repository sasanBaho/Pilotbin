import type { FollowUpSettings } from '../schemas/documents';
import type { PurchaseRequestStatus } from '../schemas/purchase-requests';
import { addDays, zonedDayKey, zonedDayStart, zonedWallTime } from '../time/zoned';

/**
 * Restock's pure rules (Phase 6, D-125), shared by the callables and the screens: the status
 * machine, the follow-up throttle, and when an order becomes overdue. The server is the
 * authority; the screens use the same functions to show what is allowed and from when.
 */

// Status machine ----------------------------------------------------------------------------------

export const RESTOCK_ACTIONS = [
  'follow_up',
  'withdraw',
  'reject',
  'order',
  'change_arrival',
  'receive_partial',
  'receive_complete',
  'cancel_order',
  'archive_item',
] as const;
export type RestockAction = (typeof RESTOCK_ACTIONS)[number];

/** Each action is allowed from exactly one status; a closed request is final. */
const TRANSITIONS: Record<
  RestockAction,
  { from: PurchaseRequestStatus; to: PurchaseRequestStatus }
> = {
  follow_up: { from: 'pending', to: 'pending' },
  withdraw: { from: 'pending', to: 'cancelled' },
  reject: { from: 'pending', to: 'rejected' },
  order: { from: 'pending', to: 'ordered' },
  archive_item: { from: 'pending', to: 'cancelled' },
  change_arrival: { from: 'ordered', to: 'ordered' },
  receive_partial: { from: 'ordered', to: 'ordered' },
  receive_complete: { from: 'ordered', to: 'received' },
  cancel_order: { from: 'ordered', to: 'cancelled' },
};

/** The status an action leads to, or null when it isn't allowed from `status`. */
export function nextRequestStatus(
  status: PurchaseRequestStatus,
  action: RestockAction,
): PurchaseRequestStatus | null {
  const transition = TRANSITIONS[action];
  return transition.from === status ? transition.to : null;
}

/** The code a refused transition gets: the status the action needed. */
export function transitionRefusal(
  action: RestockAction,
): 'REQUEST_NOT_PENDING' | 'REQUEST_NOT_ORDERED' {
  return TRANSITIONS[action].from === 'pending' ? 'REQUEST_NOT_PENDING' : 'REQUEST_NOT_ORDERED';
}

// Follow-ups --------------------------------------------------------------------------------------

export const DAY_MS = 86_400_000;

/** What the throttle reads of a request: status, when it was reported, and its follow-ups. */
export interface FollowUpState {
  status: PurchaseRequestStatus;
  createdAtMs: number;
  followUpCount: number;
  lastFollowUpAtMs: number | null;
}

export type FollowUpAvailability =
  | { ok: true; followUpNumber: number }
  | { ok: false; reason: 'not_pending' | 'none_allowed' | 'limit_reached' }
  | { ok: false; reason: 'too_soon'; availableAtMs: number };

/**
 * Whether anyone may follow up now (FR-LOW-03 as amended by D-125: any active member; the limits
 * are shared by the report). Days are whole 24-hour periods: the first after
 * `minDaysBeforeFirst` from the report, each later one after `minDaysBetween` from the last
 * follow-up by anyone; at most `maxPerRequest` (0 turns them off).
 */
export function followUpAvailability(
  request: FollowUpState,
  settings: FollowUpSettings,
  nowMs: number,
): FollowUpAvailability {
  if (request.status !== 'pending') return { ok: false, reason: 'not_pending' };
  if (settings.maxPerRequest === 0) return { ok: false, reason: 'none_allowed' };
  if (request.followUpCount >= settings.maxPerRequest)
    return { ok: false, reason: 'limit_reached' };
  const availableAtMs =
    request.lastFollowUpAtMs === null
      ? request.createdAtMs + settings.minDaysBeforeFirst * DAY_MS
      : request.lastFollowUpAtMs + settings.minDaysBetween * DAY_MS;
  if (nowMs < availableAtMs) return { ok: false, reason: 'too_soon', availableAtMs };
  return { ok: true, followUpNumber: request.followUpCount + 1 };
}

/** The refusal code for each reason a follow-up isn't available. */
export const FOLLOW_UP_REFUSALS = {
  not_pending: 'REQUEST_NOT_PENDING',
  none_allowed: 'FOLLOW_UPS_OFF',
  limit_reached: 'FOLLOW_UP_LIMIT_REACHED',
  too_soon: 'FOLLOW_UP_TOO_SOON',
} as const;

// Arrival and overdue -----------------------------------------------------------------------------

/** How far ahead an arrival date may be (D-125, question 9). */
export const ARRIVAL_MAX_DAYS_AHEAD = 365;

/**
 * When an order becomes overdue (FR-PUR-05): at the typed time on that date, or without a time
 * at the end of that date (the next day's start), in the company's zone. Computed once, when the
 * date is set or changed; a later change of the company's zone doesn't move it.
 */
export function overdueFromMs(date: string, time: string | undefined, timeZone: string): number {
  return time === undefined
    ? zonedDayStart(addDays(date, 1), timeZone)
    : zonedWallTime(date, time, timeZone);
}

/** Why an arrival date can't be used: before today, or more than 365 days ahead (company zone). */
export function arrivalDateProblem(
  date: string,
  nowMs: number,
  timeZone: string,
): 'past' | 'too_far' | null {
  const today = zonedDayKey(nowMs, timeZone);
  if (date < today) return 'past';
  if (date > addDays(today, ARRIVAL_MAX_DAYS_AHEAD)) return 'too_far';
  return null;
}

/** Overdue is derived at read time, never written: ordered, and its moment has come. */
export function isOverdue(overdueFromAtMs: number | undefined, nowMs: number): boolean {
  return overdueFromAtMs !== undefined && overdueFromAtMs <= nowMs;
}
