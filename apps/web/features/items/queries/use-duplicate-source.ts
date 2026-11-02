'use client';

import { itemCostDocSchema, itemDocSchema, type CompanyId, type ItemDoc } from '@pilotbin/shared';
import { doc, getDoc } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { loadCopyNames } from './copy-names';

export type DuplicateSource =
  | { state: 'none' }
  | { state: 'loading' }
  | {
      state: 'ready';
      item: ItemDoc;
      taken: Set<string>;
      /** The item's unit cost (D-136): read for a manager's copy only; else `{ minor: null }`. */
      cost: { minor: number | null } | 'unreadable';
    }
  /** Archived items aren't duplicated (D-098). */
  | { state: 'archived' }
  /** Not found, malformed, or the read failed. */
  | { state: 'missing' };

/**
 * The item to copy when Add item opens with `from=<itemId>` (D-098): one read of the item, then
 * the names of its earlier copies, and for a manager (`withCost`) its unit cost (D-136; one more
 * read). An employee's copy never reads a cost. Nothing is written.
 */
export function useDuplicateSource(
  companyId: CompanyId,
  from: string | null,
  withCost = false,
): DuplicateSource {
  const [source, setSource] = useState<DuplicateSource>(
    from === null ? { state: 'none' } : { state: 'loading' },
  );
  useEffect(() => {
    if (from === null) {
      setSource({ state: 'none' });
      return undefined;
    }
    if (!/^[A-Za-z0-9]{20}$/.test(from)) {
      setSource({ state: 'missing' });
      return undefined;
    }
    // Cleared on unmount or a new `from`: a late answer is dropped.
    const run = { live: true };
    // A call, so a check after an await isn't narrowed away by the one before it.
    const live = () => run.live;
    setSource({ state: 'loading' });
    void (async () => {
      try {
        const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', from));
        const parsed = itemDocSchema.safeParse(snapshot.data());
        if (!live()) return;
        if (!snapshot.exists() || !parsed.success) {
          setSource({ state: 'missing' });
          return;
        }
        if (parsed.data.status !== 'active') {
          setSource({ state: 'archived' });
          return;
        }
        const taken = await loadCopyNames(companyId, parsed.data.name);
        const cost = withCost ? await readCost(companyId, from) : { minor: null };
        if (live()) setSource({ state: 'ready', item: parsed.data, taken, cost });
      } catch {
        if (live()) setSource({ state: 'missing' });
      }
    })();
    return () => {
      run.live = false;
    };
  }, [companyId, from, withCost]);
  return source;
}

/** The source's cost for a manager's copy; a failed read leaves it out, and the notice says so. */
async function readCost(
  companyId: CompanyId,
  itemId: string,
): Promise<{ minor: number | null } | 'unreadable'> {
  try {
    const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'itemCosts', itemId));
    if (!snapshot.exists()) return { minor: null };
    const parsed = itemCostDocSchema.safeParse(snapshot.data());
    return parsed.success ? { minor: parsed.data.unitCostMinor } : 'unreadable';
  } catch {
    return 'unreadable';
  }
}
