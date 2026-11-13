import { z } from 'zod';

import { TERMS_VERSION } from '../constants/legal';

export const DISPLAY_NAME_MAX_LENGTH = 80;

/** Trimmed, NFKC-normalized, single-spaced display name (DATABASE_SCHEMA §3.1). */
export const displayNameSchema = z
  .string()
  .transform((value) => value.normalize('NFKC').replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, { error: 'Enter your name.' })
      .max(DISPLAY_NAME_MAX_LENGTH, {
        error: `Use at most ${String(DISPLAY_NAME_MAX_LENGTH)} characters.`,
      }),
  );

/**
 * How a person agreed to the Terms and Privacy policy (D-190): the box at sign-up, or "I agree" on
 * the accept screen. Recorded with the version and the time, as the legal review asks.
 */
export const TERMS_ACCEPTANCE_METHODS = ['signup', 'screen'] as const;
export type TermsAcceptanceMethod = (typeof TERMS_ACCEPTANCE_METHODS)[number];

/**
 * Everything about the account comes from the verified ID token (D-033). The one input is the
 * caller agreeing to the Terms and Privacy policy (D-171): only the version in force is accepted,
 * so a page loaded before a new version can't record agreement to the old one, with how they
 * agreed (`acceptedVia`, D-190), which only comes with an agreement.
 */
export const ensureProfileInputSchema = z
  .strictObject({
    acceptTermsVersion: z.literal(TERMS_VERSION).optional(),
    acceptedVia: z.enum(TERMS_ACCEPTANCE_METHODS).optional(),
  })
  .refine((input) => input.acceptedVia === undefined || input.acceptTermsVersion !== undefined, {
    error: 'acceptedVia comes only with acceptTermsVersion.',
  });
export type EnsureProfileInput = z.infer<typeof ensureProfileInputSchema>;

export const ensureProfileResultSchema = z.strictObject({
  status: z.enum(['created', 'updated', 'unchanged']),
  emailVerified: z.boolean(),
  /** The version the profile records agreement to, or null (D-171). */
  termsVersion: z.string().nullable(),
});
export type EnsureProfileResult = z.infer<typeof ensureProfileResultSchema>;

/**
 * Display name for a new profile: the token's `name` (sign-up form or Google), else the email's
 * local part, so attribution snapshots (`…ByName`) are never empty.
 */
export function initialDisplayName(tokenName: unknown, email: string): string {
  const fromToken = displayNameSchema.safeParse(tokenName);
  if (fromToken.success) return fromToken.data;
  const localPart = email.split('@')[0] ?? '';
  const fromEmail = displayNameSchema.safeParse(localPart);
  return fromEmail.success ? fromEmail.data : 'User';
}
