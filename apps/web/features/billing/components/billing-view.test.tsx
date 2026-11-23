import type { GetBillingPlansResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext } from '../../company/entitlement-context';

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
  usage: unknown;
  entitlement: unknown;
  refresh: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  search: new URLSearchParams(),
  sub: undefined,
  plans: () => Promise.reject(new Error('unset')),
  checkout: vi.fn(),
  portal: vi.fn(),
  go: vi.fn(),
  usage: null,
  entitlement: { state: 'loading' },
  refresh: vi.fn(),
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
vi.mock('../../members/queries/use-invites', () => ({ useUsage: () => state.usage }));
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
  currency: 'usd',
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

const tree = (role: 'manager' | 'employee' = 'manager') => (
  <CompanyContext value={{ companyId: C, role }}>
    <EntitlementContext
      value={{
        entitlement: state.entitlement as never,
        refresh: state.refresh as unknown as () => void,
      }}
    >
      <BillingView />
    </EntitlementContext>
  </CompanyContext>
);

async function renderView(role: 'manager' | 'employee' = 'manager') {
  const view = render(tree(role));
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
  state.usage = null;
  state.entitlement = { state: 'loading' };
  state.refresh.mockReset();
});

const MB = 1024 * 1024;
const withUsage = (limits: Record<string, number>) => {
  state.usage = {
    itemCount: 57,
    activeMemberCount: 2,
    pendingInviteCount: 1,
    storageBytes: 300 * MB,
  };
  state.entitlement = {
    state: 'ready',
    value: {
      accessMode: 'full',
      readOnlyReason: null,
      subscriptionStatus: 'trialing',
      trialEndsAt: Date.now() + DAY,
      showTrialBanner: false,
      plan: { planId: 'starter', limits, usage: { activeMembers: 2, pendingInvites: 1 } },
    },
  };
};

describe('usage against the plan’s limits (D-178 slice 6)', () => {
  it('items, team members (pending invites hold a place) and storage, as meters', async () => {
    withUsage({ maxItems: 200, maxMembers: 3, maxStorageMb: 1024, maxCustomFields: 25 });
    const { container } = await renderView();
    const region = screen.getByRole('region', { name: 'Usage' });
    const meters = within(region).getAllByRole('meter');
    expect(meters.map((m) => m.getAttribute('aria-label'))).toEqual([
      'Items',
      'Team members',
      'Photo and file storage',
    ]);
    expect(meters.map((m) => m.getAttribute('aria-valuetext'))).toEqual([
      '57 of 200',
      '3 of 3',
      '300 MB of 1 GB',
    ]);
    expect(within(region).getByText(/Includes 1 pending invite\./)).toBeTruthy();
    // Members are at the limit: a link to the plans, not only a colour.
    const upgrade = within(region).getAllByRole('link', { name: 'Upgrade to add more' });
    expect(upgrade).toHaveLength(1);
    expect(upgrade[0]?.getAttribute('href')).toBe('#billing-plans');
    // Neutral below 80%, the warning colour from 80% (3 of 3 here).
    const fill = (m: HTMLElement) => (m.firstElementChild as HTMLElement).className;
    expect(fill(meters[0] as HTMLElement)).toContain('bg-fg-muted');
    expect(fill(meters[1] as HTMLElement)).toContain('bg-warning-fg');
    await expectNoAxeViolations(container);
  });

  it('nothing until both the counts and the limits are there', async () => {
    await renderView();
    expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull();
  });

  it('a new plan written by the webhook re-reads the limits', async () => {
    withUsage({ maxItems: 200 });
    const view = await renderView();
    expect(state.refresh).not.toHaveBeenCalled();
    state.sub = trialing({ status: 'active', planId: 'ultra', provider: 'stripe' });
    view.rerender(tree());
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });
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
    expect(screen.getByText(/^Your trial ends /)).toBeTruthy();
    expect(screen.getByText('Trial')).toBeTruthy();
    expect(screen.getByText(/^\d+ days left$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Subscribe to Ultra' })).toBeTruthy();
    expect(screen.getByText(M.items(500))).toBeTruthy();
    expect(screen.getByText(M.members(15))).toBeTruthy();
    // Yearly: Ultra's month share big ($492 / 12), the year's amount under it.
    expect(screen.getAllByText('$41 USD').length).toBeGreaterThan(0);
    expect(screen.getByText('$492 USD billed yearly')).toBeTruthy();
  });

  it('Subscribe opens Stripe Checkout with the shown plan and period; the server picks the currency', async () => {
    state.plans = () => Promise.resolve({ ...PLANS, currency: 'cad' });
    await renderView();
    // Automatic currency: no toggle, the server's currency shown (D-178 follow-up).
    expect(screen.queryByRole('group', { name: M.currency })).toBeNull();
    expect(screen.getByText(M.currencyNote('cad'), { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.monthly }));
    expect(screen.getAllByText('$29 CAD').length).toBeGreaterThan(0);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Subscribe to Starter' }));
      await Promise.resolve();
    });
    expect(state.checkout).toHaveBeenCalledWith(
      C,
      { planId: 'starter', interval: 'month' },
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
    expect(screen.getByRole('button', { name: M.monthly }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    // The pricing page's currency is not a choice any more: the server's (USD here) is shown.
    expect(screen.getAllByText('$79 USD').length).toBeGreaterThan(0);
  });

  it('a company that paid before stays in its currency', async () => {
    state.plans = () => Promise.resolve({ ...PLANS, lockedCurrency: 'usd', currency: 'usd' });
    await renderView();
    expect(screen.getByText(M.lockedCurrency('usd'), { exact: false })).toBeTruthy();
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
    view.rerender(tree());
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
    // The trial ends on its date anyway: the notice promises nothing about it.
    expect(M.unavailable).not.toMatch(/trial/iu);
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

describe('the redesigned billing page (D-178 follow-up)', () => {
  it('paying: the plan card (badge, price, "Renews …"), Manage billing and Change plan', async () => {
    state.sub = trialing({
      status: 'active',
      provider: 'stripe',
      planId: 'ultra',
      planInterval: 'year',
      currentPeriodEnd: ts(Date.now() + 300 * DAY),
    });
    const { container } = await renderView();
    const card = screen.getByRole('region', { name: /Ultra/ });
    expect(within(card).getByText('Active')).toBeTruthy();
    expect(within(card).getByText('$492 USD/year')).toBeTruthy();
    expect(within(card).getByText(/^Renews \w{3} \d{1,2} \w{3,4}$/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.changePlan }));
      await Promise.resolve();
    });
    expect(state.portal).toHaveBeenCalledWith(C, 'change_plan');
    await expectNoAxeViolations(container);
  });

  it('subscribed during the trial: "Your trial ends …, then $492 USD/year", and the days left', async () => {
    state.sub = trialing({
      status: 'active',
      provider: 'stripe',
      providerStatus: 'trialing',
      planId: 'ultra',
      planInterval: 'year',
      currentPeriodEnd: ts(Date.now() + 12 * DAY),
    });
    await renderView();
    expect(screen.getByText('Trial')).toBeTruthy();
    expect(screen.getByText(/^Your trial ends .+, then \$492 USD\/year\.$/)).toBeTruthy();
    expect(screen.getByText('12 days left')).toBeTruthy();
  });

  it.each([
    [{ status: 'past_due', provider: 'stripe', planId: 'starter' }, 'Past due'],
    [
      {
        status: 'active',
        provider: 'stripe',
        planId: 'starter',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: ts(Date.now() + 9 * DAY),
      },
      'Canceling',
    ],
  ])('the badge says %s', async (over, label) => {
    state.sub = trialing(over);
    await renderView();
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('choosing a plan: three cards, the middle "Most popular", each plan’s yearly saving, a checklist', async () => {
    await renderView();
    const cards = within(screen.getByRole('region', { name: M.choose })).getAllByRole('listitem');
    const plans = cards.filter((c) => c.querySelector('h3') !== null);
    expect(plans.map((c) => c.querySelector('h3')?.textContent)).toEqual([
      'Starter',
      'Ultra',
      'Premium',
    ]);
    expect(within(plans[1] as HTMLElement).getByText(M.mostPopular)).toBeTruthy();
    expect(within(plans[0] as HTMLElement).queryByText(M.mostPopular)).toBeNull();
    // Yearly is the default here. The toggle names no amount (each plan saves a different one);
    // each card says its own: 12 × $29 − $288 = $60, 12 × $49 − $492 = $96, 12 × $79 − $792 = $156.
    expect(screen.getByRole('button', { name: /Yearly/ }).textContent).toContain(M.saveMonths);
    expect(within(plans[0] as HTMLElement).getByText('Save $60 USD a year')).toBeTruthy();
    expect(within(plans[1] as HTMLElement).getByText('Save $96 USD a year')).toBeTruthy();
    expect(within(plans[2] as HTMLElement).getByText('Save $156 USD a year')).toBeTruthy();
    // Yearly as on the pricing site: the month's share, then the year's amount under it.
    expect(within(plans[0] as HTMLElement).getByText('$24 USD')).toBeTruthy();
    expect(within(plans[0] as HTMLElement).getByText('$288 USD billed yearly')).toBeTruthy();
    expect(within(plans[1] as HTMLElement).getByText('$41 USD')).toBeTruthy();
    expect(within(plans[1] as HTMLElement).getByText('$492 USD billed yearly')).toBeTruthy();
    expect(within(plans[1] as HTMLElement).queryByText('/year')).toBeNull();
    // D-202: texts with Ultra and Premium, emails only with Starter.
    expect(within(plans[0] as HTMLElement).getByText('Low-stock email notifications')).toBeTruthy();
    expect(
      within(plans[1] as HTMLElement).getByText('Low-stock email and SMS notifications'),
    ).toBeTruthy();
    expect(
      within(plans[2] as HTMLElement).getByText('Low-stock email and SMS notifications'),
    ).toBeTruthy();
    // No currency choice (automatic).
    expect(screen.queryByRole('button', { name: 'CAD' })).toBeNull();
  });

  // The orange highlight (2026-11-14): tangerine with its dark ink, never white on it (3:1).
  it('"Most popular" is tangerine: its edge, its badge and its Subscribe; the other cards stay plain', async () => {
    await renderView();
    const cards = within(screen.getByRole('region', { name: M.choose })).getAllByRole('listitem');
    const [starter, ultra, premium] = cards.filter((c) => c.querySelector('h3') !== null) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(ultra.className).toContain('border-2 border-attention');
    const badge = within(ultra).getByText(M.mostPopular).className.split(/\s+/u);
    expect(badge).toContain('bg-attention');
    expect(badge).toContain('text-on-attention');
    const subscribe = within(ultra).getByRole('button', { name: 'Subscribe to Ultra' });
    expect(subscribe.className).toContain('bg-attention text-on-attention');
    expect(subscribe.className).not.toMatch(/text-white|text-on-primary/u);
    for (const card of [starter, premium]) {
      expect(card.className).toContain('border border-border');
      expect(card.className).not.toContain('attention');
      expect(within(card).getByRole('button', { name: /^Subscribe to/u }).className).not.toContain(
        'bg-attention',
      );
    }
  });

  it('the current plan card: the plan name in tangerine, the Trial badge in the dark orange', async () => {
    await renderView();
    expect(screen.getByText('Free trial').className).toContain('text-attention');
    const trial = screen.getByText('Trial', { selector: 'span' }).className.split(/\s+/u);
    expect(trial).toContain('bg-info-bg');
    expect(trial).toContain('text-attention-tint-fg');
  });

  it('a paying company at a limit: "Upgrade to add more" opens the plan change', async () => {
    state.sub = trialing({ status: 'active', provider: 'stripe', planId: 'starter' });
    withUsage({ maxMembers: 3 });
    await renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Upgrade to add more' }));
      await Promise.resolve();
    });
    expect(state.portal).toHaveBeenCalledWith(C, 'change_plan');
  });
});

describe('Premium covers up to 3 companies (D-200)', () => {
  const coveredBy = { companyId: 'f'.repeat(32), companyName: 'Harbor Print Co.' };

  it('included in another company’s Premium: says so; no plan cards, no Manage billing', async () => {
    state.sub = trialing({
      status: 'active',
      planId: 'premium',
      planInterval: 'year',
      coveredBy,
      currentPeriodEnd: ts(Date.now() + 300 * DAY),
    });
    await renderView();
    expect(screen.getByText(/Included in the Premium plan of Harbor Print Co\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Subscribe/ })).toBeNull();
    expect(screen.queryByRole('button', { name: M.manage })).toBeNull();
  });

  it('its Premium ended: read-only words, and the plan cards to subscribe on its own', async () => {
    state.sub = trialing({
      status: 'canceled',
      planId: 'premium',
      coveredBy,
      currentPeriodEnd: ts(Date.now() - DAY),
    });
    await renderView();
    expect(screen.getByText(/has ended, so this company is read-only/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Subscribe/ })).toHaveLength(3);
  });

  it('the Premium company lists the companies it includes', async () => {
    state.sub = trialing({
      status: 'active',
      provider: 'stripe',
      planId: 'premium',
      planInterval: 'year',
      currentPeriodEnd: ts(Date.now() + 300 * DAY),
      covers: [{ companyId: 'b'.repeat(32), companyName: 'Harbor North' }],
    });
    await renderView();
    expect(screen.getByText('Premium also includes “Harbor North”.')).toBeTruthy();
    expect(screen.getByRole('button', { name: M.manage })).toBeTruthy();
  });
});
