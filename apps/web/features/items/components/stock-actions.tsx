'use client';

import type { AdjustStockResult, CompanyId } from '@pilotbin/shared';
import { formatQuantity } from '@pilotbin/shared';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon, PlusMinusIcon } from '../../../components/ui/icons';
import { ErrorIcon } from '../../../components/ui/text-field';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { newRequestId } from '../../../lib/ids';
import {
  answerNotice,
  askedBy,
  memberDueLine,
  type RequestEntry,
} from '../../confirm/member-lines';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../../restock/api/restock-client';
import { EMPLOYEE_SWITCH_MESSAGES } from '../../company/employee-access';
import { useArriving } from '../../restock/components/arriving-choice';
import { receivedNotice } from '../../restock/receive';
import { ORDER_MESSAGES, restockErrorText } from '../../restock/restock-messages';
import { adjustStock } from '../api/items-client';
import {
  adjustMessage,
  changeLine,
  difference,
  NOTE_HINT,
  NOTE_MAX,
  noteCounter,
  quantityError,
  resultNotice,
  saveLabel,
  shifted,
  STOCK_MESSAGES,
  stepQuantity,
  toApplyChange,
  toCount,
  toKeepTotal,
  typedQuantity,
  type Change,
} from '../stock-adjust';

export interface StockItem {
  id: string;
  name: string;
  unit: string;
  precision: number;
  quantity: number;
  /** The open order, when the item is on order: an increase asks whether it's the order (D-128). */
  orderId?: string | undefined;
  /**
   * This member may receive deliveries (D-135; missing means yes). When not, an item on order is
   * never asked about: the dialog says to tell a manager instead, and Update still works. `null`:
   * not known yet (D-138), so neither the question nor the note.
   */
  canReceive?: boolean | null;
}

/** What a save did, for the page: the result, how it was sent, the note, and if it answered. */
export interface StockSaved {
  result: AdjustStockResult;
  mode: 'delta' | 'set';
  note?: string;
  /** It answered a confirm request: its movement records `confirm` (D-109). */
  answered?: boolean;
  /** It was the order arriving (D-128): a delivery for this order, and its words. */
  delivery?: { purchaseRequestId: string; text: string };
}

/** A confirm request on this item, meant for this person (D-111), and how to tell an answer. */
export interface StockRequest {
  /** The open request, or null: no "Please confirm quantity" row and no dialog line. */
  entry: RequestEntry | null;
  /** The item is waiting on a request (its own `pendingConfirm`): check whether a save answered. */
  pending: boolean;
  /** Whether the movement answered a request (it records `confirm`). */
  answered: (movementId: string) => Promise<boolean>;
  timeZone: string | null;
}

export const CONFIRM_ROW_MESSAGES = {
  title: 'Please confirm quantity',
  changed: 'The quantity changed since this page loaded. Check it, then confirm again.',
} as const;

/**
 * The item page's "Update" button (D-087): every member, on an active item in a company with
 * full access (the page decides). It opens a bottom sheet on phones and a dialog from 640 px
 * with one Quantity field. The result updates the page from the callable's answer (`onSaved`,
 * no read) and is announced in a status region that is always present.
 *
 * With a confirm request meant for this person (D-093, D-111), the card also shows "Please
 * confirm quantity" with who asked, when it's due and a one-tap Confirm (the quantity as it is,
 * sent as a count with `expectedQuantity`), and the dialog says that saving answers it. Any save
 * by any member answers it on the server; afterwards the movement says whether it did, and the
 * result reads "Confirmed 14 box." or "Counted 11 box (was 14)." A stale pointer saves as an
 * ordinary change, and says so.
 */
export function StockActions({
  companyId,
  item,
  onSaved,
  onRefresh,
  onEntitlementChange,
  layout,
  request,
}: {
  companyId: CompanyId;
  item: StockItem;
  onSaved: (saved: StockSaved) => void;
  /** Re-reads the item (one read) after a conflict; resolves to its quantity. */
  onRefresh: () => Promise<number>;
  onEntitlementChange: () => void;
  /**
   * Where the Update button and the result's status region go (the item page's stock card puts
   * the button in its row, D-099). By default, one under the other.
   */
  layout?: (update: ReactNode, status: ReactNode, confirmRow: ReactNode) => ReactNode;
  request?: StockRequest;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [confirmFailure, setConfirmFailure] = useState<string | null>(null);
  const confirmId = useRef(newRequestId());
  const confirmSaving = useRef(false);

  /** After any save: whether it answered, the words for it, then the page. */
  async function finish(saved: StockSaved) {
    // A delivery never answers a confirm request (D-093).
    const answered =
      saved.delivery === undefined && request?.pending === true && saved.result.applied
        ? await request.answered(saved.result.movementId).catch(() => false)
        : false;
    setNotice(
      saved.delivery !== undefined
        ? saved.delivery.text
        : answered
          ? answerNotice(saved.result, item.unit, item.precision)
          : resultNotice(saved.result, item.precision, item.unit),
    );
    onSaved({ ...saved, answered });
  }

  async function confirmNow() {
    if (confirmSaving.current) return; // taps while saving are ignored
    confirmSaving.current = true;
    setConfirming(true);
    setConfirmFailure(null);
    setNotice('');
    try {
      const result = await adjustStock(
        companyId,
        item.id,
        confirmId.current,
        toCount(item.quantity, item.quantity, ''),
      );
      confirmId.current = newRequestId();
      await finish({ result, mode: 'set' });
    } catch (caught) {
      if (callableErrorCode(caught) === 'QUANTITY_CHANGED') {
        confirmId.current = newRequestId();
        setConfirmFailure(CONFIRM_ROW_MESSAGES.changed);
        await onRefresh().catch(() => undefined);
      } else {
        if (changesEntitlement(caught)) onEntitlementChange();
        setConfirmFailure(adjustMessage(caught, item.name));
      }
    } finally {
      confirmSaving.current = false;
      setConfirming(false);
    }
  }

  const entry = request?.entry ?? null;
  const confirmRow =
    entry === null ? null : (
      <ConfirmRow
        entry={entry}
        timeZone={request?.timeZone ?? null}
        label={`Confirm ${formatQuantity(item.quantity, item.precision)} ${item.unit}`}
        busy={confirming}
        failure={confirmFailure}
        onConfirm={() => void confirmNow()}
      />
    );
  const update = (
    <Button
      variant="attention"
      className="sm:w-auto sm:px-8"
      onClick={() => {
        setNotice('');
        setOpen(true);
      }}
    >
      {/* D-119: "+ / −  Update"; the icon is decorative, so the name stays "Update". */}
      <PlusMinusIcon className="mr-1.5 h-4 w-8 flex-none" />
      Update
    </Button>
  );
  // Always present, so the result is announced; empty, it takes no room (empty:-mt-3 undoes a gap).
  const status = (
    <div role="status" aria-live="polite" className="empty:-mt-3">
      {notice !== '' ? (
        <p className="rounded-control border-l-4 border-current bg-success-bg px-4 py-3 text-base text-success-fg">
          {notice}
        </p>
      ) : null}
    </div>
  );
  return (
    <>
      {layout === undefined ? (
        <div className="flex flex-col gap-3 sm:items-start">
          {update}
          {status}
          {confirmRow}
        </div>
      ) : (
        layout(update, status, confirmRow)
      )}
      <UpdateStockDialog
        companyId={companyId}
        item={open ? item : null}
        answering={entry === null ? null : askedBy(entry.request)}
        onCancel={() => {
          setOpen(false);
        }}
        onDone={(saved) => {
          setOpen(false);
          setConfirmFailure(null);
          void finish(saved);
        }}
        onRefresh={onRefresh}
        onEntitlementChange={onEntitlementChange}
      />
    </>
  );
}

/**
 * The Update dialog on its own (D-087): open while `item` is set. The item page opens it from its
 * stock card; the dashboard's low-stock list from a row (D-117).
 */
export function UpdateStockDialog({
  companyId,
  item,
  answering = null,
  onCancel,
  onDone,
  onRefresh,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  item: StockItem | null;
  /** Who asked, when saving answers a confirm request meant for this person (D-109). */
  answering?: string | null;
  onCancel: () => void;
  onDone: (saved: StockSaved) => void;
  /** Re-reads the item (one read) after a conflict; resolves to its quantity. */
  onRefresh: () => Promise<number>;
  onEntitlementChange: () => void;
}) {
  return (
    <Dialog open={item !== null} title="Update stock" placement="sheet" onCancel={onCancel}>
      {item !== null ? (
        <UpdateForm
          companyId={companyId}
          item={item}
          answering={answering}
          onCancel={onCancel}
          onDone={onDone}
          onRefresh={onRefresh}
          onEntitlementChange={onEntitlementChange}
        />
      ) : null}
    </Dialog>
  );
}

/** "Please confirm quantity": the message, who asked, when it's due, and Confirm (D-109). */
function ConfirmRow({
  entry,
  timeZone,
  label,
  busy,
  failure,
  onConfirm,
}: {
  entry: RequestEntry;
  timeZone: string | null;
  label: string;
  busy: boolean;
  failure: string | null;
  onConfirm: () => void;
}) {
  const id = useId();
  const due = memberDueLine(entry.request, Date.now(), timeZone);
  const message = entry.request.message.trim();
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 rounded-control border border-attention bg-attention-tint p-3 text-attention-tint-fg"
    >
      <p id={`${id}-title`} className="font-bold">
        {CONFIRM_ROW_MESSAGES.title}
      </p>
      {message === '' ? null : <p className="break-words">{message}</p>}
      <p id={`${id}-from`} className="text-sm">
        From {askedBy(entry.request)} ·{' '}
        <span className={due.overdue ? 'font-semibold' : undefined}>{due.text}</span>
      </p>
      <Button
        className="sm:w-auto sm:self-start"
        busy={busy}
        aria-describedby={`${id}-from`}
        onClick={onConfirm}
      >
        {busy ? 'Confirming…' : label}
      </Button>
      {failure === null ? null : <FormAlert tone="error">{failure}</FormAlert>}
    </div>
  );
}

const stepperClass =
  'inline-flex min-h-12 min-w-12 items-center justify-center rounded-control border border-border-strong bg-surface text-fg hover:bg-surface-sunken';

function UpdateForm({
  companyId,
  item,
  answering,
  onCancel,
  onDone,
  onRefresh,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  item: StockItem;
  /** Who asked, when an open request meant for this person applies (D-109): saving answers it. */
  answering: string | null;
  onCancel: () => void;
  onDone: (saved: StockSaved) => void;
  onRefresh: () => Promise<number>;
  onEntitlementChange: () => void;
}) {
  const { unit, precision } = item;
  /** The quantity the dialog opened at: sent as expectedQuantity. */
  const [openedAt] = useState(item.quantity);
  const [text, setText] = useState(String(Math.max(0, item.quantity)));
  const [note, setNote] = useState('');
  const [showError, setShowError] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** After QUANTITY_CHANGED: the quantity now, once read (null while it couldn't be). */
  const [conflict, setConflict] = useState<{ now: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  // One request ID for this dialog: a double tap, a retry and either conflict choice make one
  // movement at most.
  const [requestId] = useState(() => newRequestId());
  const saving = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    inputRef.current?.select();
  }, []);
  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  const error = quantityError(text, precision);
  const typed = typedQuantity(text, precision);
  const receiveOff = item.orderId !== undefined && item.canReceive === false;
  // Asked only when receiving is allowed: off, or not known yet, asks nothing (D-138).
  const asks = item.canReceive !== false && item.canReceive !== null;
  const arriving = useArriving(companyId, asks ? item.orderId : undefined, openedAt, typed);

  /** "Yes, record it as the delivery": receiveItem with the increase (D-125 §10). */
  async function deliver(quantity: number, expected: number | undefined) {
    const orderId = item.orderId;
    const order = arriving.order;
    if (saving.current || orderId === undefined || order === null) return;
    saving.current = true;
    setBusy(true);
    setFailure(null);
    const trimmed = note.trim();
    try {
      const result = await restockApi.receiveDelivery(companyId, requestId, orderId, {
        quantity,
        complete: arriving.complete,
        expectedQuantity: expected,
        note: trimmed === '' ? undefined : trimmed,
      });
      onDone({
        result: {
          movementId: result.movementId ?? '',
          applied: result.applied,
          previousQuantity: shifted(result.quantity, -quantity, precision),
          newQuantity: result.quantity,
          delta: quantity,
          quantity: result.quantity,
          lowStock: result.lowStock,
        },
        mode: 'delta',
        ...(trimmed === '' ? {} : { note: trimmed }),
        delivery: {
          purchaseRequestId: orderId,
          text: receivedNotice(quantity, arriving.complete, order),
        },
      });
    } catch (caught) {
      const code = callableErrorCode(caught);
      if (code === 'QUANTITY_CHANGED') {
        let now: number | null = null;
        try {
          now = await onRefresh();
        } catch {
          setFailure(STOCK_MESSAGES.refreshFailed);
        }
        setConflict({ now });
      } else if (code === 'REQUEST_NOT_ORDERED') {
        // Someone completed or cancelled it meanwhile: the same save is now an ordinary change.
        arriving.markGone();
        setFailure(`${ORDER_MESSAGES.goneMeanwhile} ${ORDER_MESSAGES.saveOrdinary}`);
      } else {
        if (changesEntitlement(caught)) onEntitlementChange();
        setFailure(restockErrorText(caught, item.name, null));
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function send(change: Change) {
    if (saving.current) return; // taps while saving are ignored
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await adjustStock(companyId, item.id, requestId, change);
      onDone({
        result,
        mode: change.mode,
        ...(change.note === undefined ? {} : { note: change.note }),
      });
    } catch (caught) {
      if (callableErrorCode(caught) === 'QUANTITY_CHANGED') {
        let now: number | null = null;
        try {
          now = await onRefresh();
        } catch {
          setFailure(STOCK_MESSAGES.refreshFailed);
        }
        setConflict({ now });
      } else {
        if (changesEntitlement(caught)) onEntitlementChange();
        setFailure(adjustMessage(caught, item.name));
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (conflict !== null && typed !== null) {
    const mine = difference(openedAt, typed, precision);
    const now = conflict.now;
    return (
      <div className="flex flex-col gap-4">
        {now !== null ? (
          <FormAlert tone="warning">
            {STOCK_MESSAGES.changed(item.name, `${formatQuantity(now, precision)} ${unit}`)}
          </FormAlert>
        ) : null}
        {failure !== null ? (
          <FormAlert ref={alertRef} tone="error">
            {failure}
          </FormAlert>
        ) : null}
        {now !== null && mine !== 0 ? (
          <div className="flex flex-col gap-2 rounded-control border border-border p-3">
            <p className="font-semibold text-fg">
              {changeLine(now, shifted(now, mine, precision), precision, unit)}
            </p>
            <Button
              busy={busy}
              onClick={() =>
                void (arriving.delivering && mine > 0
                  ? deliver(mine, undefined)
                  : send(toApplyChange(mine, note)))
              }
            >
              Apply my change to the new quantity
            </Button>
          </div>
        ) : null}
        {arriving.delivering ? null : (
          <div className="flex flex-col gap-2 rounded-control border border-border p-3">
            {now !== null ? (
              <p className="font-semibold text-fg">{changeLine(now, typed, precision, unit)}</p>
            ) : null}
            <Button
              variant={now !== null && mine !== 0 ? 'secondary' : 'primary'}
              busy={busy}
              onClick={() => void send(toKeepTotal(typed, note))}
            >
              Keep my total
            </Button>
          </div>
        )}
        <Button variant="link" className="sm:w-auto sm:self-end" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  }

  const fieldError = showError ? error : undefined;
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed === null) {
          setShowError(true);
          inputRef.current?.focus();
          return;
        }
        if (arriving.blocksSave) return;
        if (arriving.delivering) {
          void deliver(difference(openedAt, typed, precision), openedAt);
          return;
        }
        void send(toCount(typed, openedAt, note));
      }}
    >
      <p className="text-fg-muted">
        {item.name} · {formatQuantity(openedAt, precision)} {unit} in stock
      </p>
      {answering === null ? null : (
        <p className="rounded-control border-l-4 border-attention bg-attention-tint px-3 py-2 font-semibold text-attention-tint-fg">
          {arriving.delivering
            ? ORDER_MESSAGES.stillAsked(answering)
            : `Saving answers the request from ${answering}`}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold text-fg">
          Quantity
        </label>
        <div className="flex items-stretch gap-2">
          <button
            type="button"
            aria-label="One less"
            className={stepperClass}
            onClick={() => {
              setText(stepQuantity(text, -1, precision));
            }}
          >
            <Icon icon={Minus} />
          </button>
          <div className="flex min-w-0 flex-1 items-center rounded-control border border-control-border bg-surface has-aria-invalid:border-2 has-aria-invalid:border-danger">
            <input
              id={id}
              ref={inputRef}
              type="text"
              inputMode="decimal"
              enterKeyHint="done"
              autoComplete="off"
              value={text}
              aria-invalid={fieldError !== undefined ? true : undefined}
              aria-describedby={`${id}-line${fieldError !== undefined ? ` ${id}-error` : ''}`}
              className="min-h-12 w-full min-w-0 rounded-control bg-transparent p-3 text-lg text-fg outline-offset-2"
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <span className="pr-3 text-fg-muted" aria-hidden="true">
              {unit}
            </span>
          </div>
          <button
            type="button"
            aria-label="One more"
            className={stepperClass}
            onClick={() => {
              setText(stepQuantity(text, 1, precision));
            }}
          >
            <Icon icon={Plus} />
          </button>
        </div>
        {fieldError !== undefined ? (
          <p id={`${id}-error`} className="flex items-start gap-1 text-sm font-medium text-danger">
            <ErrorIcon />
            {fieldError}
          </p>
        ) : null}
      </div>
      <p id={`${id}-line`} className="text-lg font-semibold text-fg">
        {typed === null ? ' ' : changeLine(openedAt, typed, precision, unit)}
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-note`} className="text-sm font-semibold text-fg">
          Note (optional)
        </label>
        <input
          id={`${id}-note`}
          type="text"
          maxLength={NOTE_MAX}
          autoComplete="off"
          value={note}
          aria-describedby={`${id}-hint ${id}-count`}
          className="min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg"
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
        <div className="flex items-start justify-between gap-3 text-sm text-fg-muted">
          <p id={`${id}-hint`}>{NOTE_HINT}</p>
          <p id={`${id}-count`} className="shrink-0">
            {noteCounter(note)}
          </p>
        </div>
      </div>
      {arriving.node}
      {receiveOff ? (
        <FormAlert tone="info">{EMPLOYEE_SWITCH_MESSAGES.onOrderTellManager}</FormAlert>
      ) : null}
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="sm:w-auto" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="sm:w-auto" busy={busy} disabled={arriving.blocksSave}>
          {busy
            ? 'Saving…'
            : arriving.delivering
              ? ORDER_MESSAGES.saveDelivery
              : saveLabel(openedAt, typed)}
        </Button>
      </div>
    </form>
  );
}
