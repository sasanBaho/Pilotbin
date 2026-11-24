'use client';

import type { CompanyId, GetEntitlementResult, ReadOnlyReason } from '@pilotbin/shared';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';

import { callableErrorCode } from '../../lib/errors/callable-error';
import { getEntitlement } from '../members/api/members-client';
import { readOnlyText, type ReadOnlyEffect } from './read-only-text';

export type EntitlementState =
  | { state: 'loading' }
  | { state: 'ready'; value: GetEntitlementResult }
  | { state: 'blocked' }
  | { state: 'error' };

export interface CompanyEntitlement {
  entitlement: EntitlementState;
  /** Re-reads it, e.g. after a write failed with ENTITLEMENT_READ_ONLY or _BLOCKED. */
  refresh: () => void;
}

export const EntitlementContext = createContext<CompanyEntitlement>({
  entitlement: { state: 'loading' },
  refresh: () => undefined,
});

/**
 * The company's entitlement (D-068): read when the company opens, and again whenever `visit`
 * changes: the shell counts the pages opened from its navigation, menus and bell, which used to be
 * page loads that read it (D-117, D-206). A re-read keeps what's on show until its answer
 * arrives, and a failed one keeps the last answer: only a known state is shown. A blocked company
 * answers with ENTITLEMENT_BLOCKED (billing class), which is the blocked state. UX only: the
 * server decides every write on its own.
 */
export function useEntitlementLoader(companyId: CompanyId, visit = 0): CompanyEntitlement {
  const [entitlement, setEntitlement] = useState<EntitlementState>({ state: 'loading' });
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => {
    setGeneration((n) => n + 1);
  }, []);

  useEffect(() => {
    let live = true;
    getEntitlement(companyId).then(
      (value) => {
        if (live) setEntitlement({ state: 'ready', value });
      },
      (error: unknown) => {
        if (!live) return;
        if (callableErrorCode(error) === 'ENTITLEMENT_BLOCKED') {
          setEntitlement({ state: 'blocked' });
          return;
        }
        // A re-read that fails (a dropped connection) keeps the last known answer.
        setEntitlement((shown) =>
          shown.state === 'ready' || shown.state === 'blocked' ? shown : { state: 'error' },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, generation, visit]);

  return { entitlement, refresh };
}

export function useCompanyEntitlement(): CompanyEntitlement {
  return useContext(EntitlementContext);
}

/**
 * Whether the UI offers write operations. Only a known read-only or blocked state turns them
 * off; while loading or after a read error they stay on and the server answers.
 */
export function writesAllowed(entitlement: EntitlementState): boolean {
  if (entitlement.state === 'blocked') return false;
  return entitlement.state !== 'ready' || entitlement.value.accessMode === 'full';
}

/** Why the company is read-only (D-120), or null while full, loading or unknown. */
export function readOnlyReasonOf(entitlement: EntitlementState): ReadOnlyReason | null {
  return entitlement.state === 'ready' ? entitlement.value.readOnlyReason : null;
}

/** The read-only notice for this company, naming its cause (D-120). */
export function useReadOnlyText(): (effect: ReadOnlyEffect) => string {
  const { entitlement } = useCompanyEntitlement();
  const reason = readOnlyReasonOf(entitlement);
  return useCallback((effect: ReadOnlyEffect) => readOnlyText(reason, effect), [reason]);
}
