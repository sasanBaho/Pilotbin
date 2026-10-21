import { revokeInviteInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { revokeInvite as revokeInviteService } from '../service/revoke-invite';

/** Manifest: class `account` (works in every access mode), `manage_members` (D-067). */
export const revokeInvite = defineCallable({
  name: 'revokeInvite',
  input: revokeInviteInputSchema,
  handler: ({ company, input, requestId }) => revokeInviteService(company, input, requestId),
});
