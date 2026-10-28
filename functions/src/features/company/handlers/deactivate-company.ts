import { companyLifecycleInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { setCompanyStatus } from '../service/company-lifecycle';

/**
 * Manifest: class `lifecycle`, company-scoped with `deactivate_company` (managers only). Read-only
 * for everyone and hidden from the company list until a manager reactivates it (D-120).
 */
export const deactivateCompany = defineCallable({
  name: 'deactivateCompany',
  input: companyLifecycleInputSchema,
  handler: ({ company, requestId }) => setCompanyStatus(company, 'deactivated', requestId),
});
