import { updateMemberRoleInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateMemberRole as updateMemberRoleService } from '../service/change-membership';

/** Manifest: class `write`, company-scoped with `manage_members` (managers only, D-067). */
export const updateMemberRole = defineCallable({
  name: 'updateMemberRole',
  input: updateMemberRoleInputSchema,
  handler: ({ company, auth, input, requestId }) =>
    updateMemberRoleService(company, auth, input, requestId),
});
