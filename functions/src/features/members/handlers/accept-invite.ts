import { acceptInviteInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { acceptInvite as acceptInviteService } from '../service/accept-invite';

/** Manifest: class `account`, auth required, not company-scoped (the caller is not a member yet). */
export const acceptInvite = defineCallable({
  name: 'acceptInvite',
  input: acceptInviteInputSchema,
  handler: ({ auth, input, requestId }) => acceptInviteService(auth, input, requestId),
});
