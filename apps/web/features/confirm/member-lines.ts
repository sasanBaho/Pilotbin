import { formatQuantity, type ConfirmRequestDoc } from '@pilotbin/shared';

import { formatShortDate } from '../../lib/format/dates';

/** What a member sees of the requests meant for them (D-093, D-109, D-111). */
export interface RequestEntry {
  id: string;
  request: ConfirmRequestDoc;
}

/** "3 items to confirm", "1 item to confirm". */
export function itemsToConfirmText(count: number): string {
  return `${String(count)} ${count === 1 ? 'item' : 'items'} to confirm`;
}

/**
 * One list from the two keys' answers: unreadable ones dropped, each request once (by its ID),
 * soonest due first (then newest sent).
 */
export function mergeRequests(entries: ReadonlyArray<RequestEntry | null>): RequestEntry[] {
  const byId = new Map<string, RequestEntry>();
  for (const entry of entries) if (entry !== null) byId.set(entry.id, entry);
  return [...byId.values()].sort(
    (a, b) =>
      a.request.dueAt.toMillis() - b.request.dueAt.toMillis() ||
      b.request.createdAt.toMillis() - a.request.createdAt.toMillis(),
  );
}

/** "Due Tue 3 Nov", or "Overdue · was due Tue 3 Nov": said in words, not by colour alone. */
export function memberDueLine(
  request: ConfirmRequestDoc,
  nowMs: number,
  timeZone: string | null,
): { overdue: boolean; text: string } {
  const due = formatShortDate(request.dueAt.toMillis(), timeZone);
  return request.dueAt.toMillis() < nowMs
    ? { overdue: true, text: `Overdue · was due ${due}` }
    : { overdue: false, text: `Due ${due}` };
}

/** Who asked: the manager's name as sent, or "a manager". */
export function askedBy(request: ConfirmRequestDoc): string {
  return request.createdByName.trim() === '' ? 'a manager' : request.createdByName;
}

/**
 * After a save that answered a request: "Confirmed 14 box." when the quantity stayed, else
 * "Counted 11 box (was 14)." (D-109's History words, as a sentence).
 */
export function answerNotice(
  result: { previousQuantity: number; newQuantity: number; delta: number },
  unit: string,
  precision: number,
): string {
  const now = formatQuantity(result.newQuantity, precision);
  if (result.delta === 0) return `Confirmed ${now} ${unit}.`;
  return `Counted ${now} ${unit} (was ${formatQuantity(result.previousQuantity, precision)}).`;
}
