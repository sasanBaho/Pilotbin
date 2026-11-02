import { deleteImportTemplateInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { deleteImportTemplate as run } from '../service/templates';

/** Manifest: class `write`, company-scoped with `import_data` (managers only, D-133 §5.3). */
export const deleteImportTemplate = defineCallable({
  name: 'deleteImportTemplate',
  input: deleteImportTemplateInputSchema,
  handler: ({ company, input }) => run(company, input),
});
