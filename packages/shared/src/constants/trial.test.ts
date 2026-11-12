import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { TRIAL_DAYS, trialDaysLeft } from './trial';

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
