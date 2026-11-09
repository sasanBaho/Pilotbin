'use client';

import { TERMS_VERSION } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { useRetryOnNewToken } from '../use-retry-on-new-token';

export type TermsAcceptance =
  | { state: 'loading' }
  | { state: 'error' }
  /** `agreedVersion`: what the profile records (null: never agreed, or no profile yet). */
  | { state: 'ready'; accepted: boolean; agreedVersion: string | null };

/** What users/{uid} says about the profile's agreement (D-171); `ensureProfile` writes it. */
export function termsFromProfile(data: unknown): {
  accepted: boolean;
  agreedVersion: string | null;
} {
  const value = (data as { termsVersion?: unknown } | undefined)?.termsVersion;
  const agreedVersion = typeof value === 'string' ? value : null;
  return { accepted: agreedVersion === TERMS_VERSION, agreedVersion };
}

/**
 * Live: whether the signed-in user has agreed to the Terms and Privacy version in force (rules:
 * users/{uid} is self-read, verified only). Null uid: no read. A missing profile reads as not
 * agreed: agreeing creates it. Refused once with an old token, it listens again (D-170).
 */
export function useTermsAcceptance(uid: string | null): TermsAcceptance {
  const [acceptance, setAcceptance] = useState<TermsAcceptance>({ state: 'loading' });
  const { attempt, opened } = useRetryOnNewToken();

  useEffect(() => {
    setAcceptance({ state: 'loading' });
    if (uid === null) return undefined;
    const refused = opened();
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'users', uid),
        (snapshot) => {
          setAcceptance({ state: 'ready', ...termsFromProfile(snapshot.data()) });
        },
        () => {
          if (!refused()) setAcceptance({ state: 'error' });
        },
      );
    } catch {
      setAcceptance({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [uid, attempt, opened]);

  return acceptance;
}
