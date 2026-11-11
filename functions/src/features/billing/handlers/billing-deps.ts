import { systemClock } from '@pilotbin/shared';

import { appOriginFor, type BillingDeps } from '../service/billing-sessions';
import { STRIPE_SECRET_KEY, validateStripeKey } from '../stripe-config';
import { stripeGateway } from '../stripe-gateway';

/** The real Stripe (test-mode keys only until slice 4), the clock and this project's app. */
export const billingDeps: BillingDeps = {
  gateway: () => stripeGateway(validateStripeKey(STRIPE_SECRET_KEY.value())),
  clock: systemClock,
  appOrigin: () => appOriginFor(),
};
