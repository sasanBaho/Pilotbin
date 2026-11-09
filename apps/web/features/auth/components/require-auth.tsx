'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { ROUTES } from '../../../lib/routes/app-routes';
import { LoadErrorScreen, LoadingScreen } from '../../company/components/access-screens';
import { signedInDestination } from '../../invite/redirects';
import { useAuth } from '../auth-provider';
import { TermsGate } from './terms-gate';

type Destination = string | null;

/** Where a given auth state must go instead of rendering the page (null = render it). */
export function redirectFor(
  state: ReturnType<typeof useAuth>,
  options: { requireVerified: boolean },
): Destination {
  if (state.status === 'signed_out') return ROUTES.login;
  if (state.status === 'signed_in' && options.requireVerified && !state.emailVerified) {
    return ROUTES.checkEmail;
  }
  return null;
}

/**
 * Client-side route guard. UX only: what a page can read is decided by Firestore rules and
 * callables, never by this component (S-2, S-3). Verified pages also wait for the Terms
 * agreement (D-171); /check-email (requireVerified false) does not.
 */
export function RequireAuth({
  children,
  requireVerified = true,
}: {
  children: ReactNode;
  requireVerified?: boolean;
}) {
  const state = useAuth();
  const router = useRouter();
  const destination = redirectFor(state, { requireVerified });

  useEffect(() => {
    if (destination !== null) router.replace(destination);
  }, [destination, router]);

  if (state.status === 'error') return <LoadErrorScreen />;
  if (state.status === 'loading' || destination !== null) return <LoadingScreen />;
  return requireVerified ? <TermsGate>{children}</TermsGate> : <>{children}</>;
}

/**
 * For /login and /signup: a signed-in user is sent onward instead of seeing the form: to a
 * pending invite if there is a valid one, else onboarding (D-068).
 */
export function RedirectIfSignedIn({ children }: { children: ReactNode }) {
  const state = useAuth();
  const router = useRouter();
  const destination = signedInDestination(state);

  useEffect(() => {
    if (destination !== null) router.replace(destination);
  }, [destination, router]);

  if (state.status === 'loading' || destination !== null) return <LoadingScreen />;
  return <>{children}</>;
}
