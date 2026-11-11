import type { GetBillingPlansResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const DAY = 86_400_000;
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 });

interface TestState {
  search: URLSearchParams;
  sub: unknown;
  plans: () => Promise<GetBillingPlansResult>;
  checkout: ReturnType<typeof vi.fn>;
  portal: ReturnType<typeof vi.fn>;
  go: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  search: new URLSearchParams(),
  sub: undefined,
  plans: () => Promise.reject(new Error('unset')),
  checkout: vi.fn(),
  portal: vi.fn(),
  go: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'alice' }, emailVerified: true }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbor', timeZone: 'America/Toronto' }),
}));
vi.mock('../../members/recent-sign-in', () => ({
  // The re-authentication flow has its own tests; here every action just runs.
  ReauthCancelled: class extends Error {},
  useRecentSignIn: () => ({ run: (action: () => Promise<unknown>) => action(), dialog: null }),
}));
vi.mock('../queries/use-subscription', () => ({
  useSubscription: () => state.sub,
}));
vi.mock('../api/billing-client', () => ({
  getBillingPlans: () => state.plans(),
  createCheckoutSession: state.checkout,
  createPortalSession: state.portal,
  goToStripe: state.go,
}));

import { BILLING_MESSAGES as M } from '../billing-text';
import { PLAN_CHOICE_KEY } from '../plan-choice';
import { BillingView } from './billing-view';

const PLANS: GetBillingPlansResult = {
  checkoutEnabled: true,
  lockedCurrency: null,
  plans: [
    {
      planId: 'starter',
      name: 'Starter',
      maxItems: 200,
      maxMembers: 3,
      prices: { usd: { month: 2900, year: 28800 }, cad: { month: 2900, year: 28800 } },
    },
    {
      planId: 'ultra',
      name: 'Ultra',
      maxItems: 500,
      maxMembers: 7,
      prices: { usd: { month: 4900, year: 49200 }, cad: { month: 4900, year: 49200 } },
    },
    {
      planId: 'premium',
      name: 'Premium',
      maxItems: 2000,
      maxMembers: 15,
      prices: { usd: { month: 7900, year: 79200 }, cad: { month: 7900, year: 79200 } },
    },
  ],
};
const trialing = (over: Record<string, unknown> = {}) => ({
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

async function renderView(role: 'manager' | 'employee' = 'manager') {
  const view = render(
    <CompanyContext value={{ companyId: C, role }}>
      <BillingView />
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  sessionStorage.clear();
  state.search = new URLSearchParams({ company: C });
  state.sub = trialing();
  state.plans = () => Promise.resolve(PLANS);
  state.checkout.mockReset();
  state.checkout.mockResolvedValue({
    url: 'https://checkout.stripe.com/c/pay/cs_1',
    currency: 'usd',
  });
  state.portal.mockReset();
  state.portal.mockResolvedValue({ url: 'https://billing.stripe.com/p/session/1' });
  state.go.mockReset();
});

describe('the billing page (D-178 §15)', () => {
  it('employees: managers only', async () => {
    await renderView('employee');
    expect(screen.getByText(M.managersOnly)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
  });

  it('a trial: the plan and when it ends, then the three plans with prices and limits', async () => {
    await renderView();
    expect(screen.getByText('Free trial')).toBeTruthy();
    expect(screen.getByText(/^Trial ends /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Subscribe to Ultra' })).toBeTruthy();
    expect(screen.getByText(M.items(500))).toBeTruthy();
    expect(screen.getByText(M.members(15))).toBeTruthy();
    expect(screen.getAllByText('$492 USD').length).toBeGreaterThan(0);
  });

  it('Subscribe opens Stripe Checkout with the shown plan, period and currency', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'CAD' }));
    fireEvent.click(screen.getByRole('button', { name: M.monthly }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Subscribe to Starter' }));
      await Promise.resolve();
    });
    expect(state.checkout).toHaveBeenCalledWith(
      C,
      { planId: 'starter', interval: 'month', currency: 'cad' },
      expect.any(String),
    );
    expect(state.go).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1');
  });

  it('starts from the plan picked on the pricing page', async () => {
    sessionStorage.setItem(
      PLAN_CHOICE_KEY,
      JSON.stringify({ planId: 'premium', interval: 'month', currency: 'cad' }),
    );
    await renderView();
    expect(screen.getByRole('button', { name: 'CAD' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: M.monthly }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getAllByText('$79 CAD').length).toBeGreaterThan(0);
  });

  it('a company that paid before stays in its currency', async () => {
    state.plans = () => Promise.resolve({ ...PLANS, lockedCurrency: 'usd' });
    await renderView();
    expect(screen.queryByRole('button', { name: 'CAD' })).toBeNull();
    expect(screen.getByText(M.lockedCurrency('usd'))).toBeTruthy();
  });

  it('paying: Manage billing opens Stripe’s portal; no plan cards', async () => {
    state.sub = trialing({
      status: 'active',
      provider: 'stripe',
      planId: 'ultra',
      planInterval: 'year',
      currentPeriodEnd: ts(Date.now() + 300 * DAY),
    });
    await renderView();
    expect(screen.getByText('Ultra')).toBeTruthy();
    expect(screen.getByText(/^Renews /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.manage }));
      await Promise.resolve();
    });
    expect(state.go).toHaveBeenCalledWith('https://billing.stripe.com/p/session/1');
  });

  it('back from Checkout: "updating" until the webhook has written the plan', async () => {
    state.search = new URLSearchParams({ company: C, checkout: 'done' });
    const view = await renderView();
    expect(screen.getByRole('status').textContent).toBe(M.checkoutDone);
    state.sub = trialing({ status: 'active', provider: 'stripe', planId: 'starter' });
    view.rerender(
      <CompanyContext value={{ companyId: C, role: 'manager' }}>
        <BillingView />
      </CompanyContext>,
    );
    expect(screen.queryByText(M.checkoutDone)).toBeNull();
    expect(screen.getByRole('button', { name: M.manage })).toBeTruthy();
  });

  it('back from a cancelled Checkout: no payment was taken', async () => {
    state.search = new URLSearchParams({ company: C, checkout: 'cancelled' });
    await renderView();
    expect(screen.getByText(M.checkoutCancelled)).toBeTruthy();
  });

  it('billing not open: says so, no plan cards', async () => {
    state.plans = () => Promise.resolve({ ...PLANS, checkoutEnabled: false });
    await renderView();
    expect(screen.getByText(M.unavailable)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
  });

  it('a refusal is said in words; nothing opens', async () => {
    state.checkout.mockRejectedValue(
      Object.assign(new Error('x'), {
        code: 'functions/failed-precondition',
        message: 'COMPANY_DEACTIVATED',
      }),
    );
    await renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Subscribe to Ultra' }));
      await Promise.resolve();
    });
    expect(screen.getByText(M.deactivated)).toBeTruthy();
    expect(state.go).not.toHaveBeenCalled();
  });

  it('a load failure says so', async () => {
    state.plans = () => Promise.reject(new Error('offline'));
    await renderView();
    expect(screen.getByText(M.loadFailed)).toBeTruthy();
  });

  it('no axe violations', async () => {
    const { container } = await renderView();
    await expectNoAxeViolations(container);
  });
});
