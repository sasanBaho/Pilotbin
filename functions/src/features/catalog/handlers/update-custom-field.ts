import { updateCustomFieldInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateCustomField as updateCustomFieldService } from '../service/custom-fields';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-074). */
export const updateCustomField = defineCallable({
  name: 'updateCustomField',
  input: updateCustomFieldInputSchema,
  handler: ({ company, input, requestId }) => updateCustomFieldService(company, input, requestId),
});
