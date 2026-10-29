import { markOrderedInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { markOrdered as run } from '../service/orders';

/** Manifest: class `write`, company-scoped with `manage_purchasing` (managers, D-125). */
export const markOrdered = defineCallable({
  name: 'markOrdered',
  input: markOrderedInputSchema,
  handler: ({ company, input }) => run(company, input),
});
