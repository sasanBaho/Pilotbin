import { describe, expect, it } from 'vitest';

import { PURCHASE_REQUEST_STATUSES } from '../schemas/purchase-requests';
import {
  ARRIVAL_MAX_DAYS_AHEAD,
  arrivalDateProblem,
  DAY_MS,
  followUpAvailability,
  isOverdue,
  nextRequestStatus,
  overdueFromMs,
  RESTOCK_ACTIONS,
  transitionRefusal,
  type FollowUpState,
} from './restock';

const TORONTO = 'America/Toronto';

describe('the status machine (D-125)', () => {
  /** Every (status, action) pair: the status it leads to, or null (refused). */
  const EXPECTED: Record<string, Record<string, string | null>> = {
    pending: {
      follow_up: 'pending',
      withdraw: 'cancelled',
      reject: 'rejected',
      order: 'ordered',
      archive_item: 'cancelled',
      change_arrival: null,
      receive_partial: null,
      receive_complete: null,
      cancel_order: null,
    },
    ordered: {
      follow_up: null,
      withdraw: null,
      reject: null,
      order: null,
      archive_item: null,
      change_arrival: 'ordered',
      receive_partial: 'ordered',
      receive_complete: 'received',
      cancel_order: 'cancelled',
    },
  };

  it.each(
    PURCHASE_REQUEST_STATUSES.flatMap((status) =>
      RESTOCK_ACTIONS.map((action) => [status, action] as const),
    ),
  )('%s + %s', (status, action) => {
    // A closed request (received, rejected, cancelled) is final: every action is refused.
    expect(nextRequestStatus(status, action)).toBe(EXPECTED[status]?.[action] ?? null);
  });

  it('a refusal names the status the action needed', () => {
    expect(transitionRefusal('follow_up')).toBe('REQUEST_NOT_PENDING');
    expect(transitionRefusal('withdraw')).toBe('REQUEST_NOT_PENDING');
    expect(transitionRefusal('reject')).toBe('REQUEST_NOT_PENDING');
    expect(transitionRefusal('order')).toBe('REQUEST_NOT_PENDING');
    expect(transitionRefusal('receive_partial')).toBe('REQUEST_NOT_ORDERED');
    expect(transitionRefusal('cancel_order')).toBe('REQUEST_NOT_ORDERED');
  });
});

describe('followUpAvailability (FR-LOW-03 as amended by D-125)', () => {
  const reportedAt = Date.UTC(2026, 9, 29, 18, 5); // Thu 29 Oct, 14:05 in Toronto
  const settings = { minDaysBeforeFirst: 1, minDaysBetween: 2, maxPerRequest: 3 };
  const pending = (patch: Partial<FollowUpState> = {}): FollowUpState => ({
    status: 'pending',
    createdAtMs: reportedAt,
    followUpCount: 0,
    lastFollowUpAtMs: null,
    ...patch,
  });

  it('the first: from exactly minDaysBeforeFirst 24-hour periods after the report', () => {
    expect(followUpAvailability(pending(), settings, reportedAt + DAY_MS - 1)).toEqual({
      ok: false,
      reason: 'too_soon',
      availableAtMs: reportedAt + DAY_MS,
    });
    expect(followUpAvailability(pending(), settings, reportedAt + DAY_MS)).toEqual({
      ok: true,
      followUpNumber: 1,
    });
  });

  it('later ones: minDaysBetween after the last follow-up, whoever sent it', () => {
    const last = reportedAt + 5 * DAY_MS;
    const state = pending({ followUpCount: 1, lastFollowUpAtMs: last });
    expect(followUpAvailability(state, settings, last + 2 * DAY_MS - 1)).toEqual({
      ok: false,
      reason: 'too_soon',
      availableAtMs: last + 2 * DAY_MS,
    });
    expect(followUpAvailability(state, settings, last + 2 * DAY_MS)).toEqual({
      ok: true,
      followUpNumber: 2,
    });
  });

  it('at most maxPerRequest; 0 turns follow-ups off', () => {
    const late = reportedAt + 100 * DAY_MS;
    const used = pending({ followUpCount: 3, lastFollowUpAtMs: reportedAt + DAY_MS });
    expect(followUpAvailability(used, settings, late)).toEqual({
      ok: false,
      reason: 'limit_reached',
    });
    // Lowering the limit below what was sent applies at once.
    expect(followUpAvailability(used, { ...settings, maxPerRequest: 2 }, late)).toMatchObject({
      reason: 'limit_reached',
    });
    expect(followUpAvailability(pending(), { ...settings, maxPerRequest: 0 }, late)).toEqual({
      ok: false,
      reason: 'none_allowed',
    });
  });

  it('only while pending', () => {
    for (const status of ['ordered', 'received', 'rejected', 'cancelled'] as const) {
      expect(followUpAvailability(pending({ status }), settings, reportedAt + 9 * DAY_MS)).toEqual({
        ok: false,
        reason: 'not_pending',
      });
    }
  });

  it('whole days are 24-hour periods, not calendar days: 23:59 is not followed up at 00:00', () => {
    const lateEvening = Date.UTC(2026, 9, 30, 3, 59); // 23:59 Thu in Toronto
    const midnight = lateEvening + 60_000;
    expect(
      followUpAvailability(pending({ createdAtMs: lateEvening }), settings, midnight),
    ).toMatchObject({ ok: false, reason: 'too_soon' });
  });
});

describe('overdueFromMs (FR-PUR-05)', () => {
  it('a date alone: overdue from the start of the next day in the zone', () => {
    // "Arrives Thu 5 Nov" is overdue from Fri 6 Nov 00:00 in Toronto (EST, UTC−5).
    expect(overdueFromMs('2026-11-05', undefined, TORONTO)).toBe(Date.UTC(2026, 10, 6, 5));
    expect(overdueFromMs('2026-11-05', undefined, 'Asia/Tokyo')).toBe(Date.UTC(2026, 10, 5, 15));
  });

  it('with a time: from that time on that date', () => {
    expect(overdueFromMs('2026-11-05', '14:30', TORONTO)).toBe(Date.UTC(2026, 10, 5, 19, 30));
  });

  it('across daylight-saving changes', () => {
    // Sat 31 Oct ends at Sun 1 Nov 00:00 EDT (UTC−4), before the clocks go back that night.
    expect(overdueFromMs('2026-10-31', undefined, TORONTO)).toBe(Date.UTC(2026, 10, 1, 4));
    // Sun 1 Nov is 25 hours long: it ends at Mon 2 Nov 00:00 EST (UTC−5).
    expect(overdueFromMs('2026-11-01', undefined, TORONTO)).toBe(Date.UTC(2026, 10, 2, 5));
    // A skipped time counts from the change (Sun 8 Mar 2026, 02:00 → 03:00).
    expect(overdueFromMs('2026-03-08', '02:30', TORONTO)).toBe(Date.UTC(2026, 2, 8, 7));
  });

  it('isOverdue: from that moment on, never before; nothing without one', () => {
    const from = overdueFromMs('2026-11-05', undefined, TORONTO);
    expect(isOverdue(from, from - 1)).toBe(false);
    expect(isOverdue(from, from)).toBe(true);
    expect(isOverdue(undefined, from)).toBe(false);
  });
});

describe('arrivalDateProblem (D-125, question 9)', () => {
  // 22:30 on Thu 29 Oct in Toronto is already Fri 30 Oct in UTC.
  const now = Date.UTC(2026, 9, 30, 2, 30);

  it('from today in the company zone, up to 365 days ahead', () => {
    expect(arrivalDateProblem('2026-10-29', now, TORONTO)).toBeNull();
    expect(arrivalDateProblem('2026-10-28', now, TORONTO)).toBe('past');
    expect(ARRIVAL_MAX_DAYS_AHEAD).toBe(365);
    expect(arrivalDateProblem('2027-10-29', now, TORONTO)).toBeNull();
    expect(arrivalDateProblem('2027-10-30', now, TORONTO)).toBe('too_far');
  });

  it('"today" is the company’s, not UTC’s', () => {
    expect(arrivalDateProblem('2026-10-29', now, 'UTC')).toBe('past');
  });
});
