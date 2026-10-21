import { removeMemberInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { removeMember as removeMemberService } from '../service/change-membership';

/** Manifest: class `account` (works in every access mode), `manage_members` (D-067). */
export const removeMember = defineCallable({
  name: 'removeMember',
  input: removeMemberInputSchema,
  handler: ({ company, auth, input, requestId }) =>
    removeMemberService(company, auth, input, requestId),
});
