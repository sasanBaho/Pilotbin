import type {
  EnsureProfileResult,
  ResetPasswordForm,
  SignInForm,
  SignUpForm,
} from '@pilotbin/shared';
import { resetPasswordFormSchema, signInFormSchema, signUpFormSchema } from '@pilotbin/shared';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';

import { getFirebaseAuth, getFunctionsClient } from '../../../lib/firebase/client';
import { ROUTES } from '../../../lib/routes/app-routes';

/**
 * The one interface the UI uses for authentication. Email/password and Google sit behind the
 * same functions; components never import firebase/auth directly.
 */

/** Firebase's default hosted action page handles the link, then offers "Continue" (D-041). */
function verificationSettings() {
  return { url: `${window.location.origin}${ROUTES.checkEmail}` };
}

let signUpInProgress = false;

/**
 * True between account creation and the moment the ID token carries the display name. The
 * AuthProvider must not call ensureProfile then: the profile would be created with the
 * fallback name, and ensureProfile never overwrites a display name afterwards.
 */
export function isSignUpInProgress(): boolean {
  return signUpInProgress;
}

export async function signUpWithEmail(form: SignUpForm): Promise<User> {
  const { displayName, email, password } = signUpFormSchema.parse(form);
  signUpInProgress = true;
  let user: User;
  try {
    ({ user } = await createUserWithEmailAndPassword(getFirebaseAuth(), email, password));
    await updateProfile(user, { displayName });
    await user.getIdToken(true); // the token now carries `name`
  } finally {
    signUpInProgress = false;
  }
  // The email is what the user needs next, so it never waits on the profile. A failed
  // ensureProfile is retried by the AuthProvider on the next token event (and by createCompany).
  await sendEmailVerification(user, verificationSettings());
  await ensureProfile().catch(() => undefined);
  return user;
}

export async function signInWithEmail(form: SignInForm): Promise<User> {
  const { email, password } = signInFormSchema.parse(form);
  const { user } = await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
  return user;
}

/** Not testable against real Google until pilotbin-dev exists (D-039); emulator uses a fake IdP. */
export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const { user } = await signInWithPopup(getFirebaseAuth(), provider);
  return user;
}

export async function signOutUser(): Promise<void> {
  await signOut(getFirebaseAuth());
}

export async function resendVerification(user: User): Promise<void> {
  await sendEmailVerification(user, verificationSettings());
}

/** Re-reads the account (and token) so `emailVerified` reflects a link clicked elsewhere. */
export async function refreshUser(user: User): Promise<boolean> {
  await user.reload();
  await user.getIdToken(true);
  return user.emailVerified;
}

export async function sendPasswordReset(form: ResetPasswordForm): Promise<void> {
  const { email } = resetPasswordFormSchema.parse(form);
  await sendPasswordResetEmail(getFirebaseAuth(), email);
}

export async function ensureProfile(): Promise<EnsureProfileResult> {
  const callable = httpsCallable<Record<string, never>, EnsureProfileResult>(
    getFunctionsClient(),
    'ensureProfile',
  );
  return (await callable({})).data;
}
