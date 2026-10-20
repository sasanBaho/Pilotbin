import { PASSWORD_MIN_LENGTH } from '@pilotbin/shared';

/**
 * Maps Firebase Auth error codes to user messages. Credential failures share one message so the
 * UI never tells an attacker whether an account exists (SECURITY T-11, T-21).
 */
export type AuthAction = 'sign_in' | 'sign_up' | 'google' | 'reset' | 'verify';

export const AUTH_MESSAGES = {
  badCredentials: 'Email or password is incorrect.',
  signUpBlocked:
    "We couldn't create an account with this email. If you already have one, sign in or reset your password.",
  weakPassword: `Choose a stronger password (at least ${String(PASSWORD_MIN_LENGTH)} characters).`,
  /** Require enforcement: an older password below the policy must be replaced before sign-in. */
  passwordUpgrade: `Your password no longer meets our requirements (at least ${String(PASSWORD_MIN_LENGTH)} characters). Use “Forgot your password?” to set a new one.`,
  tooManyRequests: 'Too many attempts. Wait a few minutes and try again.',
  network: "Couldn't reach the server. Check your connection and try again.",
  googleConflict:
    'This email is already registered with a password. Sign in with your email and password.',
  generic: 'Something went wrong. Please try again.',
} as const;

const CREDENTIAL_CODES = new Set([
  'auth/invalid-credential',
  'auth/invalid-login-credentials',
  'auth/wrong-password',
  'auth/user-not-found',
  'auth/user-disabled',
  'auth/invalid-email',
]);

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

/** Returns null when the error should not be shown (e.g. the user closed the Google popup). */
export function authErrorMessage(action: AuthAction, error: unknown): string | null {
  const code = codeOf(error);
  if (code === 'auth/too-many-requests') return AUTH_MESSAGES.tooManyRequests;
  if (code === 'auth/network-request-failed') return AUTH_MESSAGES.network;

  switch (action) {
    case 'sign_in':
      if (code === 'auth/password-does-not-meet-requirements') return AUTH_MESSAGES.passwordUpgrade;
      return CREDENTIAL_CODES.has(code) ? AUTH_MESSAGES.badCredentials : AUTH_MESSAGES.generic;
    case 'sign_up':
      if (code === 'auth/email-already-in-use' || code === 'auth/invalid-email') {
        return AUTH_MESSAGES.signUpBlocked;
      }
      if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
        return AUTH_MESSAGES.weakPassword;
      }
      return AUTH_MESSAGES.generic;
    case 'google':
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }
      if (code === 'auth/account-exists-with-different-credential') {
        return AUTH_MESSAGES.googleConflict;
      }
      return AUTH_MESSAGES.generic;
    case 'reset':
      // Unknown accounts are reported as success by the caller; never say "no such user".
      return CREDENTIAL_CODES.has(code) ? null : AUTH_MESSAGES.generic;
    case 'verify':
      return AUTH_MESSAGES.generic;
  }
}
