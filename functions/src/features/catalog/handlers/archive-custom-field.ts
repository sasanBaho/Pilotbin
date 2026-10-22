import { customFieldTargetSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { setCustomFieldStatus } from '../service/custom-fields';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-074). */
export const archiveCustomField = defineCallable({
  name: 'archiveCustomField',
  input: customFieldTargetSchema,
  handler: ({ company, input, requestId }) =>
    setCustomFieldStatus(company, input, 'archived', requestId),
});
