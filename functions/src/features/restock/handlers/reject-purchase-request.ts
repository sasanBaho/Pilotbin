import { rejectPurchaseRequestInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { rejectPurchaseRequest as reject } from '../service/restock';

/** Manifest: class `write`, company-scoped with `manage_purchasing` (managers, D-125). */
export const rejectPurchaseRequest = defineCallable({
  name: 'rejectPurchaseRequest',
  input: rejectPurchaseRequestInputSchema,
  handler: ({ company, input }) => reject(company, input),
});
