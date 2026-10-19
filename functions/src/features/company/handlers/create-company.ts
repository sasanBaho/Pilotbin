import { createCompanyInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { createCompany as createCompanyService } from '../service/create-company';

/** Manifest: class `account`, auth required, not company-scoped (the company does not exist yet). */
export const createCompany = defineCallable({
  name: 'createCompany',
  input: createCompanyInputSchema,
  handler: ({ auth, input }) => createCompanyService(auth, input),
});
