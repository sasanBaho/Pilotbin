'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  PASSWORD_MIN_LENGTH,
  signUpFormSchema,
  type SignUpForm as SignUpValues,
} from '@pilotbin/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { PrivacyLink, TermsLink } from '../../../components/legal-links';
import { Button } from '../../../components/ui/button';
import { ErrorIcon } from '../../../components/ui/text-field';
import { FormAlert } from '../../../components/ui/form-alert';
import { PasswordField } from '../../../components/ui/password-field';
import { TextField } from '../../../components/ui/text-field';
import { signUpWithEmail } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';

export const TERMS_LABEL = 'I agree to the Terms and Privacy Policy';

/**
 * Creates the account and sends the verification email; the guard then shows /check-email. The
 * account is created only once the Terms and Privacy box is ticked (D-171).
 */
export function SignUpForm() {
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignUpValues>({
    resolver: zodResolver(signUpFormSchema),
    defaultValues: { displayName: '', email: '', password: '', acceptTerms: false },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      await signUpWithEmail(values);
    } catch (error) {
      setFormError(authErrorMessage('sign_up', error));
    }
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}
      <TextField
        label="Your name"
        autoComplete="name"
        hint="Shown to your team next to the changes you make."
        error={errors.displayName?.message}
        {...register('displayName')}
      />
      <TextField
        label="Email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <PasswordField
        label="Password"
        autoComplete="new-password"
        hint={`At least ${String(PASSWORD_MIN_LENGTH)} characters.`}
        error={errors.password?.message}
        {...register('password')}
      />
      <div className="flex flex-col gap-1">
        <label className="flex min-h-11 items-start gap-3 text-base text-fg">
          <input
            type="checkbox"
            aria-label={TERMS_LABEL}
            className="mt-0.5 size-5 flex-none accent-primary"
            aria-invalid={errors.acceptTerms ? true : undefined}
            aria-describedby={errors.acceptTerms ? 'sign-up-terms-error' : undefined}
            {...register('acceptTerms')}
          />
          <span>
            I agree to the <TermsLink /> and <PrivacyLink />
          </span>
        </label>
        {errors.acceptTerms?.message ? (
          <p
            id="sign-up-terms-error"
            className="flex items-start gap-1 text-sm font-medium text-danger"
          >
            <ErrorIcon />
            {errors.acceptTerms.message}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Creating account…' : 'Create account'}
      </Button>
    </form>
  );
}
