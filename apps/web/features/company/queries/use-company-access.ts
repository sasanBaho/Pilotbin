'use client';

import { isMemberRole, type CompanyId, type MemberRole } from '@pilotbin/shared';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb, getFirebaseAuth } from '../../../lib/firebase/client';

export type CompanyAccess =
  | { state: 'loading' }
  | { state: 'active'; companyId: CompanyId; role: MemberRole }
  | { state: 'no_access' }
  | { state: 'error' };

const NO_ACCESS: CompanyAccess = { state: 'no_access' };
const ERROR: CompanyAccess = { state: 'error' };

/**
 * A missing member doc, a non-active member, and malformed data all collapse to the same
 * `no_access`, so the UI cannot reveal whether the company exists (SECURITY T-21).
 */
export function accessFromMemberDoc(companyId: CompanyId, data: unknown): CompanyAccess {
  if (typeof data !== 'object' || data === null) return NO_ACCESS;
  const { status, role } = data as Record<string, unknown>;
  if (status !== 'active' || !isMemberRole(role)) return NO_ACCESS;
  return { state: 'active', companyId, role };
}

/** Rules deny non-members and nonexistent companies alike; both are `no_access`. */
export function accessFromError(error: unknown): CompanyAccess {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'permission-denied' || code === 'unauthenticated' || code === 'not-found') {
    return NO_ACCESS;
  }
  return ERROR;
}

/**
 * Live access check for the company in the URL. `companyId` is null when the URL value was
 * missing or malformed; then nothing is read from Firestore.
 */
export function useCompanyAccess(companyId: CompanyId | null): CompanyAccess {
  const [access, setAccess] = useState<CompanyAccess>(
    companyId === null ? NO_ACCESS : { state: 'loading' },
  );

  useEffect(() => {
    if (companyId === null) {
      setAccess(NO_ACCESS);
      return undefined;
    }
    setAccess({ state: 'loading' });
    let unsubscribeMember: (() => void) | undefined;
    let unsubscribeAuth: (() => void) | undefined;
    try {
      unsubscribeAuth = onAuthStateChanged(getFirebaseAuth(), (user) => {
        unsubscribeMember?.();
        unsubscribeMember = undefined;
        if (user === null) {
          // Phase 1 task 2 sends signed-out users to /login before this point.
          setAccess(NO_ACCESS);
          return;
        }
        unsubscribeMember = onSnapshot(
          doc(getDb(), 'companies', companyId, 'members', user.uid),
          (snapshot) => {
            setAccess(accessFromMemberDoc(companyId, snapshot.exists() ? snapshot.data() : null));
          },
          (error) => {
            setAccess(accessFromError(error));
          },
        );
      });
    } catch {
      // Misconfigured build (missing/invalid public config): fail closed with a generic error.
      setAccess(ERROR);
    }
    return () => {
      unsubscribeAuth?.();
      unsubscribeMember?.();
    };
  }, [companyId]);

  return access;
}
