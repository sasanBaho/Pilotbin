import { referenceEntryTargetSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { setReferenceEntryStatus } from '../service/reference-data';

/** Manifest: class `write`, company-scoped with `manage_catalog` (managers only, D-073). */
export const archiveReferenceEntry = defineCallable({
  name: 'archiveReferenceEntry',
  input: referenceEntryTargetSchema,
  handler: ({ company, input, requestId }) =>
    setReferenceEntryStatus(company, input, 'archived', requestId),
});
