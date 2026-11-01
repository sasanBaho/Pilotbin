import {
  isOverdue,
  RESTOCK_NOTE_MAX,
  type FollowUpAvailability,
  type ItemDoc,
  type PurchaseRequestHistoryDoc,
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
  loadFailed: "Couldn't load the report.",
  retry: 'Try again',
} as const;

/**
 * Items → Restock and the order screens (slice 4, D-128): the same family, under the same rule
 * (the naming test reads these too).
 */
export const ORDER_MESSAGES = {
  page: 'Restock',
  intro: 'Low-stock reports, orders on the way, and what was received.',
  tabs: { reported: 'Reported', 'on-order': 'On order', closed: 'Closed' },
  overdueCount: (n: number) => `${String(n)} overdue`,
  empty: {
    reported: 'No low-stock reports right now.',
    'on-order': 'Nothing is on order.',
    closed: 'Nothing has closed yet.',
  },
  listFailed: "We couldn't load this list. Make sure you're online and try again.",
  moreFailed: "We couldn't load more. Try again.",
  loadMore: 'Load more',
  managersOrder: 'Managers mark reports as ordered.',
  select: 'Select to order',
  doneSelecting: 'Done',
  selected: (n: number) => `${String(n)} selected`,
  selectMax: (n: number) => `You can order up to ${String(n)} at once.`,
  markOrdered: 'Mark as ordered',
  dontOrder: 'Don’t order',
  receive: 'Receive delivery',
  changeArrival: 'Change arrival date',
  cancelOrder: 'Cancel order',
  // Mark as ordered.
  orderTitle: (n: number, name: string) =>
    n === 1 ? `Mark as ordered: “${name}”` : `Mark ${String(n)} items as ordered`,
  arrivalDate: 'Expected arrival date',
  arrivalHint: 'From today up to a year ahead.',
  arrivalMissing: 'Choose the arrival date.',
  arrivalPast: 'The arrival date can’t be in the past.',
  arrivalTooFar: 'Choose a date within a year from today.',
  supplier: 'Supplier (optional)',
  noSupplier: 'No supplier',
  orderedAmount: (name: string) => `How many of “${name}” (optional)`,
  orderSaving: 'Saving…',
  ordered: (n: number) =>
    n === 1 ? 'Marked as ordered.' : `Marked ${String(n)} items as ordered.`,
  staleSelection:
    'Some of these were ordered or closed meanwhile, so nothing was saved. The list is up to date now.',
  // Don't order and Cancel order.
  dontOrderTitle: (name: string) => `Don’t order “${name}”?`,
  dontOrderIntro: 'The report closes. The person who reported it sees your reason.',
  reason: 'Reason',
  reasonOptional: 'Reason (optional)',
  reasonMissing: 'Say why it won’t be ordered.',
  notOrdered: 'Closed without ordering.',
  cancelTitle: (name: string) => `Cancel the order for “${name}”?`,
  cancelIntro: 'The order closes. What has arrived so far stays in stock.',
  keepOrder: 'Keep the order',
  cancelled: 'Order cancelled.',
  // Change arrival date.
  arrivalTitle: (name: string) => `Change arrival date: “${name}”`,
  changesLeft: (n: number) =>
    n === 1 ? 'This date can change once more.' : `This date can change ${String(n)} more times.`,
  arrivalChanged: 'Arrival date changed.',
  arrivalSame: 'That was already the arrival date.',
  arrivalLimit: 'This order’s arrival date has changed 10 times, the most allowed.',
  // Receive delivery.
  receiveTitle: (name: string) => `Receive delivery: “${name}”`,
  received: 'Quantity received',
  complete: 'Is the order complete?',
  completeYes: 'Yes, everything has arrived',
  completeNo: 'No, more is coming',
  lastReceipt: 'This is the 20th delivery for this order, so it closes the order.',
  zeroCloses: 'Nothing more is coming? Enter 0 and choose Yes to close the order.',
  zeroNeedsYes: 'With 0, choose Yes: it closes the order without adding stock.',
  zeroFirst: 'Enter what arrived, above 0.',
  final: 'A delivery can’t be corrected afterwards, so make sure the quantity is right.',
  saveDelivery: 'Save delivery',
  receivedPart: (amount: string) => `Received ${amount}. More is coming.`,
  receivedAll: (amount: string) => `Received ${amount}. The order is complete.`,
  closedEmpty: 'The order is closed.',
  goneMeanwhile:
    'This order was completed or cancelled meanwhile, so the delivery wasn’t recorded.',
  asStock: 'Add it to stock instead',
  saveOrdinary: 'Save again to record it as an ordinary change.',
  addedInstead: (amount: string) => `Added ${amount} to stock.`,
  // The Update dialog (FR-PUR-04): asked before saving, nothing preselected.
  arriving: 'Is this the order arriving?',
  arrivingNo: 'No, an ordinary change',
  arrivingYes: 'Yes, record it as the delivery',
  arrivingPick: 'Choose whether this is the order arriving.',
  onOrderSince: (when: string) => `This item is on order (arrives ${when}).`,
  stillAsked: (who: string) => `A delivery doesn’t answer ${who}; that stays open.`,
  // The lists' lines.
  orderedWith: (others: number) =>
    others === 1 ? 'Ordered with 1 other item' : `Ordered with ${String(others)} other items`,
  receivedOf: (got: string, of: string) => `${got} of ${of} received`,
  closedLine: {
    received: (when: string) => `Received ${when}`,
    rejected: (when: string) => `Not ordered, ${when}`,
    withdrawn: (when: string) => `Withdrawn, ${when}`,
    cancelled: (when: string) => `Cancelled, ${when}`,
    item_archived: (when: string) => `Cancelled when the item was archived, ${when}`,
  },
  by: (name: string) => `by ${name || 'a member'}`,
  // Items' header link and the bell (D-128).
  link: 'Restock',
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
/** "Thu 5 Nov": the date only (D-137); an older order's stored time is never shown. */
export function arrivalLabel(date: string): string {
  return dayLabel(date);
}

/**
 * The restock steps in an item's History (D-137), after the person's name, in Restock's own words
 * (never "request", "confirm" or "check"). Built from the step alone: its type, quantity and
 * date. A step never holds a note, and none is ever shown.
 */
export const RESTOCK_STEP_MESSAGES = {
  reported: 'reported low stock',
  reportedAsking: (amount: string) => `reported low stock, asking for ${amount}`,
  followedUp: 'followed up',
  ordered: (date: string) => `marked it as ordered, arriving ${date}`,
  orderedAmount: (amount: string, date: string) =>
    `marked it as ordered (${amount}), arriving ${date}`,
  arrivalChanged: (date: string) => `changed the arrival date to ${date}`,
  receivedPartial: (amount: string) => `received ${amount}; more is coming`,
  receivedComplete: (amount: string) => `received ${amount}; the order is complete`,
  closedEmpty: 'closed the order: nothing more is coming',
  notOrdered: 'decided not to order it',
  withdrawn: 'withdrew the low-stock report',
  cancelledOrder: 'cancelled the order',
  cancelledReport: 'cancelled the low-stock report',
  itemArchived: 'closed the low-stock report when the item was archived',
} as const;

export function restockStepText(
  step: Pick<PurchaseRequestHistoryDoc, 'type' | 'quantity' | 'expectedArrivalDate' | 'fromStatus'>,
  amount: (quantity: number) => string,
): string {
  const m = RESTOCK_STEP_MESSAGES;
  const q = step.quantity;
  // The date only (D-137): a step's stored time is never shown.
  const date = step.expectedArrivalDate === undefined ? '' : arrivalLabel(step.expectedArrivalDate);
  switch (step.type) {
    case 'reported':
      return q === undefined ? m.reported : m.reportedAsking(amount(q));
    case 'follow_up':
      return m.followedUp;
    case 'ordered':
      return q === undefined ? m.ordered(date) : m.orderedAmount(amount(q), date);
    case 'arrival_changed':
      return m.arrivalChanged(date);
    case 'received_partial':
      return m.receivedPartial(amount(q ?? 0));
    case 'received_complete':
      return q === undefined || q === 0 ? m.closedEmpty : m.receivedComplete(amount(q));
    case 'rejected':
      return m.notOrdered;
    case 'withdrawn':
      return m.withdrawn;
    case 'cancelled':
      return step.fromStatus === 'ordered' ? m.cancelledOrder : m.cancelledReport;
    case 'item_archived':
      return m.itemArchived;
  }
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

/**
 * A refused restock call, in words; `name` is the item's. `denied` is what PERMISSION_DENIED
 * means where it was refused (withdraw by default; the order actions are managers').
 */
export function restockErrorText(
  error: unknown,
  name: string,
  timeZone: string | null,
  denied: string = RESTOCK_MESSAGES.withdrawWho,
): string {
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
    case 'REQUEST_NOT_ORDERED':
      return 'This order was received or cancelled meanwhile. Reload the page to see it.';
    case 'QUANTITY_CHANGED':
      return `The stock of “${name}” changed meanwhile. Look at the new quantity and try again.`;
    case 'ITEM_ON_ORDER':
      return 'This item is on order. Receive or cancel the order first.';
    case 'DELIVERY_NOT_CORRECTABLE':
      return 'Deliveries can’t be corrected; use Update to fix the quantity.';
    case 'ARRIVAL_DATE_INVALID':
      return 'Choose an arrival date from today up to a year ahead.';
    case 'ARRIVAL_CHANGE_LIMIT_REACHED':
      return ORDER_MESSAGES.arrivalLimit;
    case 'RECEIPT_LIMIT_REACHED':
      return 'This is the order’s 20th delivery, so it must complete or close the order.';
    case 'ENTRY_ARCHIVED':
      return 'That supplier was archived meanwhile. Choose another, or none.';
    case 'ITEM_ARCHIVED':
      return `“${name}” was archived meanwhile, so it can’t be reported.`;
    case 'ENTRY_NOT_FOUND':
      return `“${name}” or its report doesn’t exist any more.`;
    case 'INVALID_INPUT':
      return 'Something entered isn’t valid. Fix it and try again.';
    case 'PERMISSION_DENIED':
      return denied;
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

/** PERMISSION_DENIED on an order action: only managers order, decide and cancel. */
export const MANAGERS_ONLY = 'Only managers can do this.';

/** Why an arrival date can't be used, in words, or null. */
export function arrivalProblemText(problem: 'past' | 'too_far' | null): string | null {
  if (problem === 'past') return ORDER_MESSAGES.arrivalPast;
  if (problem === 'too_far') return ORDER_MESSAGES.arrivalTooFar;
  return null;
}
