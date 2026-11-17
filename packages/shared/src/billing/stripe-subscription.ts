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
  /**
   * A change Stripe has scheduled (D-196): the subscription schedule's next phase, its price's
   * lookup key and when it starts. Null: no change is scheduled. Absent: the schedule couldn't be
   * read this time, so what is stored stays as it is.
   */
  scheduledChange?: { lookupKey: string | null; atMs: number } | null;
}

/** The parts of the stored subscription the mapping reads. */
export interface StoredBilling {
  status: SubscriptionStatus;
  graceEndsAtMs: number | null;
  lastPaymentFailureAtMs: number | null;
  /**
   * The paid plan stored for this subscription, if any. An ended subscription whose price is no
   * longer one of ours (a lookup key removed later) still ends, on this plan (2026-11-16).
   */
  plan?: { planId: PaidPlanId; interval: BillingInterval; currency: BillingCurrency } | null;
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
  /** The scheduled plan change (D-196); null removes it; absent leaves the stored one. */
  scheduledChange?: { planId: PaidPlanId; planInterval: BillingInterval; atMs: number } | null;
}

export type StripeSync =
  /**
   * `incomplete`: the first payment hasn't succeeded (incomplete, incomplete_expired).
   * `ended_unknown_price`: an ended subscription on a price that isn't ours, with no paid plan
   * stored to end. Either way, change nothing.
   */
  | { kind: 'ignore'; reason: 'incomplete' | 'ended_unknown_price' }
  /** A price that isn't one of ours, or a currency we don't sell in: refuse, so Stripe retries. */
  | { kind: 'error'; reason: 'unknown_price' | 'unknown_currency' | 'no_period' }
  /** `unexpected`: unpaid or paused, which our Stripe settings should never produce (logged). */
  | { kind: 'apply'; fields: StripeBillingFields; unexpected: boolean };

const DAY_MS = 24 * 60 * 60 * 1000;
/** Stripe statuses that still bill; every other (canceled, unpaid, paused) ends ours. */
const LIVE_STRIPE_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due']);

/**
 * The plan a scheduled change moves to (D-196), from the schedule's next phase. Null when nothing
 * is scheduled, when the next phase's price isn't one of ours, or when it keeps the same plan and
 * interval (a phase that only moves the billing date). Undefined: unknown this time (keep).
 */
function scheduledChangeOf(
  view: StripeSubscriptionView,
  current: { planId: PaidPlanId; interval: BillingInterval },
): StripeBillingFields['scheduledChange'] {
  if (view.scheduledChange === undefined) return undefined;
  if (view.scheduledChange === null) return null;
  const next = parsePriceLookupKey(view.scheduledChange.lookupKey);
  if (next === null) return null;
  if (next.planId === current.planId && next.interval === current.interval) return null;
  return { planId: next.planId, planInterval: next.interval, atMs: view.scheduledChange.atMs };
}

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
  const ended = !LIVE_STRIPE_STATUSES.has(view.status);
  const known =
    view.items.find((candidate) => parsePriceLookupKey(candidate.lookupKey) !== null) ?? null;
  const knownPlan = parsePriceLookupKey(known?.lookupKey);
  const viewCurrency = view.currency.toLowerCase();
  let item = known;
  let plan = knownPlan;
  let currency: BillingCurrency | null = isBillingCurrency(viewCurrency) ? viewCurrency : null;
  if (ended && (item === null || plan === null || currency === null)) {
    // Ending needs no price: it ends on the plan we stored. Nothing stored: nothing to end.
    if (!stored.plan) return { kind: 'ignore', reason: 'ended_unknown_price' };
    item = item ?? view.items[0] ?? null;
    plan = plan ?? { planId: stored.plan.planId, interval: stored.plan.interval };
    currency = currency ?? stored.plan.currency;
  }
  if (item === null || plan === null) return { kind: 'error', reason: 'unknown_price' };
  if (currency === null) return { kind: 'error', reason: 'unknown_currency' };

  const scheduledChange = scheduledChangeOf(view, plan);
  const base = {
    ...(scheduledChange === undefined ? {} : { scheduledChange }),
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
          // An ended subscription has nothing left to change.
          scheduledChange: null,
          canceledAtMs: view.canceledAtMs ?? ended,
          currentPeriodEndMs: Math.min(ended, nowMs),
        },
      };
    }
  }
}
