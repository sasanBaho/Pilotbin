import { createCompanyInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { TRIAL_CLAIM_HMAC_KEY } from '../../../core/secrets';
import { createCompany as createCompanyService } from '../service/create-company';

/** Manifest: class `account`, auth required, not company-scoped (the company does not exist yet). */
export const createCompany = defineCallable({
  name: 'createCompany',
  input: createCompanyInputSchema,
  handler: ({ auth, input }) => createCompanyService(auth, input),
  // Bound to this function only (SECURITY §10): the trial-claim HMAC key (D-057).
  secrets: [TRIAL_CLAIM_HMAC_KEY],
});
