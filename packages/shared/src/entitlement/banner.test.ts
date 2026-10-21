import { describe, expect, it } from 'vitest';

import { showTrialBanner } from './banner';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 20);

describe('showTrialBanner (D-065)', () => {
  it.each([
    [8 * DAY, false],
    [7 * DAY + 1, false],
    [7 * DAY, true],
    [DAY, true],
    [0, true],
  ])('trialing, %d ms left → %s', (left, expected) => {
    expect(
      showTrialBanner(
        { accessMode: 'full', status: 'trialing', trialEndsAtMs: NOW + left },
        NOW,
        7,
      ),
    ).toBe(expected);
  });

  it('always shows while read-only, whatever the dates', () => {
    expect(
      showTrialBanner(
        { accessMode: 'read_only', status: 'trial_expired', trialEndsAtMs: NOW - 30 * DAY },
        NOW,
        7,
      ),
    ).toBe(true);
  });

  it('never for a paid subscription or a blocked company', () => {
    expect(
      showTrialBanner({ accessMode: 'full', status: 'active', trialEndsAtMs: NOW + DAY }, NOW, 7),
    ).toBe(false);
    expect(
      showTrialBanner({ accessMode: 'blocked', status: 'suspended', trialEndsAtMs: NOW }, NOW, 7),
    ).toBe(false);
  });

  it('bannerDays 0 shows only once the trial has ended (then the company is read-only)', () => {
    expect(
      showTrialBanner({ accessMode: 'full', status: 'trialing', trialEndsAtMs: NOW + 1 }, NOW, 0),
    ).toBe(false);
  });
});
