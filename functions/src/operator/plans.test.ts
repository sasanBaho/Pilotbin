import { describe, expect, it } from 'vitest';

import {
  dateInZone,
  endOfDayMs,
  MAX_EXTENSION_DAYS,
  planExtend,
  planSuspend,
  planUnsuspend,
  type CompanyState,
  type SubscriptionState,
} from './plans';

const TZ = 'America/Toronto';
const NOW = Date.UTC(2026, 9, 21, 16, 0); // Wed 21 Oct 2026, 12:00 in Toronto (EDT)
const company: CompanyState = { status: 'active', timeZone: TZ };
const trial = (overrides: Partial<SubscriptionState> = {}): SubscriptionState => ({
  status: 'trialing',
  trialEndsAtMs: NOW + 2 * 86_400_000,
  ...overrides,
});

describe('endOfDayMs (company time zone)', () => {
  it('is 23:59:59.999 local time', () => {
    // EST after 1 Nov 2026: UTC-5.
    expect(endOfDayMs('2026-11-30', TZ)).toBe(Date.UTC(2026, 11, 1, 4, 59, 59, 999));
    // EDT: UTC-4.
    expect(endOfDayMs('2026-10-25', TZ)).toBe(Date.UTC(2026, 9, 26, 3, 59, 59, 999));
    expect(endOfDayMs('2026-11-30', 'UTC')).toBe(Date.UTC(2026, 10, 30, 23, 59, 59, 999));
    expect(endOfDayMs('2026-11-30', 'Asia/Kolkata')).toBe(Date.UTC(2026, 10, 30, 18, 29, 59, 999));
  });

  it('handles the day DST ends (25 hours long)', () => {
    expect(endOfDayMs('2026-11-01', TZ)).toBe(Date.UTC(2026, 10, 2, 4, 59, 59, 999));
  });

  it('rejects impossible dates and other shapes', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-11-31', '30-11-2026', '2026-1-1', '']) {
      expect(endOfDayMs(bad, TZ)).toBeNull();
    }
  });

  it('dateInZone gives the local date, shifted by whole days', () => {
    expect(dateInZone(NOW, TZ)).toBe('2026-10-21');
    // 02:00 UTC on 22 Oct is still 21 Oct in Toronto.
    expect(dateInZone(Date.UTC(2026, 9, 22, 2, 0), TZ)).toBe('2026-10-21');
    expect(dateInZone(NOW, TZ, 90)).toBe('2027-01-19');
  });
});

describe('planExtend (D-069 decision 5)', () => {
  it('extends a running trial to the end of that day', () => {
    expect(planExtend(trial(), company, '2026-11-30', NOW)).toEqual({
      kind: 'change',
      action: 'operator.trial_extended',
      after: { status: 'trialing', trialEndsAtMs: endOfDayMs('2026-11-30', TZ) },
    });
  });

  it('reopens an ended trial', () => {
    const plan = planExtend(
      trial({ status: 'trial_expired', trialEndsAtMs: NOW - 1 }),
      company,
      '2026-11-30',
      NOW,
    );
    expect(plan).toMatchObject({ kind: 'change', after: { status: 'trialing' } });
  });

  it('running it twice changes nothing the second time', () => {
    const until = endOfDayMs('2026-11-30', TZ) ?? 0;
    expect(planExtend(trial({ trialEndsAtMs: until }), company, '2026-11-30', NOW)).toMatchObject({
      kind: 'noop',
    });
  });

  it('never shortens', () => {
    const later = endOfDayMs('2026-12-10', TZ) ?? 0;
    expect(planExtend(trial({ trialEndsAtMs: later }), company, '2026-11-30', NOW)).toMatchObject({
      kind: 'refuse',
      message: expect.stringMatching(/never shortens/) as unknown,
    });
  });

  it(`caps at ${String(MAX_EXTENSION_DAYS)} days from today, inclusive`, () => {
    expect(planExtend(trial(), company, dateInZone(NOW, TZ, 90), NOW).kind).toBe('change');
    expect(planExtend(trial(), company, dateInZone(NOW, TZ, 91), NOW)).toMatchObject({
      kind: 'refuse',
      message: expect.stringMatching(/more than 90 days/) as unknown,
    });
  });

  it('refuses a date that already ended, and nonsense dates', () => {
    expect(planExtend(trial(), company, '2026-10-20', NOW).kind).toBe('refuse');
    expect(planExtend(trial(), company, '2026-02-30', NOW).kind).toBe('refuse');
  });

  it.each(['active', 'past_due', 'canceled', 'suspended'] as const)(
    'refuses a %s subscription',
    (status) => {
      expect(planExtend(trial({ status }), company, '2026-11-30', NOW).kind).toBe('refuse');
    },
  );

  it('refuses a company being deleted', () => {
    expect(
      planExtend(trial(), { status: 'deletion_pending', timeZone: TZ }, '2026-11-30', NOW).kind,
    ).toBe('refuse');
  });
});

describe('planSuspend / planUnsuspend (D-069 decision 3)', () => {
  it.each(['trialing', 'trial_expired', 'active', 'past_due', 'canceled'] as const)(
    'suspending a %s company remembers that status',
    (status) => {
      expect(planSuspend(trial({ status }))).toEqual({
        kind: 'change',
        action: 'operator.suspended',
        after: {
          status: 'suspended',
          trialEndsAtMs: trial().trialEndsAtMs,
          suspendedFromStatus: status,
        },
      });
    },
  );

  it('suspending twice changes nothing', () => {
    expect(planSuspend(trial({ status: 'suspended', suspendedFromStatus: 'trialing' })).kind).toBe(
      'noop',
    );
  });

  it('unsuspend restores exactly the saved status and removes it', () => {
    expect(
      planUnsuspend(trial({ status: 'suspended', suspendedFromStatus: 'trial_expired' })),
    ).toEqual({
      kind: 'change',
      action: 'operator.unsuspended',
      after: {
        status: 'trial_expired',
        trialEndsAtMs: trial().trialEndsAtMs,
        suspendedFromStatus: null,
      },
    });
  });

  it('unsuspend of a company that is not suspended changes nothing', () => {
    expect(planUnsuspend(trial()).kind).toBe('noop');
  });

  it('unsuspend refuses a suspension with nothing saved (set by hand)', () => {
    expect(planUnsuspend(trial({ status: 'suspended' })).kind).toBe('refuse');
  });
});
