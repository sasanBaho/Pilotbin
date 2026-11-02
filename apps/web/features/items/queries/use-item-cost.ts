'use client';

import { itemCostDocSchema, type CompanyId } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

/**
 * An item's unit cost (D-136), live. `null`: no cost. Read only while `enabled` (a manager, or an
 * employee while "See item costs" is on); turned off, the listener stops. A refused read (the
 * switch turned off before this screen heard) or a failed one is quietly "nothing to show": no
 * error is shown for a cost.
 */
export type ItemCost =
  { state: 'off' } | { state: 'loading' } | { state: 'ready'; minor: number | null };

export function useItemCost(
  companyId: CompanyId,
  itemId: string | null,
  enabled: boolean,
): ItemCost {
  const [cost, setCost] = useState<ItemCost>({ state: 'off' });
  useEffect(() => {
    if (!enabled || itemId === null || !/^[A-Za-z0-9]{20}$/.test(itemId)) {
      setCost({ state: 'off' });
      return undefined;
    }
    setCost({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId, 'itemCosts', itemId),
        (snapshot) => {
          const parsed = itemCostDocSchema.safeParse(snapshot.data());
          setCost({
            state: 'ready',
            minor: snapshot.exists() && parsed.success ? parsed.data.unitCostMinor : null,
          });
        },
        () => {
          setCost({ state: 'ready', minor: null });
        },
      );
    } catch {
      setCost({ state: 'ready', minor: null });
    }
    return () => unsubscribe?.();
  }, [companyId, itemId, enabled]);
  return cost;
}
