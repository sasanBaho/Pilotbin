'use client';

import { useRef, useState, type ReactNode } from 'react';

import { PrivacyLink, TermsLink } from '../../../components/legal-links';
import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { PageFrame } from '../../../components/ui/page-frame';
import { LoadErrorScreen, LoadingScreen } from '../../company/components/access-screens';
import { acceptTerms } from '../api/auth-client';
import { useAuth } from '../auth-provider';
import { useTermsAcceptance } from '../queries/use-terms-acceptance';
import { SignOutButton } from './sign-out-button';

export const TERMS_MESSAGES = {
  title: 'Before you continue',
  firstTime: 'To use Pilotbin, please read and agree to our Terms and Privacy Policy.',
  updated: "We've updated our Terms and Privacy Policy. Please read them and agree to continue.",
  failed: "We couldn't save that. Check your connection and try again.",
} as const;

/**
 * Blocks the rest of the app until the signed-in, verified user has agreed to the Terms and
 * Privacy version in force (D-171): Google sign-ins, invitees and existing accounts, and everyone
 * again after a version change. UX only, like RequireAuth; the agreement itself is recorded by
 * `ensureProfile` on the server. Anyone else (signed out, unverified, still loading) passes
 * through to the guards that handle them, so /check-email and the D-170 token wait are untouched.
 */
export function TermsGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const verified = auth.status === 'signed_in' && auth.emailVerified;
  const acceptance = useTermsAcceptance(verified ? auth.user.uid : null);

  if (!verified) return <>{children}</>;
  if (acceptance.state === 'loading') return <LoadingScreen />;
  if (acceptance.state === 'error') return <LoadErrorScreen />;
  if (acceptance.accepted) return <>{children}</>;
  return <TermsAcceptScreen updated={acceptance.agreedVersion !== null} />;
}

/** The one-time screen: the links, "I agree", and a way out. */
export function TermsAcceptScreen({ updated }: { updated: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);

  async function onAgree() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      // The profile listener above opens the app once the agreement is recorded.
      await acceptTerms();
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <PageFrame title={TERMS_MESSAGES.title}>
      {failed ? <FormAlert tone="error">{TERMS_MESSAGES.failed}</FormAlert> : null}
      <p className="text-fg">{updated ? TERMS_MESSAGES.updated : TERMS_MESSAGES.firstTime}</p>
      <ul className="flex flex-col gap-1">
        <li className="flex min-h-11 items-center">
          <TermsLink>Terms of service</TermsLink>
        </li>
        <li className="flex min-h-11 items-center">
          <PrivacyLink>Privacy Policy</PrivacyLink>
        </li>
      </ul>
      <Button busy={busy} onClick={() => void onAgree()}>
        {busy ? 'Saving…' : 'I agree'}
      </Button>
      <SignOutButton variant="link" />
    </PageFrame>
  );
}
