import type { GetEntitlementResult } from '@pilotbin/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../company/api/lifecycle-client', () => ({
  deactivateCompany: vi.fn(),
  reactivateCompany: vi.fn(),
}));

import { LIFECYCLE_MESSAGES } from '../company/lifecycle-messages';
import { CHOOSE_A_PLAN, TrialBanner } from '../company/components/trial-banner';
import { LifecycleSection } from '../settings/components/lifecycle-section';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ended = {
  state: 'ready' as const,
  value: {
    accessMode: 'read_only',
    readOnlyReason: 'trial',
    subscriptionStatus: 'trial_expired',
    trialEndsAt: Date.now() - 1000,
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
};

describe('the ways to the billing page (D-178)', () => {
  it('the trial banner offers "Choose a plan" to managers only', () => {
    const manager = render(
      <TrialBanner
        entitlement={ended}
        role="manager"
        timeZone={null}
        billingHref="/c/billing/?company=x"
      />,
    );
    expect(screen.getByRole('link', { name: CHOOSE_A_PLAN }).getAttribute('href')).toBe(
      '/c/billing/?company=x',
    );
    manager.unmount();
    render(
      <TrialBanner
        entitlement={ended}
        role="employee"
        timeZone={null}
        billingHref="/c/billing/?company=x"
      />,
    );
    expect(screen.queryByRole('link', { name: CHOOSE_A_PLAN })).toBeNull();
  });

  it('deactivating a paid company says billing goes on; an unpaid one doesn’t mention it', () => {
    const paid = render(
      <LifecycleSection companyId={C} name="Harbor" deactivated={false} paid onChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: LIFECYCLE_MESSAGES.deactivate }));
    expect(screen.getByRole('dialog').textContent).toContain(LIFECYCLE_MESSAGES.paidNote);
    paid.unmount();
    render(
      <LifecycleSection companyId={C} name="Harbor" deactivated={false} onChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: LIFECYCLE_MESSAGES.deactivate }));
    expect(screen.getByRole('dialog').textContent).not.toContain(LIFECYCLE_MESSAGES.paidNote);
  });
});
