import { createImportJobInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createImportJob as run } from '../service/import-jobs';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §9). */
export const createImportJob = defineCallable({
  name: 'createImportJob',
  input: createImportJobInputSchema,
  handler: ({ company, input }) => run(company, input),
});
