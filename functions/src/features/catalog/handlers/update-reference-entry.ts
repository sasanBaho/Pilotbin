import { updateReferenceEntryInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateReferenceEntry as updateReferenceEntryService } from '../service/reference-data';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-073). */
export const updateReferenceEntry = defineCallable({
  name: 'updateReferenceEntry',
  input: updateReferenceEntryInputSchema,
  handler: ({ company, input, requestId }) =>
    updateReferenceEntryService(company, input, requestId),
});
