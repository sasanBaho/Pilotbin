import { resumeImportInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { resumeImport as run } from '../service/commit';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §7, D-153). */
export const resumeImport = defineCallable({
  name: 'resumeImport',
  input: resumeImportInputSchema,
  handler: ({ company, input }) => run(company, input),
});
