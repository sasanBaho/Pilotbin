import { inviteMemberInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { inviteMember as inviteMemberService } from '../service/invite-member';

/** Manifest: class `write`, company-scoped with `manage_members` (managers only, D-067). */
export const inviteMember = defineCallable({
  name: 'inviteMember',
  input: inviteMemberInputSchema,
  handler: ({ company, auth, input, requestId }) =>
    inviteMemberService(company, auth, input, requestId),
});
