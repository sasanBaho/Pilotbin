'use client';

import { itemDocSchema, type CompanyId } from '@pilotbin/shared';
import {
  collection,
  documentId,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

/** What a label shows, plus the category for the page's filter. */
export interface LabelChoice {
  id: string;
  name: string;
  nameLower: string;
  sku?: string | undefined;
  categoryId: string | null;
}

export type LabelItems =
  | { state: 'loading'; loaded: number }
  | { state: 'error' }
  | { state: 'ready'; items: LabelChoice[]; capped: boolean };

/** Read in pages of this many: 2,000 items (the largest plan) is four reads of 500. */
export const LABEL_PAGE = 500;
/** A company can't have more active items than its plan allows; this only bounds a surprise. */
export const LABEL_ITEMS_CAP = 5_000;

/**
 * Every active item, by name (D-179 §5): `status == 'active'` ordered by `nameLower` then the
 * document ID, the Items list's own index. One read per item; malformed documents are skipped.
 */
export async function fetchLabelItems(
  companyId: CompanyId,
  onPage?: (loaded: number) => void,
): Promise<{ items: LabelChoice[]; capped: boolean }> {
  const items: LabelChoice[] = [];
  let after: QueryDocumentSnapshot | undefined;
  for (;;) {
    const snapshot = await getDocs(
      query(
        collection(getDb(), 'companies', companyId, 'items'),
        where('status', '==', 'active'),
        orderBy('nameLower', 'asc'),
        orderBy(documentId(), 'asc'),
        ...(after === undefined ? [] : [startAfter(after)]),
        limit(LABEL_PAGE),
      ),
    );
    for (const doc of snapshot.docs) {
      const parsed = itemDocSchema.safeParse(doc.data());
      if (!parsed.success) continue;
      const { name, nameLower, sku, categoryId } = parsed.data;
      items.push({ id: doc.id, name, nameLower, sku, categoryId });
    }
    onPage?.(items.length);
    after = snapshot.docs.at(-1);
    if (snapshot.docs.length < LABEL_PAGE || after === undefined) return { items, capped: false };
    if (items.length >= LABEL_ITEMS_CAP) return { items, capped: true };
  }
}

export function useLabelItems(companyId: CompanyId, enabled: boolean) {
  const [result, setResult] = useState<LabelItems>({ state: 'loading', loaded: 0 });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    setResult({ state: 'loading', loaded: 0 });
    fetchLabelItems(companyId, (loaded) => {
      if (live) setResult({ state: 'loading', loaded });
    }).then(
      ({ items, capped }) => {
        if (live) setResult({ state: 'ready', items, capped });
      },
      () => {
        if (live) setResult({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, enabled, attempt]);
  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  return { result, retry };
}
