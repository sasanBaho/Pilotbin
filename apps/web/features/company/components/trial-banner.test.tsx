import type { GetEntitlementResult } from '@pilotbin/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TrialBanner } from './trial-banner';

const DAY = 86_400_000;
// Friday 18 Dec 2026, 17:00 in Toronto.
const END = Date.UTC(2026, 11, 18, 22);

const trialing = (trialEndsAt: number) => ({
  state: 'ready' as const,
  value: {
    accessMode: 'full',
    readOnlyReason: null,
    subscriptionStatus: 'trialing',
    trialEndsAt,
    showTrialBanner: true,
  } satisfies GetEntitlementResult,
});

const text = (nowMs: number) => {
  render(
    <TrialBanner
      entitlement={trialing(END)}
      role="employee"
      timeZone="America/Toronto"
      nowMs={nowMs}
    />,
  );
  return screen.getByRole('status').textContent;
};

afterEach(cleanup);

describe('the trial banner (owner, 2026-11-18)', () => {
  it('a new trial: the full weekday and the days left', () => {
    expect(text(END - 30 * DAY)).toBe('Free trial · Your trial ends Friday 18 Dec · 30 days left.');
  });

  it('"Free trial" in the theme’s orange, as the Billing page’s Trial badge (owner, 2026-11-18)', () => {
    text(END - 30 * DAY);
    expect(screen.getByText('Free trial').className).toMatch(/\btext-attention-tint-fg\b/);
  });

  it('part-way: days rounded up', () => {
    expect(text(END - 23.5 * DAY)).toBe(
      'Free trial · Your trial ends Friday 18 Dec · 24 days left.',
    );
  });

  it('its last day says "1 day left"', () => {
    expect(text(END - 3_600_000)).toBe('Free trial · Your trial ends Friday 18 Dec · 1 day left.');
  });

  it('the date is the company time zone’s', () => {
    // 02:00 UTC on 19 Dec is still Friday 18 Dec in Toronto.
    render(
      <TrialBanner
        entitlement={trialing(Date.UTC(2026, 11, 19, 2))}
        role="employee"
        timeZone="America/Toronto"
        nowMs={END - 10 * DAY}
      />,
    );
    expect(screen.getByRole('status').textContent).toMatch(/ends Friday 18 Dec/);
  });
});
