import { attachItemPhotoInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { attachItemPhoto as run } from '../service/photos';

/** Manifest: class `write`, company-scoped with `manage_item_photos` (every member, D-094). */
export const attachItemPhoto = defineCallable({
  name: 'attachItemPhoto',
  input: attachItemPhotoInputSchema,
  handler: ({ company, input }) => run(company, input),
});
