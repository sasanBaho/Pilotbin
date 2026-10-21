import type { AuthState } from '../auth/auth-provider';
import { ROUTES } from '../../lib/routes/app-routes';
import { readPendingInvite } from './pending-invite';

/**
 * Where a page sends the user instead of rendering (null = render it), for the pages that take
 * part in the invite flow (D-068). Each is used by its component and by the loop test, which
 * walks every auth state and pending-invite state through these functions.
 *
 * The only automatic destination that leads to /invite/ is "verified, with a valid pending
 * invite", and /invite/ never sends a verified user anywhere automatically, so no cycle exists.
 */

/** Where a verified user goes once signed in: the pending invite, else onboarding. */
export function afterSignIn(): string {
  return readPendingInvite() === null ? ROUTES.onboarding : ROUTES.invite;
}

/** /login/ and /signup/ (RedirectIfSignedIn). */
export function signedInDestination(state: AuthState): string | null {
  if (state.status !== 'signed_in') return null;
  return state.emailVerified ? afterSignIn() : ROUTES.checkEmail;
}

/** /check-email/ (inside RequireAuth with requireVerified={false}). */
export function checkEmailDestination(state: AuthState): string | null {
  if (state.status === 'signed_in' && state.emailVerified) return afterSignIn();
  return null;
}

/** /onboarding/ for a verified user (RequireAuth handles the rest). */
export function onboardingDestination(): string | null {
  return readPendingInvite() === null ? null : ROUTES.invite;
}

/** /invite/: only an unverified user is moved (to verify first); everything else renders. */
export function inviteDestination(state: AuthState): string | null {
  return state.status === 'signed_in' && !state.emailVerified ? ROUTES.checkEmail : null;
}
