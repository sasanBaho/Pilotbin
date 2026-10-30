'use client';

import type { CompanyId } from '@pilotbin/shared';
import type { QueryDocumentSnapshot } from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';

import { restockApi } from '../api/restock-client';
import type { ListedRequest, RestockTab } from './restock-pages';

export type TabState =
  | { status: 'loading' }
  | { status: 'failed' }
  | {
      status: 'ready';
      entries: ListedRequest[];
      cursor: QueryDocumentSnapshot | null;
      more: 'idle' | 'loading' | 'failed';
    };

/**
 * One tab of Items → Restock (D-128): 25 a page with Load more, one-time reads (no listener).
 * `reload` reads the first page again after an action.
 */
export function useRestockTab(companyId: CompanyId, tab: RestockTab) {
  const [state, setState] = useState<TabState>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => {
    setGeneration((n) => n + 1);
  }, []);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    restockApi.readTabPage(companyId, tab, null).then(
      (page) => {
        if (live) setState({ status: 'ready', ...page, more: 'idle' });
      },
      () => {
        if (live) setState({ status: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, tab, generation]);

  const loadMore = useCallback(() => {
    if (state.status !== 'ready' || state.cursor === null || state.more === 'loading') return;
    const { entries, cursor } = state;
    setState({ ...state, more: 'loading' });
    restockApi.readTabPage(companyId, tab, cursor).then(
      (page) => {
        const seen = new Set(entries.map((e) => e.id));
        setState({
          status: 'ready',
          entries: [...entries, ...page.entries.filter((e) => !seen.has(e.id))],
          cursor: page.cursor,
          more: 'idle',
        });
      },
      () => {
        setState((now) => (now.status === 'ready' ? { ...now, more: 'failed' } : now));
      },
    );
  }, [companyId, tab, state]);

  return { state, reload, loadMore };
}

export interface TabCounts {
  pending: number | null;
  ordered: number | null;
  overdue: number | null;
}

/**
 * The tabs' counts (D-128, owner): "Reported 4", "On order 3 · 1 overdue". Three `count()`s,
 * about 1 read each, when the page opens and after an action. Unknown (null) if one fails.
 */
export function useRestockCounts(companyId: CompanyId) {
  const [counts, setCounts] = useState<TabCounts>({ pending: null, ordered: null, overdue: null });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => {
    setGeneration((n) => n + 1);
  }, []);
  useEffect(() => {
    let live = true;
    for (const kind of ['pending', 'ordered', 'overdue'] as const) {
      restockApi.countRestock(companyId, kind).then(
        (count) => {
          if (live) setCounts((now) => ({ ...now, [kind]: count }));
        },
        () => {
          if (live) setCounts((now) => ({ ...now, [kind]: null }));
        },
      );
    }
    return () => {
      live = false;
    };
  }, [companyId, generation]);
  return { counts, reload };
}
