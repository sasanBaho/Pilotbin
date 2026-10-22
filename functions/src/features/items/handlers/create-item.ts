import { createItemInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createItem as createItemService } from '../service/items';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-075). */
export const createItem = defineCallable({
  name: 'createItem',
  input: createItemInputSchema,
  handler: ({ company, input, requestId }) => createItemService(company, input, requestId),
});
