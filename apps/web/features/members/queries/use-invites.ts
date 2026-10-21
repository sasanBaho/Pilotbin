'use client';

import {
  inviteDocSchema,
  usageDocSchema,
  type CompanyId,
  type InviteDoc,
  type UsageDoc,
} from '@pilotbin/shared';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export interface PendingInvite {
  inviteId: string;
  invite: InviteDoc;
}

export type InvitesState =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'ready'; invites: PendingInvite[] }
  | { state: 'error' };

/**
 * Pending invites, for managers only (the rules allow nobody else, D-067). `enabled` is false for
 * employees, and then nothing is read. Expired-but-pending invites are included; the page marks
 * them by their expiry.
 */
export function useInvites(companyId: CompanyId, enabled: boolean): InvitesState {
  const [invites, setInvites] = useState<InvitesState>(
    enabled ? { state: 'loading' } : { state: 'off' },
  );
  useEffect(() => {
    if (!enabled) {
      setInvites({ state: 'off' });
      return undefined;
    }
    setInvites({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        query(
          collection(getDb(), 'companies', companyId, 'invites'),
          where('status', '==', 'pending'),
        ),
        (snapshot) => {
          const list = snapshot.docs
            .map((d) => ({ inviteId: d.id, parsed: inviteDocSchema.safeParse(d.data()) }))
            .filter((entry) => entry.parsed.success)
            .map((entry) => ({ inviteId: entry.inviteId, invite: entry.parsed.data as InviteDoc }))
            .sort((a, b) => a.invite.email.localeCompare(b.invite.email));
          setInvites({ state: 'ready', invites: list });
        },
        () => {
          setInvites({ state: 'error' });
        },
      );
    } catch {
      setInvites({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [companyId, enabled]);
  return invites;
}

/** meta/usage (managers only, D-067); null while loading, if unreadable, or when disabled. */
export function useUsage(companyId: CompanyId, enabled: boolean): UsageDoc | null {
  const [usage, setUsage] = useState<UsageDoc | null>(null);
  useEffect(() => {
    setUsage(null);
    if (!enabled) return undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId, 'meta', 'usage'),
        (snapshot) => {
          const parsed = usageDocSchema.safeParse(snapshot.data());
          setUsage(parsed.success ? parsed.data : null);
        },
        () => {
          setUsage(null);
        },
      );
    } catch {
      setUsage(null);
    }
    return () => unsubscribe?.();
  }, [companyId, enabled]);
  return usage;
}
