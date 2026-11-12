'use client';

import type { User } from 'firebase/auth';
import { useCallback, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { FormAlert } from '../../components/ui/form-alert';
import { PasswordField } from '../../components/ui/password-field';
import { callableErrorCode } from '../../lib/errors/callable-error';
import {
  reauthenticateWithGoogle,
  reauthenticateWithPassword,
  refreshIdToken,
  signInMethods,
} from '../auth/api/auth-client';

/** Thrown when the person closes the "Confirm it's you" dialog: the action is simply not done. */
export class ReauthCancelled extends Error {
  override readonly name = 'ReauthCancelled';
}

export const STILL_NOT_CONFIRMED =
  "We still couldn't confirm your sign-in. Sign out and sign in again, then try once more.";

const WRONG_PASSWORD = new Set([
  'auth/wrong-password',
  'auth/invalid-credential',
  'auth/invalid-login-credentials',
]);

function reauthMessage(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && WRONG_PASSWORD.has(code)) return "That password isn't right.";
  if (code === 'auth/too-many-requests') return 'Too many attempts. Try again later.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'The Google window was closed. Try again.';
  }
  if (code === 'auth/popup-blocked') return 'Allow pop-ups for this site, then try again.';
  if (code === 'auth/network-request-failed') {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  return "We couldn't confirm your sign-in. Try again.";
}

/**
 * Reactive re-authentication for sensitive member actions (D-064; D-067 amendment e; D-068
 * decision 7). `run(action)` calls the action; if the server answers RECENT_SIGN_IN_REQUIRED it
 * asks the person to confirm their sign-in, then **force-refreshes the ID token** (otherwise the
 * old auth_time is sent again), then retries the action exactly once. A second
 * RECENT_SIGN_IN_REQUIRED reaches the caller, which shows STILL_NOT_CONFIRMED. Closing the
 * dialog rejects with ReauthCancelled.
 */
/** Why the dialog asks, by default (the members page's sensitive actions). */
export const MEMBERS_REAUTH_REASON =
  'For your security, confirm your sign-in to change roles, remove members or invite a manager.';

export function useRecentSignIn(user: User, reason: string = MEMBERS_REAUTH_REASON) {
  const [open, setOpen] = useState(false);
  const pending = useRef<((confirmed: boolean) => void) | null>(null);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (error) {
        if (callableErrorCode(error) !== 'RECENT_SIGN_IN_REQUIRED') throw error;
        const confirmed = await new Promise<boolean>((resolve) => {
          pending.current = resolve;
          setOpen(true);
        });
        if (!confirmed) throw new ReauthCancelled();
        await refreshIdToken(user);
        return action();
      }
    },
    [user],
  );

  const finish = (confirmed: boolean) => {
    setOpen(false);
    pending.current?.(confirmed);
    pending.current = null;
  };

  const dialog = (
    <ReauthDialog
      open={open}
      user={user}
      reason={reason}
      onConfirmed={() => {
        finish(true);
      }}
      onCancel={() => {
        finish(false);
      }}
    />
  );
  return { run, dialog };
}

function ReauthDialog({
  open,
  user,
  reason,
  onConfirmed,
  onCancel,
}: {
  open: boolean;
  user: User;
  reason: string;
  onConfirmed: () => void;
  onCancel: () => void;
}) {
  const methods = signInMethods(user);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const attempt = async (confirm: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await confirm();
      setPassword('');
      onConfirmed();
    } catch (error) {
      setMessage(reauthMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password === '') {
      setMessage('Enter your password.');
      return;
    }
    void attempt(() => reauthenticateWithPassword(user, password));
  };

  const cancel = () => {
    setPassword('');
    setMessage(null);
    onCancel();
  };

  return (
    <Dialog open={open} title="Confirm it's you" onCancel={cancel}>
      <p className="text-fg">{reason}</p>
      {message ? <FormAlert tone="error">{message}</FormAlert> : null}
      {methods.password || !methods.google ? (
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <PasswordField
            label="Password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />
          <Button type="submit" busy={busy}>
            {busy ? 'Confirming…' : 'Confirm'}
          </Button>
        </form>
      ) : null}
      {methods.google ? (
        <Button
          variant={methods.password ? 'secondary' : 'primary'}
          busy={busy && !methods.password}
          disabled={busy}
          onClick={() => void attempt(() => reauthenticateWithGoogle(user))}
        >
          Continue with Google
        </Button>
      ) : null}
      <Button variant="link" disabled={busy} onClick={cancel}>
        Cancel
      </Button>
    </Dialog>
  );
}
