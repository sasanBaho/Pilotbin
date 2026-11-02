import { downloadImportReportInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { downloadImportReport as run } from '../service/preview';

/** Manifest: class `read`, company-scoped with `import_data` (a read-only company still can). */
export const downloadImportReport = defineCallable({
  name: 'downloadImportReport',
  input: downloadImportReportInputSchema,
  handler: ({ company, input }) => run(company, input),
});
