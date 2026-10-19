import { z } from 'zod';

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

/** `ensureProfile` takes no input: everything comes from the verified ID token (D-033). */
export const ensureProfileInputSchema = z.strictObject({});
export type EnsureProfileInput = z.infer<typeof ensureProfileInputSchema>;

export const ensureProfileResultSchema = z.strictObject({
  status: z.enum(['created', 'updated', 'unchanged']),
  emailVerified: z.boolean(),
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
