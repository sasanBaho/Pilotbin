import { updateCompanySettingsInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateCompanySettings as updateCompanySettingsService } from '../service/update-company-settings';

/** Manifest: class `write`, company-scoped with `manage_settings` (managers only, D-067). */
export const updateCompanySettings = defineCallable({
  name: 'updateCompanySettings',
  input: updateCompanySettingsInputSchema,
  handler: ({ company, input, requestId }) =>
    updateCompanySettingsService(company, input, requestId),
});
