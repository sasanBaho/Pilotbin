import { updateCompanyInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateCompany as updateCompanyService } from '../service/update-company';

/**
 * Manifest: class `write`, company-scoped with `manage_settings` (managers only). The wrapper
 * resolves the company context and the access mode before the handler runs (D-058, D-059).
 */
export const updateCompany = defineCallable({
  name: 'updateCompany',
  input: updateCompanyInputSchema,
  handler: ({ company, input, requestId }) => updateCompanyService(company, input, requestId),
});
