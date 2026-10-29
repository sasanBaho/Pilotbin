import {
  companyLifecycleInputSchema,
  companyLifecycleResultSchema,
  type CompanyId,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** Deactivate the company (D-120): read-only for everyone, off the company list. Managers. */
export const deactivateCompany = (companyId: CompanyId) =>
  invoke('deactivateCompany', companyLifecycleInputSchema, companyLifecycleResultSchema, {
    companyId,
  });

/** Reactivate it (D-120): refused while Pilotbin has suspended the company. Managers. */
export const reactivateCompany = (companyId: CompanyId) =>
  invoke('reactivateCompany', companyLifecycleInputSchema, companyLifecycleResultSchema, {
    companyId,
  });
