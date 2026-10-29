import { updateExpectedArrivalInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateExpectedArrival as run } from '../service/orders';

/** Manifest: class `write`, company-scoped with `manage_purchasing` (managers, D-125). */
export const updateExpectedArrival = defineCallable({
  name: 'updateExpectedArrival',
  input: updateExpectedArrivalInputSchema,
  handler: ({ company, input }) => run(company, input),
});
