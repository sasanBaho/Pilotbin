import type { SubscriptionStatus } from '../schemas/documents';
import type { BillingCurrency, BillingInterval } from './catalog';

/**
 * Premium covers up to 3 companies (D-200, owner 2026-11-16): a Premium company (the sponsor)
 * includes up to 2 more, created by its managers. A covered company carries a copy of the
 * sponsor's billing fields, so every access check, which reads only the company's own
 * subscription, treats it as Premium without knowing about the sponsor. Pure.
 */

export const PREMIUM_PLAN_ID = 'premium';
/** Companies one Premium subscription includes besides its own. */
export const MAX_COVERED_COMPANIES = 2;

/** The billing fields a covered company copies from its sponsor. Times are epoch ms. */
export interface PremiumBillingState {
  status: SubscriptionStatus;
  planId: string;
  planInterval: BillingInterval | null;
  currency: BillingCurrency | null;
  currentPeriodStartMs: number | null;
  currentPeriodEndMs: number | null;
  cancelAtPeriodEnd: boolean;
  canceledAtMs: number | null;
  graceEndsAtMs: number | null;
  lastPaymentFailureAtMs: number | null;
}

/** Premium, and still paid: active, or past due inside its grace period. */
export function premiumIsLive(state: PremiumBillingState, nowMs: number): boolean {
  if (state.planId !== PREMIUM_PLAN_ID) return false;
  if (state.status === 'active') return true;
  return state.status === 'past_due' && state.graceEndsAtMs !== null && state.graceEndsAtMs > nowMs;
}

/**
 * What a covered company's subscription says, given its sponsor's (the sponsor's own Stripe
 * status, never its operator suspension). While the sponsor is Premium, active or past due, the
 * copy follows it (renewals, the grace period, cancel-at-period-end). Otherwise (cancelled,
 * unpaid, a plan other than Premium, or no paid plan at all) the copy has ended now: read-only,
 * data kept, until Premium is back.
 */
export function coveredCopy(sponsor: PremiumBillingState, nowMs: number): PremiumBillingState {
  const premium = sponsor.planId === PREMIUM_PLAN_ID;
  if (premium && (sponsor.status === 'active' || sponsor.status === 'past_due')) {
    return { ...sponsor };
  }
  const endedMs = Math.min(nowMs, sponsor.canceledAtMs ?? nowMs);
  return {
    status: 'canceled',
    planId: PREMIUM_PLAN_ID,
    planInterval: premium ? sponsor.planInterval : null,
    currency: premium ? sponsor.currency : null,
    currentPeriodStartMs: premium ? sponsor.currentPeriodStartMs : null,
    currentPeriodEndMs: endedMs,
    cancelAtPeriodEnd: false,
    canceledAtMs: endedMs,
    graceEndsAtMs: null,
    lastPaymentFailureAtMs: null,
  };
}

/** A company that might include another: its subscription and company as the creation reads. */
export interface SponsorCandidate {
  companyId: string;
  companyStatus: string;
  createdAtMs: number;
  /** Its own subscription status (operator suspension shows as `suspended`). */
  billing: PremiumBillingState;
  coversCount: number;
  /** It is itself covered by another company (its Premium is a copy): never a sponsor. */
  covered: boolean;
}

/**
 * The company whose Premium includes the next one (D-200 §3): Premium and still paid, an active
 * company, not suspended, not itself covered, with a free place. The oldest first; ties by ID.
 * Null when there is none.
 */
export function chooseSponsor(
  candidates: readonly SponsorCandidate[],
  nowMs: number,
): SponsorCandidate | null {
  const eligible = candidates.filter(
    (c) =>
      c.companyStatus === 'active' &&
      !c.covered &&
      c.coversCount < MAX_COVERED_COMPANIES &&
      premiumIsLive(c.billing, nowMs),
  );
  eligible.sort((a, b) => a.createdAtMs - b.createdAtMs || (a.companyId < b.companyId ? -1 : 1));
  return eligible[0] ?? null;
}
