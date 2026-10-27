'use client';

import { memberDocSchema, type CompanyId, type MemberDoc } from '@pilotbin/shared';
import { collection, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type MembersState =
  | { state: 'loading' }
  | { state: 'ready'; active: MemberDoc[]; removed: MemberDoc[] }
  | { state: 'error' };

const byName = (a: MemberDoc, b: MemberDoc) =>
  a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });

/** Members (any active member may read them, D-050), parsed; malformed documents are skipped. */
export function splitMembers(docs: Array<{ id: string; data: unknown }>) {
  const members = docs
    .map((d) => memberDocSchema.safeParse(d.data))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
  return {
    active: members.filter((m) => m.status === 'active').sort(byName),
    removed: members.filter((m) => m.status === 'removed').sort(byName),
  };
}

/** The member list, live. Managers only (D-096); `enabled: false` reads nothing. */
export function useMembers(companyId: CompanyId, enabled = true): MembersState {
  const [members, setMembers] = useState<MembersState>({ state: 'loading' });
  useEffect(() => {
    setMembers({ state: 'loading' });
    if (!enabled) return undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        collection(getDb(), 'companies', companyId, 'members'),
        (snapshot) => {
          setMembers({
            state: 'ready',
            ...splitMembers(snapshot.docs.map((d) => ({ id: d.id, data: d.data() }))),
          });
        },
        () => {
          setMembers({ state: 'error' });
        },
      );
    } catch {
      setMembers({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [companyId, enabled]);
  return members;
}
