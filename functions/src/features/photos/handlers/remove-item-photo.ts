import { removeItemPhotoInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { removeItemPhoto as run } from '../service/photos';

/** Manifest: class `write`, company-scoped with `manage_item_photos` (every member, D-094). */
export const removeItemPhoto = defineCallable({
  name: 'removeItemPhoto',
  input: removeItemPhotoInputSchema,
  handler: ({ company, input }) => run(company, input),
});
