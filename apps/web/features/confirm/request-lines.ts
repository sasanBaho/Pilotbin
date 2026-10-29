import type { ConfirmRequestDoc, ConfirmRequestItemDoc } from '@pilotbin/shared';

import { formatDateTime, formatShortDate } from '../../lib/format/dates';

/**
 * What the Requests tab shows of a request and its items (D-093, D-109). A request is never
 * closed by time: past its due date an open one is shown as Overdue and stays open.
 */
export type RequestStatus = 'open' | 'overdue' | 'done' | 'cancelled';

export const STATUS_LABELS: Record<RequestStatus, string> = {
  open: 'Open',
  overdue: 'Overdue',
  done: 'Done',
  cancelled: 'Cancelled',
};

export function requestStatus(request: ConfirmRequestDoc, nowMs: number): RequestStatus {
  if (request.status === 'open') return request.dueAt.toMillis() < nowMs ? 'overdue' : 'open';
  return request.status;
}

/** "Due Mon 2 Nov", "Was due Mon 2 Nov", "Done Tue 3 Nov", "Cancelled Tue 3 Nov by Alice". */
export function dueLine(
  request: ConfirmRequestDoc,
  nowMs: number,
  timeZone: string | null,
): string {
  const due = formatShortDate(request.dueAt.toMillis(), timeZone);
  switch (requestStatus(request, nowMs)) {
    case 'open':
      return `Due ${due}`;
    case 'overdue':
      return `Was due ${due}`;
    case 'done':
      return `Done ${formatShortDate((request.doneAt ?? request.updatedAt).toMillis(), timeZone)}`;
    case 'cancelled':
      return `Cancelled ${formatShortDate((request.cancelledAt ?? request.updatedAt).toMillis(), timeZone)}${
        request.cancelledByName ? ` by ${request.cancelledByName}` : ''
      }`;
  }
}

/**
 * "12 answered · 8 remaining" ("not answered" once cancelled). Answered counts every item that
 * left the request by an answer or by being archived (itemCount − remaining).
 */
export function progressLine(request: ConfirmRequestDoc): string {
  const answered = request.itemCount - request.remaining;
  const rest = request.status === 'cancelled' ? 'not answered' : 'remaining';
  return `${String(answered)} answered · ${String(request.remaining)} ${rest}`;
}

/** Names shown on a "To:" line before "+N" (D-111). */
const TO_NAMES_SHOWN = 2;

/**
 * "To: Everyone", or "To: Bob Employee, Erin Lee +3" (D-111). Names come from the member list,
 * removed members included; while it is loading, or for someone not in it, "To: 5 people" (or
 * the names known and "+N" for the rest). A request from before D-111 has no audience: Everyone.
 */
export function audienceLine(
  request: ConfirmRequestDoc,
  names: ReadonlyMap<string, string> | null,
): string {
  const audience = request.audience;
  if (audience === undefined || audience.kind === 'everyone') return 'To: Everyone';
  const count = audience.uids.length;
  const known = audience.uids
    .map((uid) => names?.get(uid))
    .filter((name): name is string => name !== undefined && name !== '');
  if (known.length === 0) return `To: ${count === 1 ? '1 person' : `${String(count)} people`}`;
  const shown = known.slice(0, TO_NAMES_SHOWN);
  const rest = count - shown.length;
  return `To: ${shown.join(', ')}${rest > 0 ? ` +${String(rest)}` : ''}`;
}

export function sentLine(request: ConfirmRequestDoc, timeZone: string | null): string {
  const by = request.createdByName === '' ? 'a manager' : request.createdByName;
  return `Sent by ${by}, ${formatShortDate(request.createdAt.toMillis(), timeZone)}`;
}

const quantity = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 3 });

/**
 * What an answer did (D-121), from its movement: "Confirmed 12 each" when the count matched,
 * "Updated 10 → 12 each" when it changed; then who and when, as on `itemLine`. Without the
 * movement (not read yet, or unreadable), `itemLine`.
 */
export function answerLine(
  item: ConfirmRequestItemDoc,
  movement:
    { previousQuantity: number; newQuantity: number; delta: number; unit: string } | undefined,
  requestCancelled: boolean,
  timeZone: string | null,
): string {
  const plain = itemLine(item, requestCancelled, timeZone);
  if (item.status !== 'answered' || movement === undefined) return plain;
  const what =
    movement.delta === 0
      ? `Confirmed ${quantity.format(movement.newQuantity)} ${movement.unit}`
      : `Updated ${quantity.format(movement.previousQuantity)} → ${quantity.format(movement.newQuantity)} ${movement.unit}`;
  // itemLine is "<amount> · <who, when>": keep who and when after the new words.
  const rest = plain.slice(plain.indexOf(' · '));
  return `${what}${rest}`;
}

/**
 * One item's line: its answer (the quantity after it, who, when), "Waiting", "Not answered" in
 * a cancelled request, or "Archived".
 */
export function itemLine(
  item: ConfirmRequestItemDoc,
  requestCancelled: boolean,
  timeZone: string | null,
): string {
  if (item.status === 'archived') return 'Archived';
  if (item.status === 'open') return requestCancelled ? 'Not answered' : 'Waiting';
  const amount = `${quantity.format(item.answeredQuantity ?? 0)} ${item.unit}`;
  const who =
    item.answeredByName === undefined || item.answeredByName === ''
      ? 'someone'
      : item.answeredByName;
  const when =
    item.answeredAt === undefined
      ? ''
      : `, ${formatDateTime(item.answeredAt.toMillis(), timeZone)}`;
  return `${amount} · ${who}${when}`;
}
