import type {
  EnsureProfileInput,
  EnsureProfileResult,
  ResetPasswordForm,
  SignInForm,
  SignUpForm,
} from '@pilotbin/shared';
import {
  resetPasswordFormSchema,
  signInFormSchema,
  signUpFormSchema,
  TERMS_VERSION,
} from '@pilotbin/shared';
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  getAdditionalUserInfo,
  GoogleAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';

import { forgetUser, track } from '../../../lib/analytics/analytics';
import { getFirebaseAuth, getFunctionsClient } from '../../../lib/firebase/client';
import { ROUTES } from '../../../lib/routes/app-routes';
import { clearPendingInvite } from '../../invite/pending-invite';
import { clearPendingItem } from '../../scan/pending-item';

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
  track('sign_up', { method: 'password' });
  // The email is what the user needs next, so it never waits on the profile. A failed
  // ensureProfile is retried by the AuthProvider on the next token event (and by createCompany);
  // then the agreement ticked here isn't recorded, and the accept screen asks once (D-171).
  await sendEmailVerification(user, verificationSettings());
  await ensureProfile({ acceptTermsVersion: TERMS_VERSION, acceptedVia: 'signup' }).catch(
    () => undefined,
  );
  return user;
}

export async function signInWithEmail(form: SignInForm): Promise<User> {
  const { email, password } = signInFormSchema.parse(form);
  const { user } = await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
  track('login', { method: 'password' });
  return user;
}

/** Not testable against real Google until pilotbin-dev exists (D-039); emulator uses a fake IdP. */
export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(getFirebaseAuth(), provider);
  // Google signs a new person up and a returning one in, through the same popup.
  track(getAdditionalUserInfo(credential)?.isNewUser === true ? 'sign_up' : 'login', {
    method: 'google',
  });
  return credential.user;
}

/**
 * Signs out and forgets any pending invite (D-068), unless the invite page itself is switching
 * account ("Use a different account", or after INVITE_EMAIL_MISMATCH).
 */
export async function signOutUser(
  options: { keepPendingInvite?: boolean; keepPendingItem?: boolean } = {},
): Promise<void> {
  if (options.keepPendingInvite !== true) clearPendingInvite();
  // The scanned item (D-179) likewise, unless its not-found screen is switching account.
  if (options.keepPendingItem !== true) clearPendingItem();
  forgetUser();
  await signOut(getFirebaseAuth());
}

/** Which sign-in methods the account has, for the re-authentication dialog (D-064, D-068). */
export function signInMethods(user: User): { password: boolean; google: boolean } {
  const ids = user.providerData.map((provider) => provider.providerId);
  return { password: ids.includes('password'), google: ids.includes('google.com') };
}

/** Re-authenticates with the account's password; `auth_time` becomes now. */
export async function reauthenticateWithPassword(user: User, password: string): Promise<void> {
  if (user.email === null) throw new Error('This account has no email address.');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
}

/** Re-authenticates with Google; `auth_time` becomes now. */
export async function reauthenticateWithGoogle(user: User): Promise<void> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await reauthenticateWithPopup(user, provider);
}

/**
 * Forces a new ID token. After re-authentication this is what carries the new `auth_time` to
 * the server; the SDK would otherwise keep sending the cached token with the old one.
 */
export async function refreshIdToken(user: User): Promise<void> {
  await user.getIdToken(true);
}

/**
 * What the ID token itself says about the email (D-170). The rules and callables read the token's
 * `email_verified`, not `user.emailVerified`, which `reload()` updates without a new token.
 */
export async function tokenEmailVerified(user: User): Promise<boolean> {
  return (await user.getIdTokenResult()).claims['email_verified'] === true;
}

export async function resendVerification(user: User): Promise<void> {
  await sendEmailVerification(user, verificationSettings());
}

/**
 * Re-reads the account only (no new ID token), for the check-email page's watch (D-108): cheap
 * enough to repeat; `refreshUser` then refreshes the token once it says verified.
 */
export async function reloadVerified(user: User): Promise<boolean> {
  await user.reload();
  return user.emailVerified;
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

/**
 * ensureProfile calls still running, by signed-in uid and input. The AuthProvider and the
 * check-email panel can ask at the same moment for the same person; their two transactions on
 * users/{uid} then wait on each other (in the emulator, until its lock timeout). Overlapping calls
 * with the same uid and input share one request instead. Nothing is kept once it settles: the next
 * call runs again, and a failure reaches every caller waiting on it, then the next call retries.
 * The input is part of the key so that "I agree" (acceptTermsVersion) never joins a plain call and
 * loses its acceptance; another person never shares a call; with no signed-in user, no sharing.
 */
const ensureProfileInFlight = new Map<string, Promise<EnsureProfileResult>>();

export function ensureProfile(input: EnsureProfileInput = {}): Promise<EnsureProfileResult> {
  const uid = getFirebaseAuth().currentUser?.uid;
  if (uid === undefined) return callEnsureProfile(input);
  const key = `${uid}\u0000${JSON.stringify(input)}`;
  const running = ensureProfileInFlight.get(key);
  if (running !== undefined) return running;
  const call = callEnsureProfile(input).finally(() => {
    ensureProfileInFlight.delete(key);
  });
  ensureProfileInFlight.set(key, call);
  return call;
}

async function callEnsureProfile(input: EnsureProfileInput): Promise<EnsureProfileResult> {
  const callable = httpsCallable<EnsureProfileInput, EnsureProfileResult>(
    getFunctionsClient(),
    'ensureProfile',
  );
  return (await callable(input)).data;
}

/** "I agree" on the accept screen: records the version in force on the profile (D-171, D-190). */
export async function acceptTerms(): Promise<void> {
  await ensureProfile({ acceptTermsVersion: TERMS_VERSION, acceptedVia: 'screen' });
}
