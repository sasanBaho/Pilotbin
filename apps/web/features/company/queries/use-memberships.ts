'use client';

import { membershipMirrorDocSchema, type CompanyId, type MemberRole } from '@pilotbin/shared';
import { collection, onSnapshot } from 'firebase/firestore';
import { useEffect, useRef, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { useTokenEpoch } from '../../auth/auth-provider';

export interface CompanyChoice {
  companyId: CompanyId;
  companyName: string;
  role: MemberRole;
  /** Deactivated by a manager (D-120): off the list, unless a manager shows them. */
  deactivated: boolean;
}

export type Memberships =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; companies: CompanyChoice[] };

/**
 * Turns `users/{uid}/memberships` documents into the companies the user may pick. Only
 * well-formed, active mirrors whose document ID matches their companyId are listed; the rest
 * are dropped. This list is a convenience: opening a company still goes through the /c gate,
 * which re-reads the member document, and the rules decide what can be read (S-2, S-3).
 */
export function companiesFromMirrors(docs: Array<{ id: string; data: unknown }>): CompanyChoice[] {
  const companies: CompanyChoice[] = [];
  for (const doc of docs) {
    const parsed = membershipMirrorDocSchema.safeParse(doc.data);
    if (!parsed.success) continue;
    const { companyId, companyName, role, status, companyStatus } = parsed.data;
    if (status !== 'active' || companyId !== doc.id) continue;
    companies.push({ companyId, companyName, role, deactivated: companyStatus === 'deactivated' });
  }
  return companies.sort((a, b) => a.companyName.localeCompare(b.companyName));
}

/**
 * Live list of the user's active companies (rules: users/{uid}/memberships is self-read). Null
 * uid: no read. A refused listener never retries by itself, so it is opened again once, when a
 * newer ID token arrives (D-170): at once if one came while it was being refused, else on the
 * next. A second refusal with the same token stays an error: no loop.
 */
export function useMemberships(uid: string | null): Memberships {
  const epoch = useTokenEpoch();
  const [memberships, setMemberships] = useState<Memberships>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const epochNow = useRef(epoch);
  epochNow.current = epoch;
  /** The token epoch the last refused listener was opened with. */
  const failedAt = useRef<number | null>(null);

  useEffect(() => {
    if (failedAt.current === null || failedAt.current === epoch) return;
    failedAt.current = null;
    setAttempt((n) => n + 1);
  }, [epoch]);

  useEffect(() => {
    setMemberships({ state: 'loading' });
    failedAt.current = null;
    if (uid === null) return undefined;
    const openedAt = epochNow.current;
    const refused = () => {
      if (epochNow.current !== openedAt) setAttempt((n) => n + 1);
      else {
        failedAt.current = openedAt;
        setMemberships({ state: 'error' });
      }
    };
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        collection(getDb(), 'users', uid, 'memberships'),
        (snapshot) => {
          setMemberships({
            state: 'ready',
            companies: companiesFromMirrors(
              snapshot.docs.map((d) => ({ id: d.id, data: d.data() })),
            ),
          });
        },
        refused,
      );
    } catch {
      setMemberships({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [uid, attempt]);

  return memberships;
}
