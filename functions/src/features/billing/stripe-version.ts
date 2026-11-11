/**
 * The Stripe API version every Pilotbin call uses (D-178 §5): pinned, so a package update can't
 * change what the API returns. The version stripe 23.0.1 is typed for; the webhook endpoint in
 * Stripe must be created with the same one. No imports: the operator tools use it too.
 */
export const STRIPE_API_VERSION = '2026-09-30.endive';

/** Test mode only until billing slice 4 (owner, 2026-11-10): `sk_test_` or `rk_test_`. */
export const TEST_MODE_KEY = /^(sk|rk)_test_[A-Za-z0-9]{10,}$/;
export const LIVE_MODE_KEY = /^(sk|rk)_live_/;
