import { runPreviewInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { runPreview as run } from '../service/preview';

/**
 * Manifest: class `write`, company-scoped with `import_data`. Reads the file again within a 60 s
 * budget and classifies up to 5,000 rows, so it has 1 GiB and 120 s, as startParse (D-144).
 */
export const runPreview = defineCallable({
  name: 'runPreview',
  input: runPreviewInputSchema,
  handler: ({ company, input }) => run(company, input),
  runtime: { memory: '1GiB', timeoutSeconds: 120 },
});
