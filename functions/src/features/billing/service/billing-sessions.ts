import {
  ALL_PRICE_LOOKUP_KEYS,
  CHECKOUT_HOLD_MS,
  checkoutUrlSchema,
  companyDocSchema,
  effectiveBillingCurrency,
  featureFlagOn,
  MIN_CARRIED_TRIAL_MS,
  PAID_PLAN_IDS,
  planDocSchema,
  portalUrlSchema,
  priceLookupKey,
  subscriptionDocSchema,
  type BillingCurrency,
  type Clock,
  type CreateCheckoutSessionResult,
  type CreatePortalSessionResult,
  type GetBillingPlansResult,
  type PaidPlanId,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { assertRecentSignIn } from '../../../core/recent-sign-in';
import { companyCollection, companyDoc } from '../../../core/repo';
import { stripeCustomerRef } from '../repo/billing-refs';
import type { BillingGateway, PriceView } from '../stripe-gateway';

/**
 * The billing callables (D-178 §7): Checkout, the customer portal, and the plans with Stripe's
 * prices for the billing page. Managers only (`manage_billing`), class `billing` (so a
 * trial-ended, read-only company can subscribe), Checkout and portal after a recent sign-in.
 */
export interface BillingDeps {
  gateway: () => BillingGateway;
  clock: Clock;
  /** Where Stripe sends the manager back: this project's app, never anything from the request. */
  appOrigin: () => string;
}

/** Each project's own app (D-149: staging uses pilotbin-dev's functions). */
export const APP_ORIGINS: Readonly<Record<string, string>> = {
  'pilotbin-dev': 'https://staging.pilotbin.com',
  'pilotbin-prod': 'https://app.pilotbin.com',
};

export function appOriginFor(env: NodeJS.ProcessEnv = process.env): string {
  if (env['FUNCTIONS_EMULATOR'] === 'true') return 'http://localhost:3000';
  const origin = APP_ORIGINS[env['GCLOUD_PROJECT'] ?? ''];
  if (origin === undefined) throw new AppError('INTERNAL', 'app_origin_unknown');
  return origin;
}

const subscriptionRef = (context: CompanyContext) =>
  companyCollection(context, 'billing').doc('subscription');
const planRef = (planId: PaidPlanId) => db().collection('plans').doc(planId);

/** The billing page's address on this app, with the company and what happened. */
function billingUrl(origin: string, companyId: string, checkout?: 'done' | 'cancelled'): string {
  const query = new URLSearchParams({ company: companyId });
  if (checkout !== undefined) query.set('checkout', checkout);
  return `${origin}/c/billing/?${query.toString()}`;
}

const STRIPE_LIVE = new Set(['active', 'past_due']);

/** Reads and checks everything Checkout needs, and counts the call, in one transaction. */
async function checkoutPreconditions(
  tx: Transaction,
  context: CompanyContext,
  auth: AuthContext,
  planId: PaidPlanId,
  nowMs: number,
  clock: Clock,
) {
  await reverifyAccessInTransaction(tx, context, 'billing', clock);
  const config = await readPlatformConfigInTransaction(tx);
  const [companySnap, subSnap, planSnap] = await tx.getAll(
    companyDoc(context),
    subscriptionRef(context),
    planRef(planId),
  );
  const counter = await readCounter(tx, 'billingSessionsPerHourPerUser', context.uid, nowMs);
  // Billing switched off says so first, before asking anyone to sign in again.
  if (!featureFlagOn(config, 'billingCheckout')) throw new AppError('BILLING_UNAVAILABLE');
  assertRecentSignIn(auth.authTime, nowMs, config.recentSignInMinutes);

  const company = companyDocSchema.safeParse(companySnap?.data());
  const sub = subscriptionDocSchema.safeParse(subSnap?.data());
  const plan = planDocSchema.safeParse(planSnap?.data());
  if (!company.success || !sub.success)
    throw new AppError('INTERNAL', 'company_or_billing_malformed');
  if (!plan.success) throw new AppError('INTERNAL', 'plan_malformed');
  if (!plan.data.active) throw new AppError('INVALID_INPUT', 'plan_not_offered');
  if (company.data.status === 'deactivated') throw new AppError('COMPANY_DEACTIVATED');
  const live =
    sub.data.provider === 'stripe' &&
    (STRIPE_LIVE.has(sub.data.status) ||
      (sub.data.status === 'suspended' &&
        sub.data.suspendedFromStatus !== undefined &&
        STRIPE_LIVE.has(sub.data.suspendedFromStatus)));
  if (live) throw new AppError('ALREADY_SUBSCRIBED');
  // D-200: a company included in another company's Premium pays nothing while that Premium is
  // live; once it has ended (the copy says so), it may subscribe on its own.
  const ownStatus =
    sub.data.status === 'suspended' ? sub.data.suspendedFromStatus : sub.data.status;
  if (sub.data.coveredBy !== undefined && (ownStatus === 'active' || ownStatus === 'past_due')) {
    throw new AppError('ALREADY_SUBSCRIBED', 'covered_by_premium');
  }
  const pending = sub.data.checkoutPending;
  if (pending !== undefined && pending.by !== context.uid && pending.expiresAt.toMillis() > nowMs) {
    throw new AppError('CHECKOUT_IN_PROGRESS', 'other_manager', {
      availableAtMs: pending.expiresAt.toMillis(),
    });
  }
  const max = config.rateLimits.billingSessionsPerHourPerUser;
  if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
  consumeCounter(tx, counter, max);
  return {
    companyName: company.data.name,
    customerId: sub.data.providerCustomerId ?? null,
    lockedCurrency: sub.data.currency ?? null,
    timeZone: company.data.timezone,
    trialEndsAtMs: sub.data.status === 'trialing' ? sub.data.trialEndsAt.toMillis() : null,
    automaticTax: featureFlagOn(config, 'stripeTax'),
  };
}

/** The company's Stripe customer: the one on record, or a new one mapped to the company. */
async function ensureCustomer(
  context: CompanyContext,
  auth: AuthContext,
  existing: string | null,
  companyName: string,
  gateway: BillingGateway,
  nowMs: number,
): Promise<string> {
  if (existing !== null) return existing;
  const created = await gateway.createCustomer(
    {
      companyId: context.companyId,
      name: companyName,
      email: auth.emailVerified ? auth.email : null,
    },
    `customer-${context.companyId}`,
  );
  const kept = await db().runTransaction(async (tx) => {
    const snap = await tx.get(subscriptionRef(context));
    const sub = subscriptionDocSchema.parse(snap.data());
    if (sub.providerCustomerId !== undefined) return sub.providerCustomerId;
    tx.update(subscriptionRef(context), { providerCustomerId: created.id });
    tx.set(stripeCustomerRef(created.id), {
      companyId: context.companyId,
      createdAt: Timestamp.fromMillis(nowMs),
    });
    return created.id;
  });
  // Another manager's call recorded a customer first: ours is a spare, removed best-effort.
  if (kept !== created.id) await gateway.deleteCustomer(created.id).catch(() => undefined);
  return kept;
}

/** The price for a plan and interval, which must exist, be active, recur and offer the currency. */
async function priceFor(
  gateway: BillingGateway,
  planId: PaidPlanId,
  interval: 'month' | 'year',
  currency: BillingCurrency,
): Promise<PriceView> {
  const key = priceLookupKey(planId, interval);
  const price = (await gateway.pricesByLookupKey([key])).find(
    (p) => p.lookupKey === key && p.active,
  );
  if (price === undefined || price.interval !== interval) {
    throw new AppError('INTERNAL', 'stripe_price_missing');
  }
  if (price.amounts[currency] === undefined)
    throw new AppError('INTERNAL', 'stripe_price_currency_missing');
  return price;
}

export async function createCheckoutSession(
  context: CompanyContext,
  auth: AuthContext,
  input: {
    planId: PaidPlanId;
    interval: 'month' | 'year';
    /** Ignored: the server decides (automatic currency). */
    currency?: BillingCurrency | undefined;
    requestId: string;
  },
  deps: BillingDeps,
): Promise<CreateCheckoutSessionResult> {
  const nowMs = deps.clock.now().getTime();
  const pre = await db().runTransaction((tx) =>
    checkoutPreconditions(tx, context, auth, input.planId, nowMs, deps.clock),
  );
  const gateway = deps.gateway();
  // Automatic currency: never the client's. One currency per Stripe customer, so a company that
  // subscribed before keeps its own (our record of it, else Stripe's customer); otherwise CAD for
  // a Canadian time zone and USD for any other.
  const fixed =
    pre.lockedCurrency ??
    (pre.customerId === null ? null : await gateway.customerCurrency(pre.customerId));
  const currency = effectiveBillingCurrency(fixed, pre.timeZone);
  const price = await priceFor(gateway, input.planId, input.interval, currency);
  const customerId = await ensureCustomer(
    context,
    auth,
    pre.customerId,
    pre.companyName,
    gateway,
    nowMs,
  );
  const origin = deps.appOrigin();
  // The rest of the trial is kept when Stripe allows it (at least 2 days out).
  const carryTrial =
    pre.trialEndsAtMs !== null && pre.trialEndsAtMs - nowMs >= MIN_CARRIED_TRIAL_MS;
  const session = await gateway.createCheckoutSession(
    {
      customerId,
      priceId: price.id,
      currency,
      companyId: context.companyId,
      trialEndSeconds:
        carryTrial && pre.trialEndsAtMs !== null ? Math.floor(pre.trialEndsAtMs / 1000) : null,
      automaticTax: pre.automaticTax,
      successUrl: billingUrl(origin, context.companyId, 'done'),
      cancelUrl: billingUrl(origin, context.companyId, 'cancelled'),
      expiresAtSeconds: Math.floor((nowMs + CHECKOUT_HOLD_MS) / 1000),
    },
    `checkout-${context.companyId}-${input.requestId}`,
  );
  const url = checkoutUrlSchema.safeParse(session.url);
  if (!url.success) throw new AppError('INTERNAL', 'stripe_checkout_url');

  await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'billing', deps.clock);
    tx.update(subscriptionRef(context), {
      checkoutPending: {
        sessionId: session.id,
        by: context.uid,
        expiresAt: Timestamp.fromMillis(nowMs + CHECKOUT_HOLD_MS),
      },
    });
    writeAudit(tx, context, {
      action: 'billing.checkout_started',
      summary: 'Started a subscription checkout',
      targetType: 'company',
      targetId: context.companyId,
      metadata: { planId: input.planId, interval: input.interval, currency },
      requestId: input.requestId,
    });
  });
  return { url: url.data, currency };
}

export async function createPortalSession(
  context: CompanyContext,
  auth: AuthContext,
  deps: BillingDeps,
  /** Straight to changing the plan (when there is a subscription to change). */
  flow?: 'change_plan',
): Promise<CreatePortalSessionResult> {
  const nowMs = deps.clock.now().getTime();
  const found = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'billing', deps.clock);
    const config = await readPlatformConfigInTransaction(tx);
    const subSnap = await tx.get(subscriptionRef(context));
    const counter = await readCounter(tx, 'billingSessionsPerHourPerUser', context.uid, nowMs);
    const sub = subscriptionDocSchema.safeParse(subSnap.data());
    if (!sub.success) throw new AppError('INTERNAL', 'billing_malformed');
    if (sub.data.providerCustomerId === undefined) throw new AppError('NO_BILLING_ACCOUNT');
    assertRecentSignIn(auth.authTime, nowMs, config.recentSignInMinutes);
    const max = config.rateLimits.billingSessionsPerHourPerUser;
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    consumeCounter(tx, counter, max);
    return {
      customerId: sub.data.providerCustomerId,
      subscriptionId: sub.data.providerSubscriptionId ?? null,
    };
  });
  const session = await deps
    .gateway()
    .createPortalSession(
      found.customerId,
      billingUrl(deps.appOrigin(), context.companyId),
      flow === 'change_plan' && found.subscriptionId !== null
        ? { changePlanFor: found.subscriptionId }
        : undefined,
    );
  const url = portalUrlSchema.safeParse(session.url);
  if (!url.success) throw new AppError('INTERNAL', 'stripe_portal_url');
  return { url: url.data };
}

/** Stripe's prices, kept a few minutes per instance: they change only when the owner edits them. */
const PRICE_CACHE_MS = 10 * 60 * 1000;
let priceCache: { atMs: number; prices: PriceView[] } | null = null;

export function clearPriceCacheForTests(): void {
  priceCache = null;
}

export async function getBillingPlans(
  context: CompanyContext,
  deps: BillingDeps,
): Promise<GetBillingPlansResult> {
  const nowMs = deps.clock.now().getTime();
  const read = await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'billing', deps.clock);
    const config = await readPlatformConfigInTransaction(tx);
    const [subSnap, companySnap, ...planSnaps] = await tx.getAll(
      subscriptionRef(context),
      companyDoc(context),
      ...PAID_PLAN_IDS.map(planRef),
    );
    const sub = subscriptionDocSchema.safeParse(subSnap?.data());
    const company = companyDocSchema.safeParse(companySnap?.data());
    return {
      checkoutEnabled: featureFlagOn(config, 'billingCheckout'),
      lockedCurrency: sub.success ? (sub.data.currency ?? null) : null,
      timeZone: company.success ? company.data.timezone : null,
      plans: PAID_PLAN_IDS.flatMap((planId, i) => {
        const plan = planDocSchema.safeParse(planSnaps[i]?.data());
        return plan.success && plan.data.active ? [{ planId, plan: plan.data }] : [];
      }),
    };
  });
  let prices: PriceView[] = [];
  if (read.checkoutEnabled) {
    if (priceCache === null || nowMs - priceCache.atMs > PRICE_CACHE_MS) {
      priceCache = {
        atMs: nowMs,
        prices: await deps.gateway().pricesByLookupKey(ALL_PRICE_LOOKUP_KEYS),
      };
    }
    prices = priceCache.prices;
  }
  const amount = (planId: PaidPlanId, interval: 'month' | 'year', currency: BillingCurrency) =>
    prices.find((p) => p.active && p.lookupKey === priceLookupKey(planId, interval))?.amounts[
      currency
    ];
  const amounts = (planId: PaidPlanId, currency: BillingCurrency) => {
    const month = amount(planId, 'month', currency);
    const year = amount(planId, 'year', currency);
    return month === undefined || year === undefined ? undefined : { month, year };
  };
  return {
    checkoutEnabled: read.checkoutEnabled,
    lockedCurrency: read.lockedCurrency,
    currency: effectiveBillingCurrency(read.lockedCurrency, read.timeZone),
    plans: read.plans.map(({ planId, plan }) => {
      const usd = amounts(planId, 'usd');
      const cad = amounts(planId, 'cad');
      return {
        planId,
        name: plan.name,
        maxItems: plan.limits.maxItems,
        maxMembers: plan.limits.maxMembers,
        prices: { ...(usd === undefined ? {} : { usd }), ...(cad === undefined ? {} : { cad }) },
      };
    }),
  };
}
