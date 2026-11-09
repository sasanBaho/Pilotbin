import { ensureProfileInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { ensureProfile as ensureProfileService } from '../service/ensure-profile';

/** Manifest: class `account`, auth required — the wrapper guarantees `auth` is non-null here. */
export const ensureProfile = defineCallable({
  name: 'ensureProfile',
  input: ensureProfileInputSchema,
  handler: ({ auth, input }) => ensureProfileService(auth, input),
});
