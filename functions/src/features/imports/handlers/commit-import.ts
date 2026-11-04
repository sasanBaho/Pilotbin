import { commitImportInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { commitImport as run } from '../service/commit';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §7, D-153). */
export const commitImport = defineCallable({
  name: 'commitImport',
  input: commitImportInputSchema,
  handler: ({ company, input }) => run(company, input),
});
