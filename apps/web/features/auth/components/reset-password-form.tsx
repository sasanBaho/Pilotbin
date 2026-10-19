'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { resetPasswordFormSchema, type ResetPasswordForm as ResetValues } from '@pilotbin/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { sendPasswordReset } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';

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
