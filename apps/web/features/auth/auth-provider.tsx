'use client';

import { onIdTokenChanged, type User } from 'firebase/auth';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { getFirebaseAuth } from '../../lib/firebase/client';
import { ensureProfile, isSignUpInProgress } from './api/auth-client';

export type AuthState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'signed_out' }
  | { status: 'signed_in'; user: User; emailVerified: boolean };

const AuthContext = createContext<AuthState>({ status: 'loading' });

/**
 * One auth listener for the whole app. `onIdTokenChanged` (not onAuthStateChanged) also fires
 * after a forced token refresh, so verifying the email updates state without a reload.
 * ensureProfile runs once per (user, verification state): first sign-in, then after verifying,
 * but never mid-sign-up (see isSignUpInProgress).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const ensuredFor = useRef<string | null>(null);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onIdTokenChanged(getFirebaseAuth(), (user) => {
        if (user === null) {
          ensuredFor.current = null;
          setState({ status: 'signed_out' });
          return;
        }
        setState({ status: 'signed_in', user, emailVerified: user.emailVerified });
        const key = `${user.uid}:${String(user.emailVerified)}`;
        // During sign-up the token has no name yet; signUpWithEmail ensures the profile itself.
        if (ensuredFor.current !== key && !isSignUpInProgress()) {
          ensuredFor.current = key;
          // Non-blocking: createCompany ensures the profile again in its own transaction.
          ensureProfile().catch(() => {
            ensuredFor.current = null;
          });
        }
      });
    } catch {
      setState({ status: 'error' }); // invalid public config: fail closed
    }
    return () => unsubscribe?.();
  }, []);

  return <AuthContext value={state}>{children}</AuthContext>;
}

export function useAuth(): AuthState {
  return useContext(AuthContext);
}
