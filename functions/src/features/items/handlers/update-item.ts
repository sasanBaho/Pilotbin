import { updateItemInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateItem as updateItemService } from '../service/items';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-075). */
export const updateItem = defineCallable({
  name: 'updateItem',
  input: updateItemInputSchema,
  handler: ({ company, input, requestId }) => updateItemService(company, input, requestId),
});
