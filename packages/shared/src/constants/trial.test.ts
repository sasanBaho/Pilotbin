import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  TRIAL_CLAIM_RETENTION_YEARS,
  TRIAL_DAYS,
  trialClaimExpiresAtMs,
  trialDaysLeft,
} from './trial';

const SEED = JSON.parse(
  readFileSync(new URL('../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;

describe('the 30-day trial (D-178 follow-up)', () => {
  it('is 30 days, and the seed every project is configured from says the same', () => {
    expect(TRIAL_DAYS).toBe(30);
    expect(SEED['platformConfig/global']?.['trialDays']).toBe(TRIAL_DAYS);
  });

  it('days left: rounded up, never negative', () => {
    const now = Date.UTC(2026, 10, 11, 12);
    expect(trialDaysLeft(now + TRIAL_DAYS * 86_400_000, now)).toBe(30);
    expect(trialDaysLeft(now + 60_000, now)).toBe(1);
    expect(trialDaysLeft(now, now)).toBe(0);
    expect(trialDaysLeft(now - 86_400_000, now)).toBe(0);
  });
});

describe('trial claims expire 3 years after the last trial (D-188)', () => {
  it('the same UTC date and time, 3 years on', () => {
    expect(TRIAL_CLAIM_RETENTION_YEARS).toBe(3);
    expect(trialClaimExpiresAtMs(Date.UTC(2026, 10, 13, 18, 30, 5, 123))).toBe(
      Date.UTC(2029, 10, 13, 18, 30, 5, 123),
    );
  });

  it('29 February moves to 1 March; a later trial moves the expiry with it', () => {
    expect(trialClaimExpiresAtMs(Date.UTC(2028, 1, 29, 9))).toBe(Date.UTC(2031, 2, 1, 9));
    const first = Date.UTC(2026, 0, 1);
    const later = Date.UTC(2027, 5, 1);
    expect(trialClaimExpiresAtMs(later)).toBeGreaterThan(trialClaimExpiresAtMs(first));
  });
});
