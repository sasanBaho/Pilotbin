'use client';

import { shownCustomValues, type CompanyId } from '@pilotbin/shared';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { memberRequestsApi } from '../../confirm/api/member-requests';
import { AskConfirmSheet, type AskTarget } from '../../confirm/components/ask-confirm-sheet';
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
import { ItemHistory } from './item-history';
import { ItemPhoto } from './item-photo';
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

/** The archive confirmation; a pending low-stock report is cancelled with it (D-125). */
export function archiveBody(state: 'none' | 'reported' | 'ordered'): string {
  const base =
    'It leaves the item list and keeps its history. Its SKU stays reserved. You can restore it.';
  return state === 'reported' ? `${base} Its low-stock report will be cancelled.` : base;
}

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
 * /c/items/item/?item=… (D-079): what an item is, for every member. Every member records stock
 * used, added or counted (D-084), and adds, replaces or removes its photo (D-094). Managers also archive and restore it, open it for editing
 * (D-080), and see when no minimum is set.
 */
export function ItemDetailView() {
  const readOnly = useReadOnlyText();
  const { companyId, role } = useActiveCompany();
  const id = useSearchParams().get('item');
  const { loaded, reload, patch, refetch } = useItem(companyId, id);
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
  const onOrderId = useId();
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

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <Link
        href={back}
        className="inline-flex min-h-11 items-center gap-1 self-start font-medium text-link underline underline-offset-2"
      >
        <Icon icon={ChevronLeft} />
        All items
      </Link>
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
          {/* D-122: one white card for the item's top: the photo and name, then the stock (beside
              them on desktop, under them on a phone, a hairline between). Notices go under it. */}
          <div className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4 sm:p-5 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center lg:gap-0 lg:p-6">
            <div className="lg:pr-6">
              <ItemPhoto
                key={id ?? ''}
                companyId={companyId}
                itemId={id ?? ''}
                itemName={loaded.item.name}
                photo={loaded.item.photo}
                canChange={canChange}
                beside={<ItemTitle item={loaded.item} />}
                onEntitlementChange={refresh}
              />
            </div>
            <div className="border-t border-border pt-4 lg:self-stretch lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6 lg:flex lg:flex-col lg:justify-center">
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
          <RestockCard
            companyId={companyId}
            itemId={id ?? ''}
            item={loaded.item}
            uid={uid}
            isManager={isManager}
            canWrite={writesAllowed(entitlement)}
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
          {isManager && writesAllowed(entitlement) ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {loaded.item.status === 'active' ? (
                <>
                  <Link
                    href={companyHref(companyId, 'editItem', { item: id ?? '' })}
                    className="inline-flex min-h-12 items-center justify-center rounded-full border border-border-strong bg-surface px-5 font-semibold text-fg hover:bg-surface-sunken"
                  >
                    Edit
                  </Link>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    // On order (D-125): archiving is refused, so it is off, with why.
                    disabled={onOrder}
                    aria-describedby={onOrder ? onOrderId : undefined}
                    onClick={() => {
                      setConfirm({
                        title: `Archive “${loaded.item.name}”?`,
                        body: archiveBody(loaded.item.procurement.state),
                        confirmLabel: 'Archive',
                        busyLabel: 'Archiving…',
                        run: () =>
                          act(
                            () => archiveItem(companyId, id ?? ''),
                            `Archived “${loaded.item.name}”.`,
                          ),
                      });
                    }}
                  >
                    Archive
                  </Button>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    onClick={() => {
                      setNotice(null);
                      setAsking({ kind: 'item', id: id ?? '', name: loaded.item.name });
                    }}
                  >
                    Ask to confirm
                  </Button>
                  {onOrder ? (
                    <p id={onOrderId} className="text-sm text-fg-muted sm:self-center">
                      {ON_ORDER}
                    </p>
                  ) : null}
                </>
              ) : (
                <Button
                  className="sm:w-auto"
                  onClick={() =>
                    void act(
                      () => restoreItem(companyId, id ?? ''),
                      `Restored “${loaded.item.name}”.`,
                    )
                  }
                >
                  Restore
                </Button>
              )}
            </div>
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
                Ask to confirm
              </Button>
              <p id={askWhyId} className="text-sm text-fg-muted">
                {readOnly('requests')}
              </p>
            </div>
          ) : null}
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
          <UsageCard
            companyId={companyId}
            itemId={id ?? ''}
            item={loaded.item}
            timeZone={header.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
          />
          <ItemDetails
            item={loaded.item}
            shown={shownCustomValues(loaded.fields, loaded.item.custom)}
            names={names.state === 'ready' ? names.names : null}
            timeZone={header.timeZone}
          />
        </>
      ) : null}
      {loaded.state === 'ready' && id !== null ? (
        <ItemHistory
          companyId={companyId}
          itemId={id}
          uid={uid}
          isManager={isManager}
          timeZone={header.timeZone}
          added={added}
          canCorrect={isManager && writesAllowed(entitlement) && loaded.item.status === 'active'}
          item={{
            name: loaded.item.name,
            unit: loaded.item.unit,
            precision: loaded.item.precision,
            quantity: loaded.item.quantity,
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
