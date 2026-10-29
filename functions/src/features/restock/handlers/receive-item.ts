import { receiveItemInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { receiveItem as run } from '../service/orders';

/** Manifest: class `write`, company-scoped with `receive_items` (every member, D-125). */
export const receiveItem = defineCallable({
  name: 'receiveItem',
  input: receiveItemInputSchema,
  handler: ({ company, input }) => run(company, input),
});
