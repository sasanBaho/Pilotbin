import { leaveCompanyInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { leaveCompany as leaveCompanyService } from '../service/change-membership';

/** Manifest: class `account`, company-scoped with `view_inventory` (any active member, D-067). */
export const leaveCompany = defineCallable({
  name: 'leaveCompany',
  input: leaveCompanyInputSchema,
  handler: ({ company, requestId }) => leaveCompanyService(company, requestId),
});
