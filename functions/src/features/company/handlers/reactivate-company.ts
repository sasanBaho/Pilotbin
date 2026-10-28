import { companyLifecycleInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { setCompanyStatus } from '../service/company-lifecycle';

/**
 * Manifest: class `lifecycle`, company-scoped with `deactivate_company` (managers only). Refused
 * with ENTITLEMENT_BLOCKED while an operator has suspended the company (D-120).
 */
export const reactivateCompany = defineCallable({
  name: 'reactivateCompany',
  input: companyLifecycleInputSchema,
  handler: ({ company, requestId }) => setCompanyStatus(company, 'active', requestId),
});
