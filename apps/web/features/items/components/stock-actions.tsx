'use client';

import type { AdjustStockResult, CompanyId } from '@pilotbin/shared';
import { formatQuantity } from '@pilotbin/shared';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { ErrorIcon } from '../../../components/ui/text-field';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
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
}

/** What a save did, for the page: the result, how it was sent, and the note. */
export interface StockSaved {
  result: AdjustStockResult;
  mode: 'delta' | 'set';
  note?: string;
}

/**
 * The item page's "Update" button (D-087): every member, on an active item in a company with
 * full access (the page decides). It opens a bottom sheet on phones and a dialog from 640 px
 * with one Quantity field. The result updates the page from the callable's answer (`onSaved`,
 * no read) and is announced in a status region that is always present.
 */
export function StockActions({
  companyId,
  item,
  onSaved,
  onRefresh,
  onEntitlementChange,
  layout,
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
  layout?: (update: ReactNode, status: ReactNode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const update = (
    <Button
      className="sm:w-auto sm:px-8"
      onClick={() => {
        setNotice('');
        setOpen(true);
      }}
    >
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
        </div>
      ) : (
        layout(update, status)
      )}
      <Dialog
        open={open}
        title="Update stock"
        placement="sheet"
        onCancel={() => {
          setOpen(false);
        }}
      >
        {open ? (
          <UpdateForm
            companyId={companyId}
            item={item}
            onCancel={() => {
              setOpen(false);
            }}
            onDone={(saved) => {
              setOpen(false);
              setNotice(resultNotice(saved.result, item.precision, item.unit));
              onSaved(saved);
            }}
            onRefresh={onRefresh}
            onEntitlementChange={onEntitlementChange}
          />
        ) : null}
      </Dialog>
    </>
  );
}

const stepperClass =
  'inline-flex min-h-12 min-w-12 items-center justify-center rounded-control border border-border-strong bg-surface text-fg hover:bg-surface-sunken';

function UpdateForm({
  companyId,
  item,
  onCancel,
  onDone,
  onRefresh,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  item: StockItem;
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
            <Button busy={busy} onClick={() => void send(toApplyChange(mine, note))}>
              Apply my change to the new quantity
            </Button>
          </div>
        ) : null}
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
        void send(toCount(typed, openedAt, note));
      }}
    >
      <p className="text-fg-muted">
        {item.name} · {formatQuantity(openedAt, precision)} {unit} in stock
      </p>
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
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="sm:w-auto" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="sm:w-auto" busy={busy}>
          {busy ? 'Saving…' : saveLabel(openedAt, typed)}
        </Button>
      </div>
    </form>
  );
}
