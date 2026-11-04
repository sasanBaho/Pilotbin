import type { CompanyId } from '@pilotbin/shared';

import { newRequestId } from '../../lib/ids';
import { downloadImportReport } from './api/imports-client';

/**
 * Downloads an import's problem report (D-144, §17 Q10): the CSV comes back in the callable's
 * answer (audited, at most 2 MB, every cell already neutralized by the server) and is saved under
 * the server's name, `import-problems-YYYY-MM-DD.csv`, never the uploaded file's.
 */
export async function saveProblemReport(companyId: CompanyId, jobId: string): Promise<void> {
  const { fileName, csv } = await downloadImportReport(companyId, jobId, newRequestId());
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
}
