import { describe, expect, it } from 'vitest';

import {
  chooseSponsor,
  coveredCopy,
  MAX_COVERED_COMPANIES,
  premiumIsLive,
  type PremiumBillingState,
  type SponsorCandidate,
} from './premium-cover';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 16, 12);

const premium = (over: Partial<PremiumBillingState> = {}): PremiumBillingState => ({
  status: 'active',
  planId: 'premium',
  planInterval: 'year',
  currency: 'cad',
  currentPeriodStartMs: NOW - 10 * DAY,
  currentPeriodEndMs: NOW + 355 * DAY,
  cancelAtPeriodEnd: false,
  canceledAtMs: null,
  graceEndsAtMs: null,
  lastPaymentFailureAtMs: null,
  ...over,
});

describe('Premium covers up to 3 companies (D-200)', () => {
  it('Premium is live while active, or past due inside its grace', () => {
    expect(MAX_COVERED_COMPANIES).toBe(2);
    expect(premiumIsLive(premium(), NOW)).toBe(true);
    expect(premiumIsLive(premium({ status: 'past_due', graceEndsAtMs: NOW + DAY }), NOW)).toBe(
      true,
    );
    expect(premiumIsLive(premium({ status: 'past_due', graceEndsAtMs: NOW - 1 }), NOW)).toBe(false);
    expect(premiumIsLive(premium({ status: 'past_due', graceEndsAtMs: null }), NOW)).toBe(false);
    for (const status of ['canceled', 'suspended', 'trialing', 'trial_expired'] as const) {
      expect(premiumIsLive(premium({ status }), NOW), status).toBe(false);
    }
    expect(premiumIsLive(premium({ planId: 'ultra' }), NOW)).toBe(false);
    expect(premiumIsLive(premium({ planId: 'trial', status: 'active' }), NOW)).toBe(false);
  });

  it('the copy follows a Premium sponsor: renewal, grace, cancel at period end', () => {
    expect(coveredCopy(premium(), NOW)).toEqual(premium());
    const failing = premium({
      status: 'past_due',
      graceEndsAtMs: NOW + 7 * DAY,
      lastPaymentFailureAtMs: NOW,
    });
    expect(coveredCopy(failing, NOW)).toEqual(failing);
    expect(coveredCopy(premium({ cancelAtPeriodEnd: true }), NOW).cancelAtPeriodEnd).toBe(true);
  });

  it('cancelled, unpaid or another plan: the copy has ended now (read-only, data kept)', () => {
    const ended = {
      status: 'canceled',
      planId: 'premium',
      cancelAtPeriodEnd: false,
      graceEndsAtMs: null,
      lastPaymentFailureAtMs: null,
    };
    expect(
      coveredCopy(premium({ status: 'canceled', canceledAtMs: NOW - DAY }), NOW),
    ).toMatchObject({ ...ended, currentPeriodEndMs: NOW - DAY, canceledAtMs: NOW - DAY });
    // A downgrade to Ultra applied by Stripe: still active, but no longer Premium.
    expect(coveredCopy(premium({ planId: 'ultra', planInterval: 'month' }), NOW)).toMatchObject({
      ...ended,
      currentPeriodEndMs: NOW,
      planInterval: null,
      currency: null,
    });
    // A cancellation time in the future (never from Stripe) can't push the end later.
    expect(
      coveredCopy(premium({ status: 'canceled', canceledAtMs: NOW + DAY }), NOW).currentPeriodEndMs,
    ).toBe(NOW);
  });

  it('the sponsor: Premium and paid, active, not suspended, not covered, with a place; oldest first', () => {
    const candidate = (over: Partial<SponsorCandidate>): SponsorCandidate => ({
      companyId: 'a'.repeat(32),
      companyStatus: 'active',
      createdAtMs: NOW - 100 * DAY,
      billing: premium(),
      coversCount: 0,
      covered: false,
      ...over,
    });
    const old = candidate({ companyId: 'b'.repeat(32), createdAtMs: NOW - 200 * DAY });
    const young = candidate({ companyId: 'c'.repeat(32), createdAtMs: NOW - 10 * DAY });
    expect(chooseSponsor([young, old], NOW)).toBe(old);
    expect(chooseSponsor([young, { ...old, coversCount: 2 }], NOW)).toBe(young);
    for (const ineligible of [
      candidate({ coversCount: MAX_COVERED_COMPANIES }),
      candidate({ covered: true }),
      candidate({ companyStatus: 'deactivated' }),
      candidate({ companyStatus: 'deletion_pending' }),
      candidate({ billing: premium({ status: 'suspended' }) }),
      candidate({ billing: premium({ planId: 'ultra' }) }),
      candidate({ billing: premium({ status: 'canceled' }) }),
      candidate({ billing: premium({ status: 'past_due', graceEndsAtMs: NOW - 1 }) }),
    ]) {
      expect(chooseSponsor([ineligible], NOW)).toBeNull();
    }
    expect(chooseSponsor([], NOW)).toBeNull();
    // Ties by ID, so the choice is stable.
    const twin = candidate({ companyId: 'd'.repeat(32), createdAtMs: old.createdAtMs });
    expect(chooseSponsor([twin, old], NOW)).toBe(old);
  });
});
