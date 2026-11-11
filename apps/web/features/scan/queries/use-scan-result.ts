'use client';

import { itemDocSchema, type CompanyId } from '@pilotbin/shared';
import { doc, getDoc } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { useMemberships } from '../../company/queries/use-memberships';
import { resolveScan, type ItemProbe } from '../resolve-scan';

export type ScanResult =
  | { state: 'loading' }
  | { state: 'found'; companyId: CompanyId }
  | { state: 'not_found' }
  | { state: 'error' };

/** One item read in one of the person's companies (1 read). */
export async function probeItem(companyId: CompanyId, itemId: string): Promise<ItemProbe> {
  try {
    const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', itemId));
    if (!snapshot.exists()) return 'missing';
    const item = itemDocSchema.safeParse(snapshot.data());
    return item.success && item.data.status === 'active' ? 'active' : 'inactive';
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'permission-denied') return 'refused';
    throw error;
  }
}

/**
 * Where a scanned item is (D-179 §4): the person's active, not deactivated companies, from the
 * membership mirrors, each asked for the item. Null `itemId` or `uid`: nothing is read, and a
 * null ID is simply not found.
 */
export function useScanResult(itemId: string | null, uid: string | null): ScanResult {
  const memberships = useMemberships(itemId === null ? null : uid);
  const [result, setResult] = useState<ScanResult>({ state: 'loading' });

  const companyIds =
    memberships.state === 'ready'
      ? memberships.companies.filter((c) => !c.deactivated).map((c) => c.companyId)
      : null;
  const key = companyIds?.join(',') ?? null;

  useEffect(() => {
    if (itemId === null) {
      setResult({ state: 'not_found' });
      return undefined;
    }
    if (memberships.state === 'error') {
      setResult({ state: 'error' });
      return undefined;
    }
    if (key === null) return undefined;
    let live = true;
    const ids = key === '' ? [] : key.split(',');
    resolveScan(ids, (companyId) => probeItem(companyId, itemId)).then(
      (companyId) => {
        if (live)
          setResult(companyId === null ? { state: 'not_found' } : { state: 'found', companyId });
      },
      () => {
        if (live) setResult({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [itemId, key, memberships.state]);

  return result;
}
