import { exportDataInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { exportData as run } from '../service/export-data';

/**
 * Manifest: class `export`, company-scoped with `export_data` (managers). Up to 70,000 changes are
 * read and the workbook built in memory within a 240 s budget, so the function has 1 GiB, 300 s
 * and one request per instance (D-173).
 */
export const exportData = defineCallable({
  name: 'exportData',
  input: exportDataInputSchema,
  handler: ({ company, input }) => run(company, input),
  runtime: { memory: '1GiB', timeoutSeconds: 300, concurrency: 1 },
});
