'use client';

import {
  customFieldDocSchema,
  itemDocSchema,
  MAX_CUSTOM_FIELDS,
  type CompanyId,
  type FieldWithId,
  type ItemDoc,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, limit, query } from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type Loaded =
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'error' }
  | { state: 'ready'; item: ItemDoc; fields: FieldWithId[] };

/** The item and the company's custom fields, read once (1 + at most 100 reads, D-079). */
export function useItem(companyId: CompanyId, id: string | null) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const load = useCallback(() => {
    if (id === null || !/^[A-Za-z0-9]{20}$/.test(id)) {
      setLoaded({ state: 'missing' });
      return;
    }
    setLoaded({ state: 'loading' });
    const db = getDb();
    Promise.all([
      getDoc(doc(db, 'companies', companyId, 'items', id)),
      getDocs(
        query(collection(db, 'companies', companyId, 'customFields'), limit(MAX_CUSTOM_FIELDS)),
      ),
    ]).then(
      ([snapshot, fieldDocs]) => {
        const item = itemDocSchema.safeParse(snapshot.data());
        if (!snapshot.exists() || !item.success) {
          setLoaded({ state: 'missing' });
          return;
        }
        const fields = fieldDocs.docs.flatMap((d) => {
          const parsed = customFieldDocSchema.safeParse(d.data());
          return parsed.success ? [{ id: d.id, field: parsed.data }] : [];
        });
        setLoaded({ state: 'ready', item: item.data, fields });
      },
      () => {
        setLoaded({ state: 'error' });
      },
    );
  }, [companyId, id]);
  useEffect(load, [load]);
  /** Applies a stock result to the shown item: no read (D-084). */
  const patch = useCallback((change: Partial<ItemDoc>) => {
    setLoaded((current) =>
      current.state === 'ready' ? { ...current, item: { ...current.item, ...change } } : current,
    );
  }, []);
  /**
   * Re-reads only the item document (one read), without the loading state, and shows it as it
   * is now: fields the server removed (an answered request's, D-109) go too.
   */
  const refetch = useCallback(async (): Promise<ItemDoc> => {
    if (id === null) throw new Error('No item');
    const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', id));
    const item = itemDocSchema.parse(snapshot.data());
    setLoaded((current) => (current.state === 'ready' ? { ...current, item } : current));
    return item;
  }, [companyId, id]);
  return { loaded, reload: load, patch, refetch };
}
