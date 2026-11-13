'use client';

import { ITEM_PAGE_SIZE, MAX_ITEM_PAGES, type CompanyId } from '@pilotbin/shared';
import { ScanQrCode, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { AskConfirmSheet, type AskTarget } from '../../confirm/components/ask-confirm-sheet';
import { ConfirmBanner } from '../../confirm/components/confirm-banner';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { canDo, EMPLOYEE_SWITCH_MESSAGES, switchesKnown } from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveItem } from '../api/items-client';
import { itemStatusMessage } from '../item-errors';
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
import { ADD_ITEM_MESSAGES, AddItemButton } from './add-item-button';
import { ARCHIVE_ITEM_MESSAGES, ItemRow, ROW_GRID } from './item-row';
import { RestockNoticeView, useRestockFlow } from '../../restock/restock-flow';
import { ExportButton } from '../../exports/components/export-button';
import { ExportDialog } from '../../exports/components/export-dialog';
import { MenuButton } from '../../../components/ui/menu-button';
import { ITEM_TOOLS_LABEL, itemTools } from '../item-tools';
import { EXPORT_TEXT } from '../../exports/export-text';
import { SCANNER_MESSAGES } from '../../scan/scan-messages';
import { ItemSearch } from './item-search';

export const ITEMS_MESSAGES = {
  loadFailed: "We couldn't load the items. Check your connection and try again.",
  moreFailed: "We couldn't load more items. Try again.",
  readOnly: ADD_ITEM_MESSAGES.readOnly,
  empty: 'No items yet.',
  noMatch: 'No items match.',
  capped: `Showing the first ${String(MAX_ITEM_PAGES * ITEM_PAGE_SIZE)}. Search or filter to narrow the list.`,
} as const;

/** Where the list remembers its address, for the item page's "All items" link (D-079). */
export const LIST_QUERY_KEY = 'pilotbin.itemsListQuery';

/** The header's buttons from 1024 px (D-128). */
const PILL =
  'inline-flex min-h-12 items-center gap-2 rounded-full border border-control-border bg-surface px-4 font-bold text-fg hover:bg-surface-sunken';
/** Phones' icon-only buttons beside the title (D-184): 48 px, named by aria-label. */
const ICON_BUTTON =
  'grid size-12 flex-none place-items-center rounded-full border border-control-border bg-surface text-fg hover:bg-surface-sunken';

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
  // "Add items" (D-135): managers always; employees while the company's switch is on, live.
  const allowedToAdd = canDo(role, 'create_items', header.switches);
  // Said only once the switches are known (D-138), so it never flashes while they load.
  const askToAdd = switchesKnown(role, header.switches) && !allowedToAdd;
  const [asking, setAsking] = useState<AskTarget | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [archiving, setArchiving] = useState<ConfirmRequest | null>(null);
  // The item tools (D-184): one list for the header's buttons and the phone's gear menu.
  const tools = itemTools(role);
  const [exporting, setExporting] = useState(false);
  // Restock (D-126): Report low stock and Follow up from each row's menu.
  const restock = useRestockFlow({
    companyId,
    timeZone: header.timeZone,
    onChanged: retry,
    onEntitlementChange: refresh,
  });
  const noticeRef = useRef<HTMLDivElement>(null);
  const [focusNotice, setFocusNotice] = useState(false);
  /** An export saved, from the Export button or the gear menu: said, and focused (D-173). */
  const onExported = (fileName: string) => {
    setNotice({ tone: 'success', text: EXPORT_TEXT.saved(fileName) });
    setFocusNotice(true);
  };
  useEffect(() => {
    if (!focusNotice || archiving !== null) return;
    noticeRef.current?.focus();
    setFocusNotice(false);
  }, [focusNotice, archiving, notice]);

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
      {/* Wraps on a phone when Add item is the read-only button with its reason (D-128). Phones
          (D-184): Scan and the gear "Item tools" beside the title; from 1024 px the same tools as
          buttons, as before. Every one comes from itemTools(), so who sees what is decided once. */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3 lg:flex-none">
          <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
            Items
          </h1>
          <div className="flex items-center gap-2 lg:hidden">
            <Link
              href={companyHref(companyId, 'scan')}
              aria-label={SCANNER_MESSAGES.title}
              className={ICON_BUTTON}
            >
              <Icon icon={ScanQrCode} className="size-5" strokeWidth={2.2} />
            </Link>
            <MenuButton
              label={ITEM_TOOLS_LABEL}
              face={<Icon icon={Settings} className="size-5" strokeWidth={2.2} />}
              faceClassName={ICON_BUTTON}
              actions={tools.map((tool) =>
                tool.page !== undefined
                  ? { label: tool.label, href: companyHref(companyId, tool.page) }
                  : {
                      label: tool.label,
                      onSelect: () => {
                        setExporting(true);
                      },
                    },
              )}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-start justify-end gap-2.5">
          <div className="hidden lg:contents">
            {/* Scan (D-179 §9): a label read with the camera opens its item; every member. */}
            <Link href={companyHref(companyId, 'scan')} className={PILL}>
              <Icon icon={ScanQrCode} className="size-[18px] flex-none" strokeWidth={2.2} />
              {SCANNER_MESSAGES.title}
            </Link>
            {tools.map((tool) =>
              tool.page !== undefined ? (
                <Link key={tool.id} href={companyHref(companyId, tool.page)} className={PILL}>
                  <Icon icon={tool.icon} className="size-[18px] flex-none" strokeWidth={2.2} />
                  {tool.label}
                </Link>
              ) : (
                <ExportButton
                  key={tool.id}
                  companyId={companyId}
                  label={tool.label}
                  variant="pill"
                  onSaved={onExported}
                />
              ),
            )}
          </div>
          <AddItemButton companyId={companyId} canAdd={canAdd} allowed={allowedToAdd} />
        </div>
      </div>
      {/* The gear menu's Export (phones): the same dialog as the Export button. */}
      <ExportDialog
        companyId={companyId}
        open={exporting}
        onClose={() => {
          setExporting(false);
        }}
        onSaved={(fileName) => {
          setExporting(false);
          onExported(fileName);
        }}
      />
      <ConfirmBanner companyId={companyId} />
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}
      {restock.notice !== null ? (
        <RestockNoticeView companyId={companyId} notice={restock.notice} />
      ) : null}
      <ItemFilters
        params={params}
        isManager={isManager}
        names={names}
        search={<ItemSearch value={params.q} onSearch={onSearch} />}
        onChange={navigate}
      />

      <ItemList
        companyId={companyId}
        state={state}
        names={names.state === 'ready' ? names.names : null}
        isManager={isManager}
        canWrite={canAdd}
        canAdd={allowedToAdd}
        askToAdd={askToAdd}
        onReport={(listed) => {
          setNotice(null);
          restock.report(listed);
        }}
        onFollowUp={(listed) => {
          setNotice(null);
          void restock.followUp(listed);
        }}
        onAsk={(item) => {
          setNotice(null);
          restock.clearNotice();
          setAsking({ kind: 'item', id: item.id, name: item.name });
        }}
        onArchive={(item) => {
          setNotice(null);
          restock.clearNotice();
          setArchiving({
            title: ARCHIVE_ITEM_MESSAGES.title(item.name),
            body: ARCHIVE_ITEM_MESSAGES.body(item.reported),
            confirmLabel: ARCHIVE_ITEM_MESSAGES.label,
            busyLabel: ARCHIVE_ITEM_MESSAGES.busy,
            run: async () => {
              try {
                // An archive (FR-INV-08): the item and its history stay, restorable.
                await archiveItem(companyId, item.id);
                setNotice({ tone: 'success', text: ARCHIVE_ITEM_MESSAGES.done(item.name) });
                retry();
              } catch (error) {
                if (changesEntitlement(error)) refresh();
                setNotice({ tone: 'error', text: itemStatusMessage(error) });
              }
              // The row is gone (or the refusal said): focus the result, not a vanished row.
              setFocusNotice(true);
            },
          });
        }}
        filtered={filtered}
        onLoadMore={loadMore}
        onRetry={retry}
        onClear={() => {
          navigate({ ...DEFAULT_PARAMS, sort: params.sort });
        }}
      />

      {restock.sheet}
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

      {/* Cancel returns focus to the row's "⋯" button (the dialog's opener). */}
      <ConfirmDialog
        request={archiving}
        onClose={() => {
          setArchiving(null);
        }}
      />
    </main>
  );
}

function ItemList({
  companyId,
  state,
  names,
  isManager,
  canWrite,
  canAdd,
  askToAdd,
  onAsk,
  onArchive,
  onReport,
  onFollowUp,
  filtered,
  onLoadMore,
  onRetry,
  onClear,
}: {
  companyId: CompanyId;
  state: ReturnType<typeof useItemList>['state'];
  names: Parameters<typeof ItemRow>[0]['names'];
  isManager: boolean;
  /** The company can write: Duplicate (every member, D-098) and Stock count request (managers). */
  canWrite: boolean;
  /** This member may add items (D-135): Duplicate. */
  canAdd: boolean;
  /** An empty list says "Ask a manager to add items." (D-135; only once known, D-138). */
  askToAdd: boolean;
  onAsk: Parameters<typeof ItemRow>[0]['onAsk'];
  onArchive: Parameters<typeof ItemRow>[0]['onArchive'];
  onReport: Parameters<typeof ItemRow>[0]['onReport'];
  onFollowUp: Parameters<typeof ItemRow>[0]['onFollowUp'];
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
        {/* No Add item for this employee (D-135 §8.2): say who can. */}
        {!filtered && canWrite && askToAdd ? (
          <p className="text-fg-muted">{EMPLOYEE_SWITCH_MESSAGES.askToAdd}</p>
        ) : null}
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
      <div className="rounded-card border border-border bg-surface">
        <div
          aria-hidden="true"
          className={`hidden border-b border-border bg-surface-sunken px-5 py-3 text-xs font-extrabold text-fg-muted lg:rounded-t-card ${ROW_GRID}`}
        >
          <span>Item</span>
          <span>Category</span>
          <span>Stock</span>
          <span>Status</span>
          <span />
        </div>
        <ul aria-label="Items" className="flex flex-col">
          {state.items.map((listed, index) => (
            <ItemRow
              key={listed.id}
              companyId={companyId}
              listed={listed}
              names={names}
              isManager={isManager}
              canWrite={canWrite}
              canAdd={canAdd}
              onAsk={onAsk}
              onArchive={onArchive}
              onReport={onReport}
              onFollowUp={onFollowUp}
              linkRef={(element) => {
                links.current[index] = element;
              }}
            />
          ))}
        </ul>
        {/* The footer: how many are shown, and Load more (D-132). */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 lg:px-5">
          <p role="status" className="text-sm text-fg-muted">
            {shown(count)}
          </p>
          {state.more ? (
            <Button
              variant="secondary"
              className="sm:w-auto"
              busy={state.loadingMore}
              onClick={() => {
                focusFrom.current = count;
                onLoadMore();
              }}
            >
              {state.loadingMore ? 'Loading…' : 'Load more'}
            </Button>
          ) : null}
        </div>
      </div>
      {state.moreFailed ? <FormAlert tone="error">{ITEMS_MESSAGES.moreFailed}</FormAlert> : null}
      {state.capped ? <p className="text-fg-muted">{ITEMS_MESSAGES.capped}</p> : null}
    </div>
  );
}
