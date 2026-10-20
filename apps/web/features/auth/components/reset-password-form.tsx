'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  PASSWORD_MIN_LENGTH,
  resetPasswordFormSchema,
  type ResetPasswordForm as ResetValues,
} from '@pilotbin/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { sendPasswordReset } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';

/** The new password is chosen on Firebase's hosted page (D-041), so the rule is stated here first. */
export const RESET_PASSWORD_RULE = `Your new password needs at least ${String(PASSWORD_MIN_LENGTH)} characters.`;

export const RESET_SENT_MESSAGE =
  'If an account exists for that email, we sent a link to reset the password. Check your inbox.';

/** The same confirmation whether or not the account exists (no enumeration, SECURITY T-21). */
export function ResetPasswordForm() {
  const [result, setResult] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ResetValues>({
    resolver: zodResolver(resetPasswordFormSchema),
    defaultValues: { email: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    setResult(null);
    try {
      await sendPasswordReset(values);
      setResult({ tone: 'success', text: RESET_SENT_MESSAGE });
    } catch (error) {
      const message = authErrorMessage('reset', error);
      setResult(
        message === null
          ? { tone: 'success', text: RESET_SENT_MESSAGE }
          : { tone: 'error', text: message },
      );
    }
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      <p className="text-fg-muted">
        We&apos;ll email you a link to choose a new password. {RESET_PASSWORD_RULE}
      </p>
      {result ? <FormAlert tone={result.tone}>{result.text}</FormAlert> : null}
      <TextField
        label="Email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Sending…' : 'Send reset link'}
      </Button>
    </form>
  );
}
