import type { ConfirmRequestDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  answerNotice,
  askedBy,
  itemsToConfirmText,
  memberDueLine,
  mergeRequests,
} from './member-lines';

/** What a member reads of the requests meant for them (D-093, D-109, D-111). */
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const NOW = Date.UTC(2026, 9, 27, 16, 0);
const DAY = 86_400_000;
const TZ = 'America/Toronto';
const request = (fields: Record<string, unknown> = {}) =>
  ({
    message: 'Please confirm quantity. Thanks!',
    scope: { kind: 'items' },
    itemCount: 3,
    remaining: 2,
    status: 'open',
    dueAt: ts(NOW + 2 * DAY),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    createdAt: ts(NOW - DAY),
    updatedAt: ts(NOW - DAY),
    ...fields,
  }) as unknown as ConfirmRequestDoc;

describe('the member lines', () => {
  it('the banner counts items, in words', () => {
    expect(itemsToConfirmText(1)).toBe('1 item to confirm');
    expect(itemsToConfirmText(12)).toBe('12 items to confirm');
  });

  it('one list from both keys: each request once, unreadable ones dropped, soonest due first', () => {
    const later = { id: 'later', request: request({ dueAt: ts(NOW + 5 * DAY) }) };
    const soon = { id: 'soon', request: request({ dueAt: ts(NOW + DAY) }) };
    const sameDueNewer = {
      id: 'newer',
      request: request({ dueAt: ts(NOW + DAY), createdAt: ts(NOW) }),
    };
    expect(mergeRequests([later, null, soon, later, sameDueNewer]).map((e) => e.id)).toEqual([
      'newer',
      'soon',
      'later',
    ]);
    expect(mergeRequests([])).toEqual([]);
  });

  it('due, or Overdue in words (not by colour alone)', () => {
    expect(memberDueLine(request(), NOW, TZ)).toEqual({ overdue: false, text: 'Due Thu 29 Oct' });
    expect(memberDueLine(request({ dueAt: ts(NOW - DAY) }), NOW, TZ)).toEqual({
      overdue: true,
      text: 'Overdue · was due Mon 26 Oct',
    });
  });

  it('who asked, or "a manager"', () => {
    expect(askedBy(request())).toBe('Alice Manager');
    expect(askedBy(request({ createdByName: ' ' }))).toBe('a manager');
  });

  it('after an answer: confirmed, or counted with what it was', () => {
    expect(answerNotice({ previousQuantity: 14, newQuantity: 14, delta: 0 }, 'box', 0)).toBe(
      'Confirmed 14 box.',
    );
    expect(answerNotice({ previousQuantity: 14, newQuantity: 11, delta: -3 }, 'box', 0)).toBe(
      'Counted 11 box (was 14).',
    );
    expect(answerNotice({ previousQuantity: 2.5, newQuantity: 2.75, delta: 0.25 }, 'L', 2)).toBe(
      'Counted 2.75 L (was 2.5).',
    );
  });
});
