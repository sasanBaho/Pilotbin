'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { ensureProfile, refreshUser, resendVerification } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';
import { readPendingInvite } from '../../invite/pending-invite';
import { afterSignIn, checkEmailDestination } from '../../invite/redirects';
import { useAuth } from '../auth-provider';
import { SignOutButton } from './sign-out-button';

export const RESEND_COOLDOWN_SECONDS = 60;
export const NOT_VERIFIED_YET =
  "Your email isn't verified yet. Open the link in the email we sent, then try again.";

export const CHECK_EMAIL_MESSAGES = {
  /**
   * With a pending invite (D-104). The invite is kept in this tab only (D-068), so another
   * browser can't continue to it. This tab doesn't notice the verification by itself: it moves on
   * when "I've verified my email" is tapped.
   */
  keepTab:
    "Keep this tab open. After you verify, come back here and tap “I've verified my email” to go on to your invitation. If you verify in another browser, open your invite link again there.",
  spam: "Can't find the email? Check your spam folder.",
  sent: 'We sent a new verification email.',
  cooldown: (seconds: number) => `You can send another email in ${String(seconds)} s.`,
} as const;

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
      setMessage({ tone: 'success', text: CHECK_EMAIL_MESSAGES.sent });
    } catch (error) {
      setMessage({ tone: 'error', text: authErrorMessage('verify', error) ?? NOT_VERIFIED_YET });
    }
  }

  // Read from this tab's storage, as stored by the invite page; nothing is written here.
  const invited = readPendingInvite() !== null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg">
        We sent a verification link to <strong>{user.email}</strong>. Open it, then come back here.
      </p>
      {invited ? <p className="text-fg">{CHECK_EMAIL_MESSAGES.keepTab}</p> : null}
      <p className="text-fg-muted">{CHECK_EMAIL_MESSAGES.spam}</p>
      {message ? <FormAlert tone={message.tone}>{message.text}</FormAlert> : null}
      <Button disabled={checking} onClick={() => void onCheck()}>
        {checking ? 'Checking…' : "I've verified my email"}
      </Button>
      <Button variant="secondary" disabled={cooldown > 0} onClick={() => void onResend()}>
        Send again
      </Button>
      {cooldown > 0 ? (
        <p className="text-sm text-fg-muted">{CHECK_EMAIL_MESSAGES.cooldown(cooldown)}</p>
      ) : null}
      <SignOutButton variant="link" />
    </div>
  );
}
