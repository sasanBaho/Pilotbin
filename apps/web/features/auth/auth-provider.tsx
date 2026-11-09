'use client';

import { onIdTokenChanged, type User } from 'firebase/auth';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { getFirebaseAuth } from '../../lib/firebase/client';
import {
  ensureProfile,
  isSignUpInProgress,
  refreshIdToken,
  tokenEmailVerified,
} from './api/auth-client';

export type AuthState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'signed_out' }
  | { status: 'signed_in'; user: User; emailVerified: boolean };

const AuthContext = createContext<AuthState>({ status: 'loading' });
/** Goes up on every signed-in auth event, so a refused Firestore listener can try again. */
const TokenEpochContext = createContext(0);

/**
 * One auth listener for the whole app. `onIdTokenChanged` (not onAuthStateChanged) also fires
 * after a forced token refresh, so verifying the email updates state without a reload.
 * ensureProfile runs once per (user, verification state): first sign-in, then after verifying,
 * but never mid-sign-up (see isSignUpInProgress).
 *
 * `emailVerified` is what the ID token says, since that is what the rules read (D-170).
 * `user.reload()` (the check-email watch, D-108) fires this listener with the account verified
 * but the old token: then a fresh token is fetched, once per account and verification, and the
 * user stays unverified (on /check-email) until it arrives.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [tokenEpoch, setTokenEpoch] = useState(0);
  const ensuredFor = useRef<string | null>(null);
  const refreshedFor = useRef<string | null>(null);
  const latestEvent = useRef(0);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;

    function signedIn(user: User, emailVerified: boolean) {
      setState({ status: 'signed_in', user, emailVerified });
      setTokenEpoch((epoch) => epoch + 1);
      const key = `${user.uid}:${String(emailVerified)}`;
      // During sign-up the token has no name yet; signUpWithEmail ensures the profile itself.
      if (ensuredFor.current !== key && !isSignUpInProgress()) {
        ensuredFor.current = key;
        // Non-blocking: createCompany ensures the profile again in its own transaction.
        ensureProfile().catch(() => {
          ensuredFor.current = null;
        });
      }
    }

    try {
      unsubscribe = onIdTokenChanged(getFirebaseAuth(), (user) => {
        const event = ++latestEvent.current;
        if (user === null) {
          ensuredFor.current = null;
          refreshedFor.current = null;
          setState({ status: 'signed_out' });
          return;
        }
        // An unverified account: its token can't say otherwise.
        if (!user.emailVerified) {
          signedIn(user, false);
          return;
        }
        void tokenEmailVerified(user)
          .catch(() => false)
          .then((tokenVerified) => {
            if (event !== latestEvent.current) return; // a newer event decides
            if (tokenVerified) {
              refreshedFor.current = null;
              signedIn(user, true);
              return;
            }
            signedIn(user, false);
            if (refreshedFor.current === user.uid) return; // tried once: no refresh loop
            refreshedFor.current = user.uid;
            // The fresh token fires this listener again. Offline: stays unverified (safe).
            refreshIdToken(user).catch(() => undefined);
          });
      });
    } catch {
      setState({ status: 'error' }); // invalid public config: fail closed
    }
    return () => unsubscribe?.();
  }, []);

  return (
    <AuthContext value={state}>
      <TokenEpochContext value={tokenEpoch}>{children}</TokenEpochContext>
    </AuthContext>
  );
}

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

export function useTokenEpoch(): number {
  return useContext(TokenEpochContext);
}
