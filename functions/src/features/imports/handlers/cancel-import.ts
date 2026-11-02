import { cancelImportInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { cancelImport as run } from '../service/import-jobs';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §7). */
export const cancelImport = defineCallable({
  name: 'cancelImport',
  input: cancelImportInputSchema,
  handler: ({ company, input }) => run(company, input),
});
