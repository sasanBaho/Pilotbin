'use client';

import { shownCustomValues, type CompanyId } from '@pilotbin/shared';
import { ChevronLeft, ClipboardCheck, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';
import { focusHeading } from '../../../lib/focus/quiet-focus';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { canDo, canSeeCosts, switchesKnown } from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { memberRequestsApi } from '../../confirm/api/member-requests';
import { AskConfirmSheet, type AskTarget } from '../../confirm/components/ask-confirm-sheet';
import { CONFIRM_MESSAGES } from '../../confirm/confirm-messages';
import { ARCHIVE_ITEM_MESSAGES } from './item-row';
import { useItemRequest } from '../../confirm/queries/use-item-request';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { archiveItem, restoreItem } from '../api/items-client';
import { itemStatusMessage as statusMessage } from '../item-errors';
import { useReferenceNames } from '../queries/reference-names';
import { useAuth } from '../../auth/auth-provider';
import type { HistoryItem } from '../history/history-sources';
import { justMade, madeCorrection } from '../history/just-made';
import { useItem } from '../queries/use-item';
import { useItemCost } from '../queries/use-item-cost';
import { ItemHistory } from './item-history';
import { ItemPhoto } from './item-photo';
import { ItemQr } from './item-qr';
import { isItemId } from '../../scan/item-link';
import { LIST_QUERY_KEY } from './items-view';
import { ItemDetails } from './item-details';
import { ItemTitle, StockCard } from './item-summary';
import { StockActions } from './stock-actions';
import { UsageCard } from './usage-card';
import { useReadOnlyText } from '../../company/entitlement-context';
import { RestockCard } from '../../restock/components/restock-card';

export const DETAIL_MESSAGES = {
  missing: "This item doesn't exist, or you can't see it.",
  loadFailed: "We couldn't load this item. Check your connection and try again.",
  archived: 'This item is archived. It keeps its history and its SKU; restore it to use it again.',
} as const;

/** Why Archive is off on an item on order (D-125 §8.5). */
export const ON_ORDER = 'This item is on order. Receive or cancel the order first.';

function listHref(companyId: CompanyId): string {
  let saved = '';
  try {
    saved = sessionStorage.getItem(LIST_QUERY_KEY) ?? '';
  } catch {
    // Storage blocked: the plain list.
  }
  const extra = Object.fromEntries(
    [...new URLSearchParams(saved).entries()].filter(([key]) => key !== 'company'),
  );
  return companyHref(companyId, 'items', extra);
}

/**
 * /c/items/item/?item=… (D-079; laid out in D-129): what an item is, for every member. Every member records stock
 * used, added or counted (D-084), and adds, replaces or removes its photo (D-094). Managers also archive and restore it, open it for editing
 * (D-080), and see when no minimum is set.
 */
/** The item menu's entry to the labels page (D-179). */
export const PRINT_LABEL = 'Print label';

export function ItemDetailView() {
  const readOnly = useReadOnlyText();
  const { companyId, role } = useActiveCompany();
  const search = useSearchParams();
  const id = search.get('item');
  const { loaded, reload, patch, refetch } = useItem(companyId, id);
  // Opened from a QR label (D-179): focus goes to the item's name once, so it is read first.
  // Update stays where it is, in the first screen on a phone; nothing opens by itself.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const scanFocused = useRef(false);
  const fromScan = search.get('from') === 'scan';
  useEffect(() => {
    if (!fromScan || scanFocused.current || loaded.state !== 'ready' || !titleRef.current) return;
    scanFocused.current = true;
    focusHeading(titleRef.current);
  }, [fromScan, loaded.state]);
  const names = useReferenceNames(companyId);
  const header = useCompanyHeader(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'error' | 'success' | 'info';
    text: string;
  } | null>(null);
  const [asking, setAsking] = useState<AskTarget | null>(null);
  // D-111: the open request this item waits on, when it is meant for this person.
  const itemRequest = useItemRequest(companyId, loaded.state === 'ready' ? loaded.item : null);
  const askWhyId = useId();
  const onOrder = loaded.state === 'ready' && loaded.item.procurement.state === 'ordered';
  const isManager = role === 'manager';
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : '';
  const myName =
    auth.status === 'signed_in' ? (auth.user.displayName ?? auth.user.email ?? '') : '';
  /** Movements made on this page: shown at the top of History without a read. */
  const [added, setAdded] = useState<HistoryItem[]>([]);
  const [back, setBack] = useState(() => companyHref(companyId, 'items'));
  useEffect(() => {
    setBack(listHref(companyId));
  }, [companyId]);

  /** Photo controls and the Update button: an active item, in a company with full access. */
  const canChange =
    loaded.state === 'ready' && loaded.item.status === 'active' && writesAllowed(entitlement);

  async function act(action: () => Promise<unknown>, done: string) {
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: done });
      reload();
    } catch (error) {
      if (changesEntitlement(error)) refresh();
      setNotice({ tone: 'error', text: statusMessage(error) });
    }
  }

  const ready = loaded.state === 'ready' ? loaded.item : null;
  const managerActions = isManager && writesAllowed(entitlement) && ready !== null;
  // The company's live switches (D-135): an employee gets Edit with "Edit item details" on (and
  // nothing else of the managers' set), and Receive delivery with "Receive deliveries" on.
  const employeeEdit =
    !isManager &&
    canDo(role, 'edit_item_details', header.switches) &&
    writesAllowed(entitlement) &&
    ready?.status === 'active';
  // Not known yet for an employee (D-138): null, so nothing shows and then goes.
  const canReceive = switchesKnown(role, header.switches)
    ? canDo(role, 'receive_items', header.switches)
    : null;
  // The unit cost (D-136), live: managers, and employees while "See item costs" is on (never
  // before the switches have loaded, D-138). Turned off, the listener stops and the row goes.
  const seesCosts = canSeeCosts(role, header.switches);
  const cost = useItemCost(companyId, id, seesCosts);
  const unitCost =
    seesCosts && cost.state === 'ready' && header.currency !== undefined
      ? cost.minor !== null || isManager
        ? {
            minor: cost.minor,
            currency: header.currency,
            editHref:
              managerActions && ready.status === 'active'
                ? companyHref(companyId, 'editItem', { item: id ?? '' })
                : null,
          }
        : null
      : null;
  const pill =
    'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-border-strong bg-surface px-3 font-bold text-fg hover:bg-surface-sunken lg:px-4';

  return (
    // D-129: as on Home, phone first. The dark item card, then Restock, Details, History and Usage
    // (owner, D-139: on a phone Details right under Restock, Usage last; from 1024 px History is
    // the left column and Restock, Usage and Details stay where they were on the right). Managers' actions sit at the top right: icons with
    // their names on a phone, pills on desktop, Archive in "⋯".
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-5 lg:gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={back}
          className="inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-surface pr-4 pl-2 font-bold text-fg hover:bg-surface-sunken"
        >
          <Icon icon={ChevronLeft} strokeWidth={2.4} />
          All items
        </Link>
        {managerActions ? (
          <div className="flex items-center gap-2">
            {ready.status === 'active' ? (
              <>
                <Link
                  href={companyHref(companyId, 'editItem', { item: id ?? '' })}
                  className={pill}
                >
                  <Icon icon={Pencil} className="size-4" strokeWidth={2.2} />
                  <span className="sr-only lg:not-sr-only">Edit</span>
                </Link>
                <button
                  type="button"
                  className={pill}
                  onClick={() => {
                    setNotice(null);
                    setAsking({ kind: 'item', id: id ?? '', name: ready.name });
                  }}
                >
                  <Icon icon={ClipboardCheck} className="size-4" strokeWidth={2.2} />
                  <span className="sr-only lg:not-sr-only">{CONFIRM_MESSAGES.ask}</span>
                </button>
                <MenuButton
                  label={`More actions for ${ready.name}`}
                  buttonClassName="grid size-11 place-items-center rounded-full border border-border-strong bg-surface text-fg hover:bg-surface-sunken"
                  actions={[
                    // QR labels (D-179): the labels page with this item chosen.
                    {
                      label: PRINT_LABEL,
                      href: companyHref(companyId, 'labels', { item: id ?? '' }),
                    },
                    // On order (D-125): archiving is refused, so it is off, with why.
                    onOrder
                      ? { label: ARCHIVE_ITEM_MESSAGES.label, disabledReason: ON_ORDER }
                      : {
                          label: ARCHIVE_ITEM_MESSAGES.label,
                          tone: 'danger',
                          onSelect: () => {
                            setConfirm({
                              // The Items row's words (D-154).
                              title: ARCHIVE_ITEM_MESSAGES.title(ready.name),
                              body: ARCHIVE_ITEM_MESSAGES.body(
                                ready.procurement.state === 'reported',
                              ),
                              confirmLabel: ARCHIVE_ITEM_MESSAGES.label,
                              busyLabel: ARCHIVE_ITEM_MESSAGES.busy,
                              run: () =>
                                act(
                                  () => archiveItem(companyId, id ?? ''),
                                  ARCHIVE_ITEM_MESSAGES.done(ready.name),
                                ),
                            });
                          },
                        },
                  ]}
                />
              </>
            ) : (
              <Button
                className="min-h-11 py-2 sm:w-auto"
                onClick={() =>
                  void act(() => restoreItem(companyId, id ?? ''), `Restored “${ready.name}”.`)
                }
              >
                Restore
              </Button>
            )}
          </div>
        ) : employeeEdit ? (
          <Link href={companyHref(companyId, 'editItem', { item: id ?? '' })} className={pill}>
            <Icon icon={Pencil} className="size-4" strokeWidth={2.2} />
            <span className="sr-only lg:not-sr-only">Edit</span>
          </Link>
        ) : null}
      </div>
      {loaded.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading the item…
        </p>
      ) : null}
      {loaded.state === 'missing' ? (
        <FormAlert tone="info">{DETAIL_MESSAGES.missing}</FormAlert>
      ) : null}
      {loaded.state === 'error' ? (
        <div className="flex flex-col gap-3">
          <FormAlert tone="error">{DETAIL_MESSAGES.loadFailed}</FormAlert>
          <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={reload}>
            Try again
          </Button>
        </div>
      ) : null}
      {loaded.state === 'ready' ? (
        <>
          {/* D-122, D-129: the item's top in one dark card, as Home's overview: the photo, name and
              status, then the stock (beside them on desktop, under them on a phone). */}
          <div
            data-item-card=""
            className="flex flex-col gap-5 rounded-card bg-hero p-[18px] text-on-hero shadow-md lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-center lg:gap-0 lg:p-6"
          >
            <div className="lg:pr-6">
              <ItemPhoto
                key={id ?? ''}
                companyId={companyId}
                itemId={id ?? ''}
                itemName={loaded.item.name}
                photo={loaded.item.photo}
                canChange={canChange}
                beside={<ItemTitle item={loaded.item} headingRef={titleRef} />}
                onEntitlementChange={refresh}
              />
            </div>
            <div className="border-t border-hero-line pt-4 lg:flex lg:flex-col lg:justify-center lg:self-stretch lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
              {canChange ? (
                <StockActions
                  companyId={companyId}
                  item={{
                    id: id ?? '',
                    name: loaded.item.name,
                    unit: loaded.item.unit,
                    precision: loaded.item.precision,
                    quantity: loaded.item.quantity,
                    orderId:
                      loaded.item.procurement.state === 'ordered'
                        ? loaded.item.procurement.requestId
                        : undefined,
                    canReceive,
                  }}
                  layout={(update, status, confirmRow) => (
                    <StockCard
                      item={loaded.item}
                      update={update}
                      status={status}
                      below={confirmRow}
                    />
                  )}
                  request={{
                    entry: itemRequest,
                    pending: loaded.item.pendingConfirm === true,
                    answered: (movementId) => memberRequestsApi.answered(companyId, movementId),
                    timeZone: header.timeZone,
                  }}
                  onSaved={({ result, mode, note, answered, delivery }) => {
                    setNotice(null);
                    patch({ quantity: result.quantity, lowStock: result.lowStock });
                    if (result.applied) {
                      setAdded((list) => [
                        justMade(
                          result,
                          mode,
                          note,
                          loaded.item,
                          id ?? '',
                          uid,
                          myName,
                          answered === true ? loaded.item.confirmRequestId : undefined,
                          delivery?.purchaseRequestId,
                        ),
                        ...list,
                      ]);
                    }
                    // A delivery changed the order: the item's procurement and the card.
                    if (delivery !== undefined) void refetch().catch(() => undefined);
                    // Answered: the item no longer waits. One read, in place, so the result stays
                    // on screen and the request row goes.
                    if (answered === true) void refetch().catch(() => undefined);
                  }}
                  onRefresh={async () => (await refetch()).quantity}
                  onEntitlementChange={refresh}
                />
              ) : (
                <StockCard
                  item={loaded.item}
                  update={null}
                  status={null}
                  below={
                    loaded.item.status === 'active' ? (
                      <FormAlert tone="warning">{readOnly('stock')}</FormAlert>
                    ) : null
                  }
                />
              )}
            </div>
          </div>
          {notice !== null ? <FormAlert tone={notice.tone}>{notice.text}</FormAlert> : null}
          {loaded.item.status === 'archived' ? (
            <FormAlert tone="info">{DETAIL_MESSAGES.archived}</FormAlert>
          ) : null}
          {isManager && !writesAllowed(entitlement) && loaded.item.status === 'active' ? (
            // Read-only (D-109): shown, off, with why.
            <div className="flex flex-col gap-1">
              <Button
                variant="secondary"
                className="sm:w-auto sm:self-start"
                disabled
                aria-describedby={askWhyId}
              >
                {CONFIRM_MESSAGES.ask}
              </Button>
              <p id={askWhyId} className="text-sm text-fg-muted">
                {readOnly('requests')}
              </p>
            </div>
          ) : null}
          {/* The markup is in the phone order (D-139), so reading order follows what a phone shows;
              from 1024 px each block keeps its own grid place. */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:grid-rows-[auto_auto_1fr] lg:items-start lg:gap-x-5">
            <div className="lg:col-start-2 lg:row-start-1">
              <RestockCard
                companyId={companyId}
                itemId={id ?? ''}
                item={loaded.item}
                uid={uid}
                isManager={isManager}
                canWrite={writesAllowed(entitlement)}
                canReceive={canReceive}
                readOnlyText={readOnly('restock')}
                timeZone={header.timeZone}
                followUp={header.followUp ?? null}
                onChanged={() => void refetch().catch(() => undefined)}
                onReceived={(received) => {
                  setNotice(null);
                  patch(
                    received.kind === 'delivery'
                      ? { quantity: received.result.quantity, lowStock: received.result.lowStock }
                      : { quantity: received.quantity, lowStock: received.lowStock },
                  );
                }}
                onEntitlementChange={refresh}
              />
            </div>
            <div className="lg:col-start-2 lg:row-start-3">
              <ItemDetails
                item={loaded.item}
                shown={shownCustomValues(loaded.fields, loaded.item.custom)}
                names={names.state === 'ready' ? names.names : null}
                timeZone={header.timeZone}
                unitCost={unitCost}
                qr={
                  isItemId(id) ? (
                    <ItemQr
                      companyId={companyId}
                      itemId={id}
                      itemName={loaded.item.name}
                      // Labels are managers' (D-179 §5) and never for archived items.
                      canPrint={isManager && loaded.item.status === 'active'}
                    />
                  ) : null
                }
              />
            </div>
            {id !== null ? (
              <div className="lg:col-start-1 lg:row-span-3 lg:row-start-1">
                <ItemHistory
                  companyId={companyId}
                  itemId={id}
                  uid={uid}
                  isManager={isManager}
                  timeZone={header.timeZone}
                  added={added}
                  canCorrect={
                    isManager && writesAllowed(entitlement) && loaded.item.status === 'active'
                  }
                  item={{
                    name: loaded.item.name,
                    unit: loaded.item.unit,
                    precision: loaded.item.precision,
                    quantity: loaded.item.quantity,
                    createdAtMs: loaded.item.createdAt.toMillis(),
                  }}
                  onCorrected={(result, target, note) => {
                    setNotice(null);
                    patch({ quantity: result.quantity, lowStock: result.lowStock });
                    if (result.applied) {
                      setAdded((list) => [
                        madeCorrection(result, target.id, note, loaded.item, id, uid, myName),
                        ...list,
                      ]);
                    }
                  }}
                  onEntitlementChange={refresh}
                />
              </div>
            ) : null}
            <div className="lg:col-start-2 lg:row-start-2">
              <UsageCard
                companyId={companyId}
                itemId={id ?? ''}
                item={loaded.item}
                timeZone={header.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
              />
            </div>
          </div>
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
              reload();
            }}
            onEntitlementChange={refresh}
          />
        </>
      ) : null}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </main>
  );
}
