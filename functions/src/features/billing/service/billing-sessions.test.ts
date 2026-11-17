import { readFileSync } from 'node:fs';

import { DEFAULT_COMPANY_SETTINGS, TRIAL_DAYS, type Clock } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import type { AuthContext } from '../../../core/callable';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import type { BillingGateway, CheckoutRequest, PriceView } from '../stripe-gateway';
import {
  appOriginFor,
  clearPriceCacheForTests,
  createCheckoutSession,
  createPortalSession,
  getBillingPlans,
  type BillingDeps,
} from './billing-sessions';

const CID = '0123456789abcdef0123456789abcdef';
const base = `companies/${CID}`;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 10, 15);
const ts = (ms: number) => Timestamp.fromMillis(ms);
const SEED = JSON.parse(
  readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;

const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_billing',
  displayName: 'Alice Manager',
} as unknown as CompanyContext;
const freshAuth: AuthContext = {
  uid: 'alice',
  email: 'alice@example.com',
  emailVerified: true,
  name: 'Alice',
  authTime: Math.floor(NOW / 1000) - 60,
};
let nowMs = NOW;
const clock: Clock = { now: () => new Date(nowMs) };

const price = (key: string, interval: 'month' | 'year', usd: number, cad?: number): PriceView => ({
  id: `price_${key}`,
  lookupKey: key,
  active: true,
  interval,
  amounts: cad === undefined ? { usd } : { usd, cad },
});
const PRICES = [
  price('starter_monthly', 'month', 2900, 2900),
  price('starter_yearly', 'year', 28800, 28800),
  price('ultra_monthly', 'month', 4900, 4900),
  price('ultra_yearly', 'year', 49200, 49200),
  price('premium_monthly', 'month', 7900, 7900),
  price('premium_yearly', 'year', 79200, 79200),
];

let checkouts: Array<{ request: CheckoutRequest; key: string }>;
let customers: string[];
let deleted: string[];
let prices: PriceView[];
let priceCalls: number;
/** What Stripe says the customer's currency is (fixed after its first subscription). */
let stripeCustomerCurrency: 'usd' | 'cad' | null;
let portalOptions: Array<{ changePlanFor: string } | undefined> = [];
const gateway: BillingGateway = {
  createCustomer: (input, key) => {
    customers.push(key);
    expect(input).toEqual({ companyId: CID, name: 'Harbor Print Co.', email: 'alice@example.com' });
    return Promise.resolve({ id: `cus_${String(customers.length)}` });
  },
  deleteCustomer: (id) => {
    deleted.push(id);
    return Promise.resolve();
  },
  customerCurrency: () => Promise.resolve(stripeCustomerCurrency),
  pricesByLookupKey: (keys) => {
    priceCalls += 1;
    return Promise.resolve(prices.filter((p) => keys.includes(p.lookupKey ?? '')));
  },
  createCheckoutSession: (request, key) => {
    checkouts.push({ request, key });
    return Promise.resolve({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
  },
  createPortalSession: (customerId, returnUrl, options) => {
    expect(returnUrl).toBe(`https://staging.pilotbin.com/c/billing/?company=${CID}`);
    portalOptions.push(options);
    return Promise.resolve({ url: `https://billing.stripe.com/p/session/${customerId}` });
  },
  retrieveSubscription: () => Promise.reject(new Error('unused')),
  verifyEvent: () => {
    throw new Error('unused');
  },
};
const deps: BillingDeps = {
  gateway: () => gateway,
  clock,
  appOrigin: () => 'https://staging.pilotbin.com',
};

/** Seeds the store and returns it (so a table of arrangements can name a seed directly). */
function seed(
  sub: Record<string, unknown> = {},
  options: { flags?: Record<string, boolean>; company?: Record<string, unknown> } = {},
): FakeStore {
  store.docs.clear();
  store.committed.length = 0;
  nowMs = NOW;
  checkouts = [];
  customers = [];
  deleted = [];
  prices = PRICES;
  priceCalls = 0;
  stripeCustomerCurrency = null;
  portalOptions = [];
  clearPriceCacheForTests();
  const config = SEED['platformConfig/global'] ?? {};
  store.docs.set('platformConfig/global', {
    ...config,
    featureFlags: { billingCheckout: true, ...options.flags },
    updatedAt: ts(0),
    updatedBy: 'seed',
  });
  for (const plan of ['starter', 'ultra', 'premium']) {
    store.docs.set(`plans/${plan}`, {
      ...SEED[`plans/${plan}`],
      updatedAt: ts(0),
      updatedBy: 'seed',
    });
  }
  store.docs.set(`${base}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice Manager',
  });
  store.docs.set(base, {
    name: 'Harbor Print Co.',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
    ...options.company,
  });
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW - 10 * DAY),
    trialEndsAt: ts(NOW + 20 * DAY),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
    ...sub,
  });
  return store;
}
const input = (over: Record<string, unknown> = {}) => ({
  planId: 'ultra' as const,
  interval: 'year' as const,
  currency: 'cad' as const,
  requestId: '10000000-0000-4000-8000-000000000001',
  ...over,
});
const sub = () => store.docs.get(`${base}/billing/subscription`) as Record<string, unknown>;
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
};

beforeEach(() => {
  seed();
});

describe('createCheckoutSession (D-178 §7.1)', () => {
  it('a trialing company: a customer made and mapped, Checkout in CAD, the trial carried, held 30 minutes, audited', async () => {
    expect(await createCheckoutSession(alice, freshAuth, input(), deps)).toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_test_1',
      currency: 'cad',
    });
    expect(customers).toEqual([`customer-${CID}`]);
    expect(store.docs.get('stripeCustomers/cus_1')).toMatchObject({ companyId: CID });
    expect(sub()['providerCustomerId']).toBe('cus_1');
    const [{ request, key } = { request: undefined, key: '' }] = checkouts;
    expect(key).toBe(`checkout-${CID}-10000000-0000-4000-8000-000000000001`);
    expect(request).toEqual({
      customerId: 'cus_1',
      priceId: 'price_ultra_yearly',
      currency: 'cad',
      companyId: CID,
      trialEndSeconds: Math.floor((NOW + 20 * DAY) / 1000),
      automaticTax: false,
      successUrl: `https://staging.pilotbin.com/c/billing/?company=${CID}&checkout=done`,
      cancelUrl: `https://staging.pilotbin.com/c/billing/?company=${CID}&checkout=cancelled`,
      expiresAtSeconds: Math.floor((NOW + 30 * 60_000) / 1000),
    });
    expect(sub()['checkoutPending']).toMatchObject({ sessionId: 'cs_test_1', by: 'alice' });
    const audit = [...store.docs.entries()].find(([p]) => p.includes('/auditLog/'))?.[1];
    expect(audit).toMatchObject({
      action: 'billing.checkout_started',
      actorUid: 'alice',
      metadata: { planId: 'ultra', interval: 'year', currency: 'cad' },
    });
  });

  it('a brand-new company, 30 days of trial left: all of it carried into the subscription', async () => {
    seed({ trialStartedAt: ts(NOW), trialEndsAt: ts(NOW + TRIAL_DAYS * DAY) });
    await createCheckoutSession(alice, freshAuth, input(), deps);
    expect(checkouts[0]?.request.trialEndSeconds).toBe(Math.floor((NOW + TRIAL_DAYS * DAY) / 1000));
  });

  it('no trial left (it ends now): charged at once, nothing carried', async () => {
    seed({ trialEndsAt: ts(NOW) });
    await createCheckoutSession(alice, freshAuth, input(), deps);
    expect(checkouts[0]?.request.trialEndSeconds).toBeNull();
  });

  it('less than 2 days of trial left: charged at once, no trial carried', async () => {
    seed({ trialEndsAt: ts(NOW + DAY) });
    await createCheckoutSession(alice, freshAuth, input(), deps);
    expect(checkouts[0]?.request.trialEndSeconds).toBeNull();
  });

  it('a trial-ended (read-only) company can subscribe; it has no trial to carry', async () => {
    seed({ status: 'trial_expired', trialEndsAt: ts(NOW - DAY) });
    await createCheckoutSession(alice, freshAuth, input(), deps);
    expect(checkouts[0]?.request).toMatchObject({ currency: 'cad', trialEndSeconds: null });
  });

  it('tax collection is one switch (featureFlags.stripeTax), off unless set', async () => {
    seed({}, { flags: { stripeTax: true } });
    await createCheckoutSession(alice, freshAuth, input(), deps);
    expect(checkouts[0]?.request.automaticTax).toBe(true);
  });

  it('a company that paid before keeps its currency (one per Stripe customer)', async () => {
    seed({
      status: 'canceled',
      provider: 'stripe',
      providerCustomerId: 'cus_old',
      currency: 'usd',
    });
    const result = await createCheckoutSession(alice, freshAuth, input({ currency: 'cad' }), deps);
    expect(result.currency).toBe('usd');
    expect(checkouts[0]?.request).toMatchObject({ customerId: 'cus_old', currency: 'usd' });
    expect(customers).toEqual([]);
  });

  it.each([
    [
      'billing switched off',
      () => seed({}, { flags: { billingCheckout: false } }),
      'BILLING_UNAVAILABLE',
    ],
    ['already paying', () => seed({ status: 'active', provider: 'stripe' }), 'ALREADY_SUBSCRIBED'],
    [
      'paying, payment failed',
      () => seed({ status: 'past_due', provider: 'stripe' }),
      'ALREADY_SUBSCRIBED',
    ],
    [
      'paying, cancelling at period end (renew in the portal)',
      () => seed({ status: 'active', provider: 'stripe', cancelAtPeriodEnd: true }),
      'ALREADY_SUBSCRIBED',
    ],
    [
      'deactivated',
      () =>
        seed({}, { company: { status: 'deactivated', deactivation: { by: 'alice', at: ts(0) } } }),
      'COMPANY_DEACTIVATED',
    ],
    [
      'another manager’s Checkout still open',
      () =>
        seed({
          checkoutPending: { sessionId: 'cs_other', by: 'bob', expiresAt: ts(NOW + 60_000) },
        }),
      'CHECKOUT_IN_PROGRESS',
    ],
  ])('%s: refused, nothing made in Stripe', async (_label, arrange, expected) => {
    arrange();
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe(expected);
    expect(customers).toEqual([]);
    expect(checkouts).toEqual([]);
  });

  it('included in another company’s Premium (D-200): refused while it’s live, allowed once it ended', async () => {
    const coveredBy = { companyId: 'f'.repeat(32), companyName: 'Harbor Print Co.' };
    for (const status of ['active', 'past_due'] as const) {
      seed({ status, planId: 'premium', coveredBy, currentPeriodEnd: ts(NOW + 1000) });
      expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe(
        'ALREADY_SUBSCRIBED',
      );
    }
    expect(customers).toEqual([]);
    seed({ status: 'canceled', planId: 'premium', coveredBy, currentPeriodEnd: ts(NOW - 1000) });
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('resolved');
  });

  it('the caller’s own pending Checkout, or an expired one, doesn’t block', async () => {
    seed({ checkoutPending: { sessionId: 'cs_mine', by: 'alice', expiresAt: ts(NOW + 60_000) } });
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('resolved');
    seed({ checkoutPending: { sessionId: 'cs_old', by: 'bob', expiresAt: ts(NOW - 1) } });
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('resolved');
  });

  it('needs a recent sign-in', async () => {
    const stale = { ...freshAuth, authTime: Math.floor(NOW / 1000) - 3600 };
    expect(await code(createCheckoutSession(alice, stale, input(), deps))).toBe(
      'RECENT_SIGN_IN_REQUIRED',
    );
  });

  it('a price missing in Stripe, or without the currency: INTERNAL, no Checkout', async () => {
    prices = PRICES.filter((p) => p.lookupKey !== 'ultra_yearly');
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('INTERNAL');
    seed();
    prices = [price('ultra_yearly', 'year', 49200)];
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('INTERNAL');
    expect(checkouts).toEqual([]);
  });

  it('an inactive plan is refused', async () => {
    store.docs.set('plans/ultra', {
      ...SEED['plans/ultra'],
      active: false,
      updatedAt: ts(0),
      updatedBy: 'seed',
    });
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe(
      'INVALID_INPUT',
    );
  });

  it('another call made the customer first: ours is removed, theirs is used', async () => {
    const racing: BillingGateway = {
      ...gateway,
      createCustomer: () => {
        store.docs.set(`${base}/billing/subscription`, {
          ...sub(),
          providerCustomerId: 'cus_theirs',
        });
        return Promise.resolve({ id: 'cus_spare' });
      },
    };
    await createCheckoutSession(alice, freshAuth, input(), { ...deps, gateway: () => racing });
    expect(deleted).toEqual(['cus_spare']);
    expect(checkouts[0]?.request.customerId).toBe('cus_theirs');
  });

  it('a URL that isn’t Stripe’s Checkout is never handed back', async () => {
    const odd: BillingGateway = {
      ...gateway,
      createCheckoutSession: () => Promise.resolve({ id: 'cs_x', url: 'https://evil.example/x' }),
    };
    expect(
      await code(createCheckoutSession(alice, freshAuth, input(), { ...deps, gateway: () => odd })),
    ).toBe('INTERNAL');
  });

  it('counts against billingSessionsPerHourPerUser (and refuses without it)', async () => {
    const config = store.docs.get('platformConfig/global') as {
      rateLimits: Record<string, number>;
    };
    store.docs.set('platformConfig/global', {
      ...config,
      rateLimits: { ...config.rateLimits, billingSessionsPerHourPerUser: 1 },
    });
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('resolved');
    expect(await code(createCheckoutSession(alice, freshAuth, input(), deps))).toBe('RATE_LIMITED');
  });
});

describe('createPortalSession (D-178 §7.2)', () => {
  it('a company with a Stripe customer: Stripe’s portal, back to the billing page', async () => {
    seed({ status: 'active', provider: 'stripe', providerCustomerId: 'cus_9' });
    expect(await createPortalSession(alice, freshAuth, deps)).toEqual({
      url: 'https://billing.stripe.com/p/session/cus_9',
    });
  });

  it('no customer yet: NO_BILLING_ACCOUNT; a stale sign-in: asked again', async () => {
    expect(await code(createPortalSession(alice, freshAuth, deps))).toBe('NO_BILLING_ACCOUNT');
    seed({ providerCustomerId: 'cus_9' });
    const stale = { ...freshAuth, authTime: null };
    expect(await code(createPortalSession(alice, stale, deps))).toBe('RECENT_SIGN_IN_REQUIRED');
  });
});

describe('getBillingPlans (D-178 §15)', () => {
  it('the three plans’ limits from plans/*, both currencies’ prices from Stripe, cached', async () => {
    const result = await getBillingPlans(alice, deps);
    expect(result).toEqual({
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
    });
    await getBillingPlans(alice, deps);
    expect(priceCalls).toBe(1);
  });

  it('billing switched off: no call to Stripe, and the page says so', async () => {
    seed({}, { flags: { billingCheckout: false } });
    const result = await getBillingPlans(alice, deps);
    expect(result.checkoutEnabled).toBe(false);
    expect(result.plans.every((p) => Object.keys(p.prices).length === 0)).toBe(true);
    expect(priceCalls).toBe(0);
  });

  it('a company that has paid shows its currency', async () => {
    seed({ status: 'canceled', provider: 'stripe', currency: 'usd' });
    expect((await getBillingPlans(alice, deps)).lockedCurrency).toBe('usd');
  });
});

describe('the return address', () => {
  it('each project’s own app, never the request’s', () => {
    expect(appOriginFor({ GCLOUD_PROJECT: 'pilotbin-dev' })).toBe('https://staging.pilotbin.com');
    expect(appOriginFor({ GCLOUD_PROJECT: 'pilotbin-prod' })).toBe('https://app.pilotbin.com');
    expect(() => appOriginFor({ GCLOUD_PROJECT: 'someone-else' })).toThrow();
  });
});

describe('automatic currency (D-178 follow-up, items 1–3)', () => {
  const zone = (timezone: string) => seed({}, { company: { timezone } });

  it.each([
    ['a Canadian zone', 'America/Vancouver', 'cad'],
    ['another Canadian zone', 'America/St_Johns', 'cad'],
    ['a US zone', 'America/New_York', 'usd'],
    ['a zone outside North America', 'Europe/Paris', 'usd'],
  ] as const)('%s (%s): Checkout charges %s', async (_label, timezone, expected) => {
    zone(timezone);
    const result = await createCheckoutSession(
      alice,
      freshAuth,
      input({ currency: undefined }),
      deps,
    );
    expect(result.currency).toBe(expected);
    expect(checkouts[0]?.request.currency).toBe(expected);
    expect(checkouts[0]?.request.priceId).toBe('price_ultra_yearly');
    // The billing page shows the same currency.
    expect((await getBillingPlans(alice, deps)).currency).toBe(expected);
  });

  it('a client sending the wrong currency is ignored: the server decides', async () => {
    zone('America/Chicago');
    await createCheckoutSession(alice, freshAuth, input({ currency: 'cad' }), deps);
    expect(checkouts[0]?.request.currency).toBe('usd');
    zone('America/Toronto');
    await createCheckoutSession(alice, freshAuth, input({ currency: 'usd' }), deps);
    expect(checkouts[0]?.request.currency).toBe('cad');
  });

  it('a company Stripe already bills keeps its currency after moving time zone', async () => {
    seed(
      { status: 'canceled', provider: 'stripe', providerCustomerId: 'cus_old', currency: 'cad' },
      { company: { timezone: 'America/New_York' } },
    );
    expect(await getBillingPlans(alice, deps)).toMatchObject({
      lockedCurrency: 'cad',
      currency: 'cad',
    });
    const result = await createCheckoutSession(alice, freshAuth, input({ currency: 'usd' }), deps);
    expect(result.currency).toBe('cad');
    expect(checkouts[0]?.request).toMatchObject({ customerId: 'cus_old', currency: 'cad' });
  });

  it('no currency on our record yet, but Stripe has fixed the customer’s: Stripe’s wins', async () => {
    seed({ providerCustomerId: 'cus_old' }, { company: { timezone: 'America/Toronto' } });
    stripeCustomerCurrency = 'usd';
    expect((await createCheckoutSession(alice, freshAuth, input(), deps)).currency).toBe('usd');
  });

  it('the portal never depends on the time zone', async () => {
    seed(
      { status: 'active', provider: 'stripe', providerCustomerId: 'cus_9', currency: 'usd' },
      { company: { timezone: 'America/Halifax' } },
    );
    expect(await createPortalSession(alice, freshAuth, deps)).toEqual({
      url: 'https://billing.stripe.com/p/session/cus_9',
    });
  });
});

describe('Change plan opens the portal on the plan change (billing redesign)', () => {
  it('with a subscription: the portal flow for it; without the flow: the plain portal', async () => {
    seed({
      status: 'active',
      provider: 'stripe',
      providerCustomerId: 'cus_9',
      providerSubscriptionId: 'sub_9',
    });
    await createPortalSession(alice, freshAuth, deps, 'change_plan');
    await createPortalSession(alice, freshAuth, deps);
    expect(portalOptions).toEqual([{ changePlanFor: 'sub_9' }, undefined]);
  });

  it('no subscription to change (only a customer): the plain portal', async () => {
    seed({ status: 'canceled', provider: 'stripe', providerCustomerId: 'cus_9' });
    await createPortalSession(alice, freshAuth, deps, 'change_plan');
    expect(portalOptions).toEqual([undefined]);
  });
});
