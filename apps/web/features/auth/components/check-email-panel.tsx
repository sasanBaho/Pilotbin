'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { ensureProfile, refreshUser, resendVerification } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';
import { afterSignIn, checkEmailDestination } from '../../invite/redirects';
import { useAuth } from '../auth-provider';
import { SignOutButton } from './sign-out-button';

export const RESEND_COOLDOWN_SECONDS = 60;
export const NOT_VERIFIED_YET =
  "Your email isn't verified yet. Open the link in the email we sent, then try again.";

/** Shown to signed-in, unverified users (rendered under RequireAuth requireVerified={false}). */
export function CheckEmailPanel() {
  const auth = useAuth();
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Verified: on to the pending invite if there is one, else onboarding (D-068).
  const destination = checkEmailDestination(auth);
  useEffect(() => {
    if (destination !== null) router.replace(destination);
  }, [destination, router]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => {
      setCooldown((seconds) => seconds - 1);
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [cooldown]);

  if (auth.status !== 'signed_in') return null;
  const { user } = auth;

  async function onCheck() {
    setChecking(true);
    setMessage(null);
    try {
      if (await refreshUser(user)) {
        // Decided now: the refreshed token may already have moved the effect above onward (to a
        // pending invite, which can be accepted and cleared before ensureProfile returns).
        const next = afterSignIn();
        await ensureProfile(); // refresh the server-side emailVerified mirror now
        if (mounted.current) router.replace(next);
      } else {
        setMessage({ tone: 'error', text: NOT_VERIFIED_YET });
      }
    } catch (error) {
      setMessage({ tone: 'error', text: authErrorMessage('verify', error) ?? NOT_VERIFIED_YET });
    } finally {
      setChecking(false);
    }
  }

  async function onResend() {
    setMessage(null);
    try {
      await resendVerification(user);
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setMessage({ tone: 'success', text: 'We sent a new verification email.' });
    } catch (error) {
      setMessage({ tone: 'error', text: authErrorMessage('verify', error) ?? NOT_VERIFIED_YET });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg">
        We sent a verification link to <strong>{user.email}</strong>. Open it, then come back here.
      </p>
      {message ? <FormAlert tone={message.tone}>{message.text}</FormAlert> : null}
      <Button disabled={checking} onClick={() => void onCheck()}>
        {checking ? 'Checking…' : "I've verified my email"}
      </Button>
      <Button variant="secondary" disabled={cooldown > 0} onClick={() => void onResend()}>
        {cooldown > 0 ? `Resend email (${String(cooldown)} s)` : 'Resend email'}
      </Button>
      <SignOutButton variant="link" />
    </div>
  );
}
