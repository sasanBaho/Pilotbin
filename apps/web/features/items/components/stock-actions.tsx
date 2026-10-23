'use client';

import type { AdjustStockResult, CompanyId } from '@pilotbin/shared';
import { formatQuantity } from '@pilotbin/shared';
import { Minus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { ErrorIcon } from '../../../components/ui/text-field';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { changesEntitlement } from '../../members/member-errors';
import { adjustStock } from '../api/items-client';
import {
  adjustMessage,
  amountError,
  amountLabel,
  previewLine,
  previewQuantity,
  resultNotice,
  STOCK_MESSAGES,
  STOCK_TITLES,
  stepAmount,
  toChange,
  type StockAction,
} from '../stock-adjust';

export interface StockItem {
  id: string;
  name: string;
  unit: string;
  precision: number;
  quantity: number;
}

const ACTIONS: StockAction[] = ['used', 'add', 'count'];

/**
 * "Used", "Add stock" and "Set counted quantity" on an item's page (D-083, D-084): every
 * member, on an active item in a company with full access (the page decides). One row of three
 * 48 px buttons; each opens a bottom sheet on phones and a dialog from 640 px. The result updates
 * the page from the callable's answer (`onResult`, no read) and is announced in a status region
 * that is always present, so screen readers hear every change.
 */
export function StockActions({
  companyId,
  item,
  onResult,
  onRefresh,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  item: StockItem;
  /** The result, and how it was entered (a change or a count). */
  onResult: (result: AdjustStockResult, mode: 'delta' | 'set') => void;
  /** Re-reads the item (one read) for "Count again"; resolves to its quantity. */
  onRefresh: () => Promise<number>;
  onEntitlementChange: () => void;
}) {
  const [open, setOpen] = useState<StockAction | null>(null);
  const [notice, setNotice] = useState('');
  return (
    <section aria-label="Change the stock" className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2 sm:flex sm:gap-3">
        {ACTIONS.map((action) => (
          <Button
            key={action}
            variant={action === 'used' ? 'primary' : 'secondary'}
            className="px-2 text-sm leading-tight sm:w-auto sm:px-5 sm:text-base"
            onClick={() => {
              setNotice('');
              setOpen(action);
            }}
          >
            {STOCK_TITLES[action]}
          </Button>
        ))}
      </div>
      <div role="status" aria-live="polite">
        {notice !== '' ? (
          <p className="rounded-control border-l-4 border-current bg-success-bg px-4 py-3 text-base text-success-fg">
            {notice}
          </p>
        ) : null}
      </div>
      <Dialog
        open={open !== null}
        title={open === null ? '' : STOCK_TITLES[open]}
        placement="sheet"
        onCancel={() => {
          setOpen(null);
        }}
      >
        {open !== null ? (
          <StockForm
            key={open}
            action={open}
            companyId={companyId}
            item={item}
            onCancel={() => {
              setOpen(null);
            }}
            onDone={(result) => {
              setOpen(null);
              setNotice(resultNotice(open, result, item.precision, item.unit));
              onResult(result, open === 'count' ? 'set' : 'delta');
            }}
            onRefresh={onRefresh}
            onEntitlementChange={onEntitlementChange}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

function StockForm({
  action,
  companyId,
  item,
  onCancel,
  onDone,
  onRefresh,
  onEntitlementChange,
}: {
  action: StockAction;
  companyId: CompanyId;
  item: StockItem;
  onCancel: () => void;
  onDone: (result: AdjustStockResult) => void;
  onRefresh: () => Promise<number>;
  onEntitlementChange: () => void;
}) {
  const { unit, precision } = item;
  const startText = action === 'count' ? String(item.quantity < 0 ? 0 : item.quantity) : '1';
  const [text, setText] = useState(startText);
  const [showError, setShowError] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The quantity a count was opened at (sent as expectedQuantity); null after "Save anyway". */
  const [current, setCurrent] = useState(item.quantity);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  // One request ID for this dialog: a double tap, a retry and "Save anyway" make one movement.
  const [requestId] = useState(() => crypto.randomUUID());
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

  const error = amountError(action, text, precision);
  const next = previewQuantity(action, current, text, precision);
  const amountText = `${formatQuantity(Number(text.replace(',', '.')), precision)} ${unit}`;

  async function save(expected: number | null) {
    if (saving.current) return; // taps while saving are ignored
    if (error !== undefined) {
      setShowError(true);
      inputRef.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      onDone(
        await adjustStock(
          companyId,
          item.id,
          requestId,
          toChange(action, text, action === 'count' ? expected : null),
        ),
      );
    } catch (caught) {
      if (callableErrorCode(caught) === 'QUANTITY_CHANGED') {
        setChanged(true);
      } else {
        if (changesEntitlement(caught)) onEntitlementChange();
        setFailure(adjustMessage(caught, item.name));
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function countAgain() {
    setFailure(null);
    try {
      const latest = await onRefresh();
      setCurrent(latest);
      setText(String(latest < 0 ? 0 : latest));
      setChanged(false);
      setTimeout(() => inputRef.current?.select());
    } catch {
      setFailure(STOCK_MESSAGES.refreshFailed);
    }
  }

  if (changed) {
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="warning">{STOCK_MESSAGES.changed(item.name, amountText)}</FormAlert>
        {failure !== null ? (
          <FormAlert ref={alertRef} tone="error">
            {failure}
          </FormAlert>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={() => void countAgain()}>
            Count again
          </Button>
          <Button
            className="sm:w-auto"
            busy={busy}
            onClick={() => {
              void save(null);
            }}
          >
            {busy ? 'Saving…' : 'Save anyway'}
          </Button>
        </div>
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
        void save(current);
      }}
    >
      <p className="text-fg-muted">
        {item.name} · {formatQuantity(current, precision)} {unit} in stock
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold text-fg">
          {amountLabel(action, unit)}
        </label>
        <div className="flex items-stretch gap-2">
          <button
            type="button"
            aria-label="One less"
            className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-control border border-border-strong bg-surface text-fg hover:bg-surface-sunken"
            onClick={() => {
              setText(stepAmount(action, text, -1, precision));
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
              aria-describedby={`${id}-preview${fieldError !== undefined ? ` ${id}-error` : ''}`}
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
            className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-control border border-border-strong bg-surface text-fg hover:bg-surface-sunken"
            onClick={() => {
              setText(stepAmount(action, text, 1, precision));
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
      <p id={`${id}-preview`} className="text-lg font-semibold text-fg">
        {next === null ? ' ' : previewLine(current, next, precision, unit)}
      </p>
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
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}
