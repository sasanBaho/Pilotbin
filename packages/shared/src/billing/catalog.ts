/**
 * The paid plans' Stripe catalogue (D-178): one product, six prices, each with two currencies
 * (USD by default, CAD as a currency option). Prices are found by their **lookup key**, the same
 * in Stripe's test and live modes, so no price ID is ever copied into code or Firestore. Plan
 * limits stay data (`plans/{planId}`, D-016); only this naming is code.
 */
export const PAID_PLAN_IDS = ['starter', 'ultra', 'premium'] as const;
export type PaidPlanId = (typeof PAID_PLAN_IDS)[number];

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/**
 * USD for everyone, and the same numbers in CAD for Canadian customers (owner, 2026-11-10): a
 * CAD price is a deliberately lower effective price, not a conversion.
 */
export const BILLING_CURRENCIES = ['usd', 'cad'] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

export function isPaidPlanId(value: unknown): value is PaidPlanId {
  return typeof value === 'string' && (PAID_PLAN_IDS as readonly string[]).includes(value);
}

export function isBillingCurrency(value: unknown): value is BillingCurrency {
  return typeof value === 'string' && (BILLING_CURRENCIES as readonly string[]).includes(value);
}

/** `starter_monthly` … `premium_yearly`: the lookup key the owner gives each price. */
export function priceLookupKey(planId: PaidPlanId, interval: BillingInterval): string {
  return `${planId}_${interval === 'month' ? 'monthly' : 'yearly'}`;
}

export const ALL_PRICE_LOOKUP_KEYS: readonly string[] = PAID_PLAN_IDS.flatMap((planId) =>
  BILLING_INTERVALS.map((interval) => priceLookupKey(planId, interval)),
);

/** The plan and interval a price's lookup key names, or null for any other key. */
export function parsePriceLookupKey(
  key: string | null | undefined,
): { planId: PaidPlanId; interval: BillingInterval } | null {
  const match = /^([a-z]+)_(monthly|yearly)$/.exec(key ?? '');
  if (match === null || !isPaidPlanId(match[1])) return null;
  return { planId: match[1], interval: match[2] === 'monthly' ? 'month' : 'year' };
}

/** Checkout keeps the remaining trial only when at least this much of it is left (Stripe: 2 days). */
export const MIN_CARRIED_TRIAL_MS = 2 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;

/** How long a manager's Checkout holds the company's slot (and Stripe's session lives). */
export const CHECKOUT_HOLD_MS = 30 * 60 * 1000;
