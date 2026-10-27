'use client';

import { ITEM_PAGE_SIZE, MAX_ITEM_PAGES, type CompanyId } from '@pilotbin/shared';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { PageHeader } from '../../../components/ui/page-header';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { AskConfirmSheet, type AskTarget } from '../../confirm/components/ask-confirm-sheet';
import { ConfirmBanner } from '../../confirm/components/confirm-banner';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import {
  DEFAULT_PARAMS,
  listParamsQuery,
  readListParams,
  toRequest,
  type ListParams,
} from '../list-params';
import { useReferenceNames } from '../queries/reference-names';
import { useItemList } from '../queries/use-item-list';
import { ItemFilters } from './item-filters';
import { ItemRow, ROW_GRID } from './item-row';
import { ItemSearch } from './item-search';

export const ITEMS_MESSAGES = {
  loadFailed: "We couldn't load the items. Check your connection and try again.",
  moreFailed: "We couldn't load more items. Try again.",
  readOnly: 'Your trial has ended, so adding items is turned off. You can still view them.',
  empty: 'No items yet.',
  noMatch: 'No items match.',
  capped: `Showing the first ${String(MAX_ITEM_PAGES * ITEM_PAGE_SIZE)}. Search or filter to narrow the list.`,
} as const;

/** Where the list remembers its address, for the item page's "All items" link (D-079). */
export const LIST_QUERY_KEY = 'pilotbin.itemsListQuery';

const shown = (n: number) => `${String(n)} item${n === 1 ? '' : 's'} shown`;

/**
 * /c/items/ (D-079), every member. Search (in the header), show, filter and sort live in the
 * page address. 25 items a page with "Load more" (D-076); the count of items shown is announced,
 * and after "Load more" focus moves to the first new item. Add item is for every member
 * (D-077) unless changes are turned off.
 */
export function ItemsView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const params = useMemo(() => readListParams(search, isManager), [search, isManager]);
  const request = useMemo(() => toRequest(params), [params]);
  const names = useReferenceNames(companyId);
  const { state, loadMore, retry } = useItemList(companyId, request);
  const { entitlement, refresh } = useCompanyEntitlement();
  const canAdd = writesAllowed(entitlement);
  const header = useCompanyHeader(companyId);
  const [asking, setAsking] = useState<AskTarget | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);

  const navigate = useCallback(
    (next: ListParams) => {
      const href = companyHref(companyId, 'items', listParamsQuery(next));
      router.replace(href, { scroll: false });
    },
    [companyId, router],
  );
  const onSearch = useCallback(
    (q: string) => {
      navigate({ ...params, q });
    },
    [navigate, params],
  );

  useEffect(() => {
    try {
      sessionStorage.setItem(LIST_QUERY_KEY, search.toString());
    } catch {
      // Storage blocked: "All items" goes to the plain list.
    }
  }, [search, pathname]);

  const filtered = params.q.trim() !== '' || params.show !== 'all' || params.facet !== null;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-24 lg:pb-0">
      <div className="flex items-start justify-between gap-4">
        <PageHeader section="items" title="Items" />
        {canAdd ? (
          <Link
            href={companyHref(companyId, 'newItem')}
            className="hidden min-h-12 items-center gap-2 rounded-control bg-attention px-5 font-bold text-on-attention hover:bg-attention-hover lg:inline-flex"
          >
            <Icon icon={Plus} strokeWidth={2.4} />
            Add item
          </Link>
        ) : null}
      </div>
      <ConfirmBanner companyId={companyId} />
      <ItemSearch value={params.q} onSearch={onSearch} />
      {!canAdd ? <FormAlert tone="warning">{ITEMS_MESSAGES.readOnly}</FormAlert> : null}
      {notice !== null ? <FormAlert tone={notice.tone}>{notice.text}</FormAlert> : null}
      <ItemFilters params={params} isManager={isManager} names={names} onChange={navigate} />

      <ItemList
        companyId={companyId}
        state={state}
        names={names.state === 'ready' ? names.names : null}
        isManager={isManager}
        canWrite={canAdd}
        onAsk={(item) => {
          setNotice(null);
          setAsking({ kind: 'item', id: item.id, name: item.name });
        }}
        filtered={filtered}
        onLoadMore={loadMore}
        onRetry={retry}
        onClear={() => {
          navigate({ ...DEFAULT_PARAMS, sort: params.sort });
        }}
      />

      <AskConfirmSheet
        companyId={companyId}
        target={asking}
        timeZone={header.timeZone}
        onClose={() => {
          setAsking(null);
        }}
        onDone={(text, tone) => {
          setAsking(null);
          setNotice({ tone, text });
        }}
        onEntitlementChange={refresh}
      />

      {canAdd ? (
        // Phones: above the bottom bar, and the list keeps room for it (pb-24) so it never
        // covers the last row.
        <Link
          href={companyHref(companyId, 'newItem')}
          aria-label="Add item"
          className="fixed right-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-20 grid size-14 place-items-center rounded-full bg-attention text-on-attention shadow-lg hover:bg-attention-hover lg:hidden"
        >
          <Icon icon={Plus} className="size-7" strokeWidth={2.4} />
        </Link>
      ) : null}
    </main>
  );
}

function ItemList({
  companyId,
  state,
  names,
  isManager,
  canWrite,
  onAsk,
  filtered,
  onLoadMore,
  onRetry,
  onClear,
}: {
  companyId: CompanyId;
  state: ReturnType<typeof useItemList>['state'];
  names: Parameters<typeof ItemRow>[0]['names'];
  isManager: boolean;
  /** The company can write: Duplicate (every member, D-098) and Ask to confirm (managers). */
  canWrite: boolean;
  onAsk: Parameters<typeof ItemRow>[0]['onAsk'];
  filtered: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onClear: () => void;
}) {
  const links = useRef<Array<HTMLAnchorElement | null>>([]);
  const focusFrom = useRef<number | null>(null);
  const count = state.status === 'ready' ? state.items.length : 0;

  // After "Load more": focus the first new item, so the person reads on from where it grew.
  useEffect(() => {
    const from = focusFrom.current;
    if (from === null || state.status !== 'ready' || state.loadingMore) return;
    focusFrom.current = null;
    links.current[Math.min(from, count - 1)]?.focus();
  }, [count, state]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-fg-muted">
        Loading items…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="flex flex-col gap-3">
        <FormAlert tone="error">{ITEMS_MESSAGES.loadFailed}</FormAlert>
        <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (state.items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-card border border-dashed border-border-strong bg-surface p-5">
        <p role="status" className="text-fg">
          {filtered ? ITEMS_MESSAGES.noMatch : ITEMS_MESSAGES.empty}
        </p>
        {filtered ? (
          <Button variant="secondary" className="sm:w-auto" onClick={onClear}>
            Clear search and filters
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {/* Not overflow-hidden: a row's "⋯" menu may open below the last row (D-098). */}
      <div className="lg:rounded-card lg:border lg:border-border lg:bg-surface">
        <div
          aria-hidden="true"
          className={`hidden bg-surface-sunken px-5 py-3.5 text-sm font-semibold text-fg-muted lg:rounded-t-card ${ROW_GRID}`}
        >
          <span>Item</span>
          <span>Category</span>
          <span>In stock</span>
          <span>Status</span>
          <span />
        </div>
        <ul aria-label="Items" className="flex flex-col gap-2.5 lg:gap-0">
          {state.items.map((listed, index) => (
            <ItemRow
              key={listed.id}
              companyId={companyId}
              listed={listed}
              names={names}
              isManager={isManager}
              canWrite={canWrite}
              onAsk={onAsk}
              linkRef={(element) => {
                links.current[index] = element;
              }}
            />
          ))}
        </ul>
      </div>
      <p role="status" className="text-sm text-fg-muted">
        {shown(count)}
      </p>
      {state.moreFailed ? <FormAlert tone="error">{ITEMS_MESSAGES.moreFailed}</FormAlert> : null}
      {state.more ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-center"
          busy={state.loadingMore}
          onClick={() => {
            focusFrom.current = count;
            onLoadMore();
          }}
        >
          {state.loadingMore ? 'Loading…' : 'Load more'}
        </Button>
      ) : null}
      {state.capped ? <p className="text-fg-muted">{ITEMS_MESSAGES.capped}</p> : null}
    </div>
  );
}
