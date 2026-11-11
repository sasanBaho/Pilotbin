import type { SubscriptionStatus } from '../schemas/documents';
import {
  isBillingCurrency,
  parsePriceLookupKey,
  type BillingCurrency,
  type BillingInterval,
  type PaidPlanId,
} from './catalog';

/**
 * A Stripe subscription as the webhook fetched it (D-178 §8.4), reduced to what billing needs.
 * Times are epoch ms. The functions' Stripe adapter builds it; nothing else of Stripe's object
 * reaches our code.
 */
export interface StripeSubscriptionView {
  id: string;
  customerId: string;
  /** Stripe's own status: active, trialing, past_due, canceled, unpaid, paused, incomplete… */
  status: string;
  currency: string;
  cancelAtPeriodEnd: boolean;
  /** Set when a cancellation is scheduled (flexible billing mode uses this, not the flag). */
  cancelAtMs: number | null;
  canceledAtMs: number | null;
  endedAtMs: number | null;
  trialEndMs: number | null;
  items: ReadonlyArray<{
    priceId: string;
    lookupKey: string | null;
    /** On the item since API 2025-03-31 (verified for 2026-10-28.endive). */
    currentPeriodStartMs: number | null;
    currentPeriodEndMs: number | null;
  }>;
}

/** The parts of the stored subscription the mapping reads. */
export interface StoredBilling {
  status: SubscriptionStatus;
  graceEndsAtMs: number | null;
  lastPaymentFailureAtMs: number | null;
}

/** What the webhook writes; `null` removes the field. */
export interface StripeBillingFields {
  status: SubscriptionStatus;
  planId: PaidPlanId;
  planInterval: BillingInterval;
  currency: BillingCurrency;
  currentPeriodStartMs: number | null;
  currentPeriodEndMs: number;
  cancelAtPeriodEnd: boolean;
  canceledAtMs: number | null;
  graceEndsAtMs: number | null;
  lastPaymentFailureAtMs: number | null;
  providerCustomerId: string;
  providerSubscriptionId: string;
  providerPriceId: string;
  providerStatus: string;
}

export type StripeSync =
  /** The first payment hasn't succeeded (incomplete, incomplete_expired): change nothing. */
  | { kind: 'ignore'; reason: 'incomplete' }
  /** A price that isn't one of ours, or a currency we don't sell in: refuse, so Stripe retries. */
  | { kind: 'error'; reason: 'unknown_price' | 'unknown_currency' | 'no_period' }
  /** `unexpected`: unpaid or paused, which our Stripe settings should never produce (logged). */
  | { kind: 'apply'; fields: StripeBillingFields; unexpected: boolean };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Maps the current Stripe subscription onto `billing/subscription` (D-178 §8.6). Pure, so the
 * whole table is unit-tested; the webhook applies it in one transaction.
 *
 * | Stripe | ours | also |
 * |---|---|---|
 * | active | active | period from the item; grace and failure cleared |
 * | trialing (our trial carried over) | active | paid through the trial's end |
 * | past_due | past_due | grace = first failure + graceDays, set once per failure run |
 * | canceled | canceled | ends now (or when it ended), so the resolver is read-only |
 * | unpaid, paused | canceled | flagged unexpected |
 * | incomplete, incomplete_expired | — | nothing changes |
 */
export function mapStripeSubscription(
  stored: StoredBilling,
  view: StripeSubscriptionView,
  nowMs: number,
  graceDays: number,
): StripeSync {
  if (view.status === 'incomplete' || view.status === 'incomplete_expired') {
    return { kind: 'ignore', reason: 'incomplete' };
  }
  const item =
    view.items.find((candidate) => parsePriceLookupKey(candidate.lookupKey) !== null) ?? null;
  const plan = parsePriceLookupKey(item?.lookupKey);
  if (item === null || plan === null) return { kind: 'error', reason: 'unknown_price' };
  const currency = view.currency.toLowerCase();
  if (!isBillingCurrency(currency)) return { kind: 'error', reason: 'unknown_currency' };

  const base = {
    planId: plan.planId,
    planInterval: plan.interval,
    currency,
    currentPeriodStartMs: item.currentPeriodStartMs,
    cancelAtPeriodEnd: view.cancelAtPeriodEnd || view.cancelAtMs !== null,
    canceledAtMs: null as number | null,
    graceEndsAtMs: null as number | null,
    lastPaymentFailureAtMs: null as number | null,
    providerCustomerId: view.customerId,
    providerSubscriptionId: view.id,
    providerPriceId: item.priceId,
    providerStatus: view.status,
  };
  const periodEnd = item.currentPeriodEndMs;

  switch (view.status) {
    case 'active':
      if (periodEnd === null) return { kind: 'error', reason: 'no_period' };
      return {
        kind: 'apply',
        unexpected: false,
        fields: { ...base, status: 'active', currentPeriodEndMs: periodEnd },
      };
    case 'trialing': {
      const end = view.trialEndMs ?? periodEnd;
      if (end === null) return { kind: 'error', reason: 'no_period' };
      return {
        kind: 'apply',
        unexpected: false,
        fields: { ...base, status: 'active', currentPeriodEndMs: end },
      };
    }
    case 'past_due': {
      if (periodEnd === null) return { kind: 'error', reason: 'no_period' };
      // The grace starts at the first failure we see and is never pushed later by a retry.
      const running = stored.status === 'past_due' && stored.graceEndsAtMs !== null;
      const failedAt = running ? (stored.lastPaymentFailureAtMs ?? nowMs) : nowMs;
      return {
        kind: 'apply',
        unexpected: false,
        fields: {
          ...base,
          status: 'past_due',
          currentPeriodEndMs: periodEnd,
          lastPaymentFailureAtMs: failedAt,
          graceEndsAtMs: running ? stored.graceEndsAtMs : nowMs + graceDays * DAY_MS,
        },
      };
    }
    default: {
      // canceled, and unpaid or paused (which our settings never produce): over now.
      const ended = view.endedAtMs ?? view.canceledAtMs ?? nowMs;
      return {
        kind: 'apply',
        unexpected: view.status !== 'canceled',
        fields: {
          ...base,
          status: 'canceled',
          cancelAtPeriodEnd: false,
          canceledAtMs: view.canceledAtMs ?? ended,
          currentPeriodEndMs: Math.min(ended, nowMs),
        },
      };
    }
  }
}
