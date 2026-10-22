import { z } from 'zod';

import { companyNameSchema, timeZoneSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * Company profile fields a manager may edit (D-058, amended by D-070): name and time zone.
 * Everything else on the company (ID, creation, creator, plan, status, access mode, deletion,
 * settings, counters, members, billing) is never accepted from a client. Phone and address were
 * removed in D-070.
 */

/** NFKC, whitespace collapsed and trimmed; control characters are then rejected. */
function cleanText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

const NO_CONTROL = /^[^\p{Cc}\p{Cf}]*$/u;

/** A trimmed, bounded, single-line text field. */
export function boundedTextSchema(min: number, max: number) {
  return z
    .string()
    .transform(cleanText)
    .pipe(
      z
        .string()
        .min(min, { error: min === 1 ? 'Required.' : `Use at least ${String(min)} characters.` })
        .max(max, { error: `Use at most ${String(max)} characters.` })
        .regex(NO_CONTROL, { error: 'Contains characters that are not allowed.' }),
    );
}

/** The editable fields: name and time zone (D-058 as amended by D-070). */
export const companyProfileChangesSchema = z
  .strictObject({
    name: companyNameSchema.optional(),
    timezone: timeZoneSchema.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { error: 'Nothing to change.' });

/**
 * updateCompany input (D-058). `expectedVersion` is the company `version` the editor saw;
 * a different stored version is STALE_VERSION unless the change is already applied.
 */
export const updateCompanyInputSchema = z.strictObject({
  companyId: companyIdSchema,
  expectedVersion: z.number().int().min(1),
  changes: companyProfileChangesSchema,
});
export type UpdateCompanyInput = z.input<typeof updateCompanyInputSchema>;

export const updateCompanyResultSchema = z.strictObject({
  version: z.number().int().min(1),
  changed: z.boolean(),
});
export type UpdateCompanyResult = z.infer<typeof updateCompanyResultSchema>;
