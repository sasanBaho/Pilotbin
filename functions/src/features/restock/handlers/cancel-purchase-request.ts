import { cancelPurchaseRequestInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { cancelPurchaseRequest as cancel } from '../service/restock';

/**
 * Manifest: class `write`, company-scoped with `cancel_own_request` (every member; the service
 * allows the reporter or a manager, D-125).
 */
export const cancelPurchaseRequest = defineCallable({
  name: 'cancelPurchaseRequest',
  input: cancelPurchaseRequestInputSchema,
  handler: ({ company, input }) => cancel(company, input),
});
