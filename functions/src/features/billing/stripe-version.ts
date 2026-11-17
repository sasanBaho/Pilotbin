/**
 * The Stripe API version every Pilotbin call uses (D-178 §5): pinned, so a package update can't
 * change what the API returns. The version stripe 23.0.1 is typed for; the webhook endpoint in
 * Stripe must be created with the same one. No imports: the operator tools use it too.
 */
export const STRIPE_API_VERSION = '2026-09-30.endive';

/** A Stripe test-mode key: `sk_test_` or `rk_test_`. */
export const TEST_MODE_KEY = /^(sk|rk)_test_[A-Za-z0-9]{10,}$/;
/** A Stripe live-mode key: `sk_live_` or `rk_live_`. */
export const LIVE_MODE_KEY = /^(sk|rk)_live_[A-Za-z0-9]{10,}$/;

/**
 * The only project that charges real cards (D-199, owner 2026-11-16). Every other project
 * (pilotbin-dev, which is also staging, and the emulator) takes test keys only.
 */
export const LIVE_STRIPE_PROJECTS: readonly string[] = ['pilotbin-prod'];

export type StripeKeyProblem =
  | 'stripe_key_missing'
  /** A live key outside production: it could charge real cards from staging. */
  | 'stripe_live_key_refused'
  /** A test key in production: anyone could "pay" with a test card. */
  | 'stripe_test_key_refused';

/** Why this key can't be used in this project, or null when it can. */
export function stripeKeyProblem(
  project: string | undefined,
  key: string | undefined,
): StripeKeyProblem | null {
  const live = project !== undefined && LIVE_STRIPE_PROJECTS.includes(project);
  const value = key ?? '';
  if (live) {
    if (LIVE_MODE_KEY.test(value)) return null;
    return TEST_MODE_KEY.test(value) ? 'stripe_test_key_refused' : 'stripe_key_missing';
  }
  if (TEST_MODE_KEY.test(value)) return null;
  return /^(sk|rk)_live_/.test(value) ? 'stripe_live_key_refused' : 'stripe_key_missing';
}
