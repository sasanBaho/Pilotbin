import { createCheckoutSessionInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createCheckoutSession as run } from '../service/billing-sessions';
import { STRIPE_SECRET_KEY } from '../stripe-config';
import { billingDeps } from './billing-deps';

/** Manifest: class `billing`, company-scoped with `manage_billing` (managers), D-178 §7.1. */
export const createCheckoutSession = defineCallable({
  name: 'createCheckoutSession',
  input: createCheckoutSessionInputSchema,
  secrets: [STRIPE_SECRET_KEY],
  handler: ({ company, auth, input }) => run(company, auth, input, billingDeps),
});
