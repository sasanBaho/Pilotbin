import { createPortalSessionInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createPortalSession as run } from '../service/billing-sessions';
import { STRIPE_SECRET_KEY } from '../stripe-config';
import { billingDeps } from './billing-deps';

/** Manifest: class `billing`, company-scoped with `manage_billing` (managers), D-178 §7.2. */
export const createPortalSession = defineCallable({
  name: 'createPortalSession',
  input: createPortalSessionInputSchema,
  secrets: [STRIPE_SECRET_KEY],
  handler: ({ company, auth, input }) => run(company, auth, billingDeps, input.flow),
});
