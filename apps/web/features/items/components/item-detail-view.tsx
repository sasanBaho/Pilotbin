'use client';

import {
  customFieldDocSchema,
  formatQuantity,
  itemDocSchema,
  itemStatus,
  MAX_CUSTOM_FIELDS,
  shownCustomValues,
  type AdjustStockResult,
  type CorrectMovementResult,
  type CompanyId,
  type FieldWithId,
  type ItemDoc,
  type ReferenceKind,
  type ShownCustomValue,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, limit, query, Timestamp } from 'firebase/firestore';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { StatusPill } from '../../../components/ui/status-pill';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { formatShortDate } from '../../../lib/format/dates';
import { getDb } from '../../../lib/firebase/client';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement, MEMBER_MESSAGES } from '../../members/member-errors';
import { archiveItem, restoreItem } from '../api/items-client';
import { useReferenceNames, type ReferenceNames } from '../queries/reference-names';
import { STOCK_MESSAGES } from '../stock-adjust';
import { useAuth } from '../../auth/auth-provider';
import type { HistoryItem } from '../history/history-sources';
import { ItemHistory } from './item-history';
import { ItemPhoto } from './item-photo';
import { LIST_QUERY_KEY } from './items-view';
import { OrderLinkText, WhereToOrder } from './order-link';
import { StockActions } from './stock-actions';

type Loaded =
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'error' }
  | { state: 'ready'; item: ItemDoc; fields: FieldWithId[] };

export const DETAIL_MESSAGES = {
  missing: "This item doesn't exist, or you can't see it.",
  loadFailed: "We couldn't load this item. Check your connection and try again.",
  archived: 'This item is archived. It keeps its history and its SKU; restore it to use it again.',
  noMinimum: 'No minimum set. Low stock isn’t tracked for this item.',
} as const;

/** The item and the company's custom fields, read once (1 + at most 100 reads, D-079). */
function useItem(companyId: CompanyId, id: string | null) {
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
  /** Re-reads only the item document (one read), without the loading state. */
  const refetch = useCallback(async (): Promise<ItemDoc> => {
    if (id === null) throw new Error('No item');
    const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', id));
    const item = itemDocSchema.parse(snapshot.data());
    patch(item);
    return item;
  }, [companyId, id, patch]);
  return { loaded, reload: load, patch, refetch };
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
  const { companyId, role } = useActiveCompany();
  const id = useSearchParams().get('item');
  const { loaded, reload, patch, refetch } = useItem(companyId, id);
  const names = useReferenceNames(companyId);
  const header = useCompanyHeader(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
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
        <ItemDetail
          item={loaded.item}
          shown={shownCustomValues(loaded.fields, loaded.item.custom)}
          names={names.state === 'ready' ? names.names : null}
          isManager={isManager}
          timeZone={header.timeZone}
          notice={notice}
          photo={
            <ItemPhoto
              key={id ?? ''}
              companyId={companyId}
              itemId={id ?? ''}
              itemName={loaded.item.name}
              photo={loaded.item.photo}
              canChange={loaded.item.status === 'active' && writesAllowed(entitlement)}
              onEntitlementChange={refresh}
            />
          }
          stock={
            loaded.item.status !== 'active' ? null : !writesAllowed(entitlement) ? (
              <FormAlert tone="warning">{STOCK_MESSAGES.readOnly}</FormAlert>
            ) : (
              <StockActions
                companyId={companyId}
                item={{
                  id: id ?? '',
                  name: loaded.item.name,
                  unit: loaded.item.unit,
                  precision: loaded.item.precision,
                  quantity: loaded.item.quantity,
                }}
                onSaved={({ result, mode, note }) => {
                  setNotice(null);
                  patch({ quantity: result.quantity, lowStock: result.lowStock });
                  if (result.applied) {
                    setAdded((list) => [
                      justMade(result, mode, note, loaded.item, id ?? '', uid, myName),
                      ...list,
                    ]);
                  }
                }}
                onRefresh={async () => (await refetch()).quantity}
                onEntitlementChange={refresh}
              />
            )
          }
          actions={
            isManager && writesAllowed(entitlement) ? (
              loaded.item.status === 'active' ? (
                <>
                  <Link
                    href={companyHref(companyId, 'editItem', { item: id ?? '' })}
                    className="inline-flex min-h-12 items-center justify-center rounded-control bg-primary px-5 font-semibold text-on-primary hover:bg-primary-hover"
                  >
                    Edit
                  </Link>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    onClick={() => {
                      setConfirm({
                        title: `Archive “${loaded.item.name}”?`,
                        body: 'It leaves the item list and keeps its history. Its SKU stays reserved. You can restore it.',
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
              )
            ) : null
          }
        />
      ) : null}
      {loaded.state === 'ready' && id !== null ? (
        <ItemHistory
          companyId={companyId}
          itemId={id}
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

/**
 * A movement this page just made, for History, from the callable's result: what the server
 * wrote, with this device's clock standing in for the server time until the next visit.
 */
function justMade(
  result: AdjustStockResult,
  mode: 'delta' | 'set',
  note: string | undefined,
  item: ItemDoc,
  itemId: string,
  uid: string,
  name: string,
): HistoryItem {
  const at = Date.now();
  return {
    key: `movement:${result.movementId}`,
    kind: 'movement',
    id: result.movementId,
    at,
    movement: {
      itemId,
      itemName: item.name,
      unit: item.unit,
      previousQuantity: result.previousQuantity,
      newQuantity: result.newQuantity,
      delta: result.delta,
      source: { type: 'manual' },
      mode,
      performedBy: uid,
      performedByName: name.slice(0, 80),
      requestId: '',
      ...(note === undefined ? {} : { note }),
      createdAt: Timestamp.fromMillis(at),
    },
  };
}

/** A correction this page just made (D-091), for History: from the result, no read. */
function madeCorrection(
  result: CorrectMovementResult,
  correctsMovementId: string,
  note: string,
  item: ItemDoc,
  itemId: string,
  uid: string,
  name: string,
): HistoryItem {
  const at = Date.now();
  return {
    key: `movement:${result.movementId}`,
    kind: 'movement',
    id: result.movementId,
    at,
    movement: {
      itemId,
      itemName: item.name,
      unit: item.unit,
      previousQuantity: result.previousQuantity,
      newQuantity: result.newQuantity,
      delta: result.delta,
      source: { type: 'correction', refId: correctsMovementId },
      correctsMovementId,
      performedBy: uid,
      performedByName: name.slice(0, 80),
      requestId: '',
      note,
      createdAt: Timestamp.fromMillis(at),
    },
  };
}

/** Messages for a refused archive or restore. */
function statusMessage(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'PLAN_LIMIT_EXCEEDED':
      return "Your plan's item limit is reached. Archive another item first.";
    case 'SKU_TAKEN':
      return 'Another item now uses this SKU. Change that item’s SKU first.';
    case 'ENTRY_NOT_FOUND':
      return DETAIL_MESSAGES.missing;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    default:
      return MEMBER_MESSAGES.retry;
  }
}

/** Kind, field, row label, and what the row says when the item has none (D-083). */
const KIND_FIELD: Array<
  [ReferenceKind, 'categoryId' | 'supplierId' | 'locationId', string, string]
> = [
  ['category', 'categoryId', 'Category', 'No category'],
  ['supplier', 'supplierId', 'Supplier', 'No supplier'],
  ['location', 'locationId', 'Location', 'No location'],
];

function ItemDetail({
  item,
  shown,
  names,
  isManager,
  timeZone,
  notice,
  photo,
  stock,
  actions,
}: {
  item: ItemDoc;
  shown: ShownCustomValue[];
  names: ReferenceNames | null;
  isManager: boolean;
  timeZone: string | null;
  notice: { tone: 'error' | 'success'; text: string } | null;
  photo: ReactNode;
  stock: ReactNode;
  actions: ReactNode;
}) {
  const status = itemStatus(item);
  const amount = (value: number) => `${formatQuantity(value, item.precision)} ${item.unit}`;
  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl leading-tight font-bold break-words text-fg sm:text-3xl">
          {item.name}
        </h1>
        <p className="text-fg-muted">{item.sku ?? 'No SKU'}</p>
      </div>
      {photo}
      {notice !== null ? <FormAlert tone={notice.tone}>{notice.text}</FormAlert> : null}
      {item.status === 'archived' ? (
        <FormAlert tone="info">{DETAIL_MESSAGES.archived}</FormAlert>
      ) : null}
      <section
        aria-label="Stock"
        className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col">
            <span className="text-sm text-fg-muted">In stock</span>
            <span className="text-4xl leading-tight font-bold text-fg">
              {formatQuantity(item.quantity, item.precision)}{' '}
              <span className="text-xl font-semibold">{item.unit}</span>
            </span>
          </div>
          <StatusPill status={status} />
        </div>
        {/* Low or out of stock, with an order link: where to get more (D-097). */}
        {status === 'low' || status === 'out' ? <WhereToOrder orderLink={item.orderLink} /> : null}
      </section>
      {stock}
      {actions !== null ? <div className="flex flex-col gap-2 sm:flex-row">{actions}</div> : null}
      <section
        aria-labelledby="details-heading"
        className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5"
      >
        <h2 id="details-heading" className="text-xl font-bold text-fg">
          Details
        </h2>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
          {item.orderLink !== undefined ? (
            <Row label="Order link">
              <OrderLinkText orderLink={item.orderLink} />
            </Row>
          ) : null}
          {KIND_FIELD.map(([kind, field, label, none]) => {
            const ref = item[field];
            const entry = ref === null ? undefined : names?.[kind][ref];
            return (
              <Row key={kind} label={label}>
                {ref === null
                  ? none
                  : entry === undefined
                    ? '…'
                    : `${entry.name}${entry.status === 'archived' ? ' (archived)' : ''}`}
              </Row>
            );
          })}
          <Row label="Minimum">
            {item.minQuantity === null ? (
              isManager ? (
                <span className="text-fg-muted">{DETAIL_MESSAGES.noMinimum}</span>
              ) : (
                'Not set'
              )
            ) : (
              amount(item.minQuantity)
            )}
          </Row>
          <Row label="Reorder up to">
            {item.reorderTarget === undefined ? 'Not set' : amount(item.reorderTarget)}
          </Row>
          <Row label="Decimals">{String(item.precision)}</Row>
          {item.description !== undefined ? (
            <Row label="Description">
              <span className="whitespace-pre-line">{item.description}</span>
            </Row>
          ) : null}
          {shown.map((value) => (
            <Row key={value.fieldId} label={value.label}>
              {customText(value)}
            </Row>
          ))}
          <Row label="Added">
            {formatShortDate(item.createdAt.toMillis(), timeZone)}
            {item.createdByName !== '' ? ` by ${item.createdByName}` : ''}
          </Row>
        </dl>
      </section>
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-sm font-semibold text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words text-fg">{children}</dd>
    </>
  );
}

/** A custom value as text; an archived option says so (D-072). */
function customText(value: ShownCustomValue): string {
  if (value.option !== undefined) {
    return `${value.option.label}${value.option.archived ? ' (archived)' : ''}`;
  }
  const raw = value.value;
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
  if (typeof raw === 'number') return formatQuantity(raw, 6);
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && raw !== null && 'toMillis' in raw) {
    // A calendar date, stored as UTC midnight (D-080): shown as that date, in any time zone.
    return formatShortDate((raw as { toMillis(): number }).toMillis(), 'UTC');
  }
  return '';
}
