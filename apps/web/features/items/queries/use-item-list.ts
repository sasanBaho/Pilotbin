'use client';

import type { CompanyId, ItemListRequest } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { watchedRead } from '../../../lib/firebase/connection';
import { fetchItemPage, FIRST_PAGE, type ItemPagingState, type ListedItem } from './item-pages';

export type ItemListState =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready';
      items: ListedItem[];
      more: boolean;
      /** True once the 8-page screen cap stopped the list (D-076). */
      capped: boolean;
      loadingMore: boolean;
      /** A "Load more" that failed; the items so far stay. */
      moreFailed: boolean;
    };

/**
 * The item list for one request (D-076, D-079): the first page when the request changes, then
 * "Load more". Responses for a request that has since changed are dropped.
 */
export function useItemList(companyId: CompanyId, request: ItemListRequest) {
  const [state, setState] = useState<ItemListState>({ status: 'loading' });
  const paging = useRef<ItemPagingState>(FIRST_PAGE);
  const generation = useRef(0);
  const key = JSON.stringify(request);

  const first = useCallback(() => {
    const mine = ++generation.current;
    setState({ status: 'loading' });
    watchedRead(fetchItemPage(getDb(), companyId, request, FIRST_PAGE), getDb).then(
      (page) => {
        if (mine !== generation.current) return;
        paging.current = page.state;
        setState({
          status: 'ready',
          items: page.items,
          more: page.more,
          capped: false,
          loadingMore: false,
          moreFailed: false,
        });
      },
      () => {
        if (mine === generation.current) setState({ status: 'error' });
      },
    );
    // The request is captured by its key.
  }, [companyId, key]);

  useEffect(first, [first]);

  const loadMore = useCallback(() => {
    if (state.status !== 'ready' || !state.more || state.loadingMore) return;
    const mine = generation.current;
    setState({ ...state, loadingMore: true, moreFailed: false });
    watchedRead(fetchItemPage(getDb(), companyId, request, paging.current), getDb).then(
      (page) => {
        if (mine !== generation.current) return;
        paging.current = page.state;
        setState((current) =>
          current.status !== 'ready'
            ? current
            : {
                ...current,
                items: [...current.items, ...page.items],
                more: page.more,
                capped: !page.more && isCapped(page.state),
                loadingMore: false,
              },
        );
      },
      () => {
        if (mine !== generation.current) return;
        setState((current) =>
          current.status !== 'ready'
            ? current
            : { ...current, loadingMore: false, moreFailed: true },
        );
      },
    );
  }, [state, companyId, key]);

  return { state, loadMore, retry: first };
}

/** The list stopped at the screen cap while a query still had more. */
function isCapped(paging: ItemPagingState): boolean {
  return Object.values(paging.cursors).some((cursor) => cursor !== 'done');
}
