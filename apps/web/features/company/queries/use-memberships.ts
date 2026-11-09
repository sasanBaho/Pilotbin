'use client';

import { membershipMirrorDocSchema, type CompanyId, type MemberRole } from '@pilotbin/shared';
import { collection, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { useRetryOnNewToken } from '../../auth/use-retry-on-new-token';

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
 * uid: no read. A refused listener is opened again once a newer ID token arrives (D-170).
 */
export function useMemberships(uid: string | null): Memberships {
  const [memberships, setMemberships] = useState<Memberships>({ state: 'loading' });
  const { attempt, opened } = useRetryOnNewToken();

  useEffect(() => {
    setMemberships({ state: 'loading' });
    if (uid === null) return undefined;
    const refused = opened();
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
        () => {
          if (!refused()) setMemberships({ state: 'error' });
        },
      );
    } catch {
      setMemberships({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [uid, attempt, opened]);

  return memberships;
}
