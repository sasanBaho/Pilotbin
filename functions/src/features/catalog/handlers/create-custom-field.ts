import { createCustomFieldInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createCustomField as createCustomFieldService } from '../service/custom-fields';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-074). */
export const createCustomField = defineCallable({
  name: 'createCustomField',
  input: createCustomFieldInputSchema,
  handler: ({ company, input, requestId }) => createCustomFieldService(company, input, requestId),
});
