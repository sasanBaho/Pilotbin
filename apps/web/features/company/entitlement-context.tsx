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
 * One getEntitlement call per company load (D-068). A blocked company answers with
 * ENTITLEMENT_BLOCKED (billing class), which is the blocked state. UX only: the server decides
 * every write on its own.
 */
export function useEntitlementLoader(companyId: CompanyId): CompanyEntitlement {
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
        setEntitlement(
          callableErrorCode(error) === 'ENTITLEMENT_BLOCKED'
            ? { state: 'blocked' }
            : { state: 'error' },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, generation]);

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
