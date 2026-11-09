import {
  EXPORT_CALL_TIMEOUT_MS,
  exportDataInputSchema,
  exportDataResultSchema,
  type CompanyId,
  type ExportHistoryChoice,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/**
 * exportData (D-173): the workbook comes back in the answer. Waits as long as the function may
 * run (300 s); the requestId is the dialog's, one per Export press.
 */
export const exportData = (
  companyId: CompanyId,
  choice: { history: ExportHistoryChoice; includeArchived: boolean },
  requestId: string,
) =>
  invoke(
    'exportData',
    exportDataInputSchema,
    exportDataResultSchema,
    { companyId, requestId, ...choice },
    { timeoutMs: EXPORT_CALL_TIMEOUT_MS },
  );
