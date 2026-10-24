import { createUploadIntentInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createUploadIntent as run } from '../service/photos';

/** Manifest: class `write`, company-scoped with `manage_item_photos` (every member, D-094). */
export const createUploadIntent = defineCallable({
  name: 'createUploadIntent',
  input: createUploadIntentInputSchema,
  handler: ({ company, input }) => run(company, input),
});
