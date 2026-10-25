'use client';

import { itemDocSchema, type CompanyId, type ItemDoc } from '@pilotbin/shared';
import { doc, getDoc } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { loadCopyNames } from './copy-names';

export type DuplicateSource =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'ready'; item: ItemDoc; taken: Set<string> }
  /** Archived items aren't duplicated (D-098). */
  | { state: 'archived' }
  /** Not found, malformed, or the read failed. */
  | { state: 'missing' };

/**
 * The item to copy when Add item opens with `from=<itemId>` (D-098): one read of the item, then
 * the names of its earlier copies. Nothing is written.
 */
export function useDuplicateSource(companyId: CompanyId, from: string | null): DuplicateSource {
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
        if (live()) setSource({ state: 'ready', item: parsed.data, taken });
      } catch {
        if (live()) setSource({ state: 'missing' });
      }
    })();
    return () => {
      run.live = false;
    };
  }, [companyId, from]);
  return source;
}
