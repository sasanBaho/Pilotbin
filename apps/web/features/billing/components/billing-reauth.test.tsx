import type { GetBillingPlansResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanyContext } from '../../company/company-context';

/**
 * The billing page with the app's real re-sign-in prompt (D-064; D-178 follow-up, item 4): only
 * Firebase's own sign-in calls and the billing callables are mocks. When Checkout or the portal
 * answers RECENT_SIGN_IN_REQUIRED, the prompt opens, then the action is retried; it never says
 * "We couldn't open Stripe", and a later stale sign-in opens the prompt again.
 */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DAY = 86_400_000;
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });

const state = vi.hoisted(() => ({
  sub: ((): unknown => undefined)(),
  checkout: vi.fn(),
  portal: vi.fn(),
  go: vi.fn(),
  reauth: vi.fn(),
  refreshed: 0,
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'alice' }, emailVerified: true }),
}));
vi.mock('../../auth/api/auth-client', () => ({
  signInMethods: () => ({ password: true, google: false }),
  reauthenticateWithPassword: state.reauth,
  reauthenticateWithGoogle: vi.fn(),
  refreshIdToken: () => {
    state.refreshed += 1;
    return Promise.resolve();
  },
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbor', timeZone: 'America/Toronto' }),
}));
vi.mock('../../members/queries/use-invites', () => ({ useUsage: () => null }));
vi.mock('../queries/use-subscription', () => ({ useSubscription: () => state.sub }));
vi.mock('../api/billing-client', () => ({
  getBillingPlans: () => Promise.resolve(PLANS),
  createCheckoutSession: state.checkout,
  createPortalSession: state.portal,
  goToStripe: state.go,
}));

import { BILLING_MESSAGES as M } from '../billing-text';
import { BillingView } from './billing-view';

const PLANS: GetBillingPlansResult = {
  checkoutEnabled: true,
  lockedCurrency: null,
  currency: 'cad',
  plans: [
    {
      planId: 'starter',
      name: 'Starter',
      maxItems: 200,
      maxMembers: 3,
      prices: { usd: { month: 2900, year: 28800 }, cad: { month: 2900, year: 28800 } },
    },
  ],
};
const subscription = (over: Record<string, unknown> = {}) => ({
  state: 'ready',
  subscription: {
    status: 'trialing',
    trialStartedAt: ts(Date.now() - DAY),
    trialEndsAt: ts(Date.now() + 20 * DAY),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
    ...over,
  },
});
/** What the callable SDK throws for our stable code. */
const recentSignInRequired = () => new Error('RECENT_SIGN_IN_REQUIRED');

async function show() {
  render(
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <BillingView />
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await Promise.resolve();
  });
  await settle();
}
async function confirmSignIn() {
  expect(screen.getByText(M.reauthReason)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
  await press('Confirm');
}

beforeEach(() => {
  state.sub = subscription();
  state.checkout.mockReset();
  state.portal.mockReset();
  state.go.mockReset();
  state.reauth.mockReset();
  state.reauth.mockResolvedValue(undefined);
  state.refreshed = 0;
});

describe('the billing page asks to confirm the sign-in (item 4)', () => {
  it('Checkout: the prompt, a fresh token, then Checkout again; never "couldn’t open Stripe"', async () => {
    state.checkout
      .mockRejectedValueOnce(recentSignInRequired())
      .mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1', currency: 'cad' });
    await show();
    await press('Subscribe to Starter');
    await confirmSignIn();
    expect(state.refreshed).toBe(1);
    expect(state.checkout).toHaveBeenCalledTimes(2);
    expect(state.go).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1');
    expect(screen.queryByText(M.failed)).toBeNull();
  });

  it('the portal: the same; and a later stale sign-in opens the prompt again', async () => {
    state.sub = subscription({ status: 'active', provider: 'stripe', planId: 'starter' });
    state.portal
      .mockRejectedValueOnce(recentSignInRequired())
      .mockResolvedValueOnce({ url: 'https://billing.stripe.com/p/session/1' })
      .mockRejectedValueOnce(recentSignInRequired())
      .mockResolvedValueOnce({ url: 'https://billing.stripe.com/p/session/2' });
    await show();
    await press(M.manage);
    await confirmSignIn();
    expect(state.go).toHaveBeenLastCalledWith('https://billing.stripe.com/p/session/1');
    // Back from Stripe later: the browser shows the page again from its cache.
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      await Promise.resolve();
    });
    await press(M.manage);
    await confirmSignIn();
    expect(state.go).toHaveBeenLastCalledWith('https://billing.stripe.com/p/session/2');
    expect(state.reauth).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(M.failed)).toBeNull();
  });

  it('still refused after confirming: says so, not "couldn’t open Stripe"', async () => {
    state.checkout.mockRejectedValue(recentSignInRequired());
    await show();
    await press('Subscribe to Starter');
    await confirmSignIn();
    expect(screen.getByText(M.stillNotConfirmed)).toBeTruthy();
    expect(screen.queryByText(M.failed)).toBeNull();
  });

  it('closing the prompt: nothing opens, no error', async () => {
    state.checkout.mockRejectedValue(recentSignInRequired());
    await show();
    await press('Subscribe to Starter');
    await press('Cancel');
    expect(state.go).not.toHaveBeenCalled();
    expect(screen.queryByText(M.failed)).toBeNull();
  });
});
