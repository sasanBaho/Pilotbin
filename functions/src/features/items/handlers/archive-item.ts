import { itemTargetSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { setItemStatus } from '../service/items';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-075). */
export const archiveItem = defineCallable({
  name: 'archiveItem',
  input: itemTargetSchema,
  handler: ({ company, input, requestId }) => setItemStatus(company, input, 'archived', requestId),
});
