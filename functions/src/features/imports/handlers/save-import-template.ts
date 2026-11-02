import { saveImportTemplateInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { saveImportTemplate as run } from '../service/templates';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §5.3). */
export const saveImportTemplate = defineCallable({
  name: 'saveImportTemplate',
  input: saveImportTemplateInputSchema,
  handler: ({ company, input }) => run(company, input),
});
