import { z } from 'zod';

import { companyNameSchema, timeZoneSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * Company profile fields a manager may edit (D-058): name, time zone, phone, address. Everything
 * else on the company (ID, creation, creator, plan, status, access mode, deletion, settings,
 * counters, members, billing) is never accepted from a client.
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

export const COMPANY_PHONE_MAX_LENGTH = 30;

/** Free-form business phone: digits, spaces, + ( ) - . and an optional "ext"/"x" extension. */
export const companyPhoneSchema = boundedTextSchema(3, COMPANY_PHONE_MAX_LENGTH).pipe(
  z
    .string()
    .regex(/^\+?[0-9 ().-]{3,25}(?: ?(?:ext\.?|x) ?[0-9]{1,6})?$/i, {
      error: 'Enter a phone number using digits, spaces and + ( ) - .',
    })
    .refine((value) => /[0-9].*[0-9].*[0-9]/.test(value), { error: 'Enter a phone number.' }),
);

/** ISO 3166-1 alpha-2, upper case (e.g. "CA"). */
export const countryCodeSchema = z
  .string()
  .transform((value) => value.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/, { error: 'Use a two-letter country code.' }));

export const companyAddressSchema = z.strictObject({
  line1: boundedTextSchema(1, 100),
  line2: boundedTextSchema(1, 100).optional(),
  city: boundedTextSchema(1, 60),
  region: boundedTextSchema(1, 60).optional(),
  postalCode: boundedTextSchema(1, 12)
    .pipe(z.string().regex(/^[A-Za-z0-9 -]+$/, { error: 'Use letters, digits, spaces and -.' }))
    .optional(),
  country: countryCodeSchema,
});
export type CompanyAddress = z.output<typeof companyAddressSchema>;

/** The editable fields; `null` clears an optional field. */
export const companyProfileChangesSchema = z
  .strictObject({
    name: companyNameSchema.optional(),
    timezone: timeZoneSchema.optional(),
    phone: companyPhoneSchema.nullable().optional(),
    address: companyAddressSchema.nullable().optional(),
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
