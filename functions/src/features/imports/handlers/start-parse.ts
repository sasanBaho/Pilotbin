import { startParseInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { startParse as run } from '../service/import-jobs';

/**
 * Manifest: class `write`, company-scoped with `import_data`. Reads the file within a 60 s budget,
 * so the function has 1 GiB and 120 s (D-133 §4).
 */
export const startParse = defineCallable({
  name: 'startParse',
  input: startParseInputSchema,
  handler: ({ company, input }) => run(company, input),
  runtime: { memory: '1GiB', timeoutSeconds: 120 },
});
