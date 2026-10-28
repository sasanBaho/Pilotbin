import { z } from 'zod';

import { companyIdSchema } from './ids';

/**
 * Deactivate and reactivate a company (D-120). The input names only the company: who acts, and
 * whether they may, comes from the server. `changed: false` when it was already so (nothing
 * written).
 */
export const companyLifecycleInputSchema = z.strictObject({ companyId: companyIdSchema });
export type CompanyLifecycleInput = z.input<typeof companyLifecycleInputSchema>;

export const companyLifecycleResultSchema = z.strictObject({
  status: z.enum(['active', 'deactivated']),
  changed: z.boolean(),
});
export type CompanyLifecycleResult = z.infer<typeof companyLifecycleResultSchema>;
