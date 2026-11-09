import { z } from 'zod';

import { displayNameSchema } from './profile';

/** SECURITY §2: length ≥ 10 (Firebase password policy enforces it server-side in the cloud). */
export const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 4096;

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address.' }).max(254));

export const signUpFormSchema = z.strictObject({
  displayName: displayNameSchema,
  email: emailSchema,
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, { error: `Use at least ${String(PASSWORD_MIN_LENGTH)} characters.` })
    .max(PASSWORD_MAX_LENGTH, { error: 'That password is too long.' }),
  /** The account is created only once this is ticked (D-171). */
  acceptTerms: z.boolean().refine((ticked) => ticked, {
    error: 'Tick the box to agree to the Terms and Privacy Policy.',
  }),
});
export type SignUpForm = z.input<typeof signUpFormSchema>;

export const signInFormSchema = z.strictObject({
  email: emailSchema,
  password: z
    .string()
    .min(1, { error: 'Enter your password.' })
    .max(PASSWORD_MAX_LENGTH, { error: 'That password is too long.' }),
});
export type SignInForm = z.input<typeof signInFormSchema>;

export const resetPasswordFormSchema = z.strictObject({
  email: emailSchema,
});
export type ResetPasswordForm = z.input<typeof resetPasswordFormSchema>;
