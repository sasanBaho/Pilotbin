import { getBillingPlansInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { getBillingPlans as run } from '../service/billing-sessions';
import { STRIPE_SECRET_KEY } from '../stripe-config';
import { billingDeps } from './billing-deps';

/** Manifest: class `billing`, company-scoped with `manage_billing` (managers), D-178 §15. */
export const getBillingPlans = defineCallable({
  name: 'getBillingPlans',
  input: getBillingPlansInputSchema,
  secrets: [STRIPE_SECRET_KEY],
  handler: ({ company }) => run(company, billingDeps),
});
