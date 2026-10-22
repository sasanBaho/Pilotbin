import { itemStatusResultSchema, itemTargetSchema, type CompanyId } from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

export const archiveItem = (companyId: CompanyId, id: string) =>
  invoke('archiveItem', itemTargetSchema, itemStatusResultSchema, { companyId, id });

export const restoreItem = (companyId: CompanyId, id: string) =>
  invoke('restoreItem', itemTargetSchema, itemStatusResultSchema, { companyId, id });
