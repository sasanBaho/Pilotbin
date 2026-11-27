import { customFieldTargetSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { deleteCustomField as deleteField } from '../service/custom-fields';

/**
 * Manifest: class `write`, company-scoped with `manage_catalog` (managers only). Only a field no
 * item has a value for (D-210).
 */
export const deleteCustomField = defineCallable({
  name: 'deleteCustomField',
  input: customFieldTargetSchema,
  handler: ({ company, input, requestId }) => deleteField(company, input, requestId),
});
