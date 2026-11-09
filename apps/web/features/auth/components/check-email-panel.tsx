'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { ensureProfile, refreshUser, reloadVerified, resendVerification } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';
import { readPendingInvite } from '../../invite/pending-invite';
import { afterSignIn, checkEmailDestination } from '../../invite/redirects';
import { useAuth } from '../auth-provider';
import { useVerificationWatch } from '../use-verification-watch';
import { SignOutButton } from './sign-out-button';

export const RESEND_COOLDOWN_SECONDS = 60;
export const NOT_VERIFIED_YET =
  "Your email isn't verified yet. Open the link in the email we sent, then try again.";

/** How long the "verified" announcement stays before the page moves on (D-108). */
export const ANNOUNCE_MS = 1500;

export const CHECK_EMAIL_MESSAGES = {
  /**
   * With a pending invite (D-104). The invite is kept in this tab only (D-068), so another
   * browser can't continue to it. This tab notices the verification itself (D-108).
   */
  keepTab:
    "Keep this tab open. After you verify, you'll join automatically; if verifying elsewhere, open the invite link again.",
  verifiedToInvite: 'Your email is verified. Taking you to your invitation…',
  verified: 'Your email is verified. Taking you to Pilotbin…',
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
  // Noticed by the watch (D-108): announced, then on after ANNOUNCE_MS.
  const [noticed, setNoticed] = useState<string | null>(null);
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

  const signedIn = auth.status === 'signed_in' ? auth : null;
  useVerificationWatch(
    signedIn !== null && !signedIn.emailVerified && noticed === null,
    () => (signedIn === null ? Promise.resolve(false) : reloadVerified(signedIn.user)),
    () => {
      setNoticed(
        readPendingInvite() === null
          ? CHECK_EMAIL_MESSAGES.verified
          : CHECK_EMAIL_MESSAGES.verifiedToInvite,
      );
    },
  );

  // After the announcement: the same way on as the button (a fresh token, the profile mirror).
  useEffect(() => {
    if (noticed === null || signedIn === null) return undefined;
    const { user } = signedIn;
    const timer = setTimeout(() => {
      void (async () => {
        const next = afterSignIn();
        const verified = await refreshUser(user).catch(() => false);
        if (verified) await ensureProfile().catch(() => undefined);
        if (!mounted.current) return;
        // No fresh token (offline): stay here, with the watch and the button back (D-170).
        if (verified) router.replace(next);
        else setNoticed(null);
      })();
    }, ANNOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
    // Once per notice; the user object doesn't change while this page is open.
  }, [noticed]);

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
      {/* Always present, so the announcement is read when it fills (D-108). */}
      <p role="status" className="font-semibold text-success-fg empty:hidden">
        {noticed ?? ''}
      </p>
      <Button disabled={checking || noticed !== null} onClick={() => void onCheck()}>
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
