import { getEntitlementInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { getEntitlement as getEntitlementService } from '../service/get-entitlement';

/** Manifest: class `billing`, company-scoped with `view_inventory` (any active member, D-067). */
export const getEntitlement = defineCallable({
  name: 'getEntitlement',
  input: getEntitlementInputSchema,
  handler: ({ company }) => getEntitlementService(company),
});
