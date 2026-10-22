import { createReferenceEntryInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createReferenceEntry as createReferenceEntryService } from '../service/reference-data';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-073). */
export const createReferenceEntry = defineCallable({
  name: 'createReferenceEntry',
  input: createReferenceEntryInputSchema,
  handler: ({ company, input, requestId }) =>
    createReferenceEntryService(company, input, requestId),
});
