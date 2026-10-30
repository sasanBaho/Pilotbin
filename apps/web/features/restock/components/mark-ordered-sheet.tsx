'use client';

import { fitsPrecision, type CompanyId, type Precision } from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { newRequestId } from '../../../lib/ids';
import { useReferenceNames } from '../../items/queries/reference-names';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import {
  MANAGERS_ONLY,
  ORDER_MESSAGES,
  RESTOCK_MESSAGES,
  restockErrorText,
} from '../restock-messages';
import { ArrivalFields, arrivalError } from './arrival-fields';

/** One line of the order: a report, or (from the item page) an item nobody reported. */
export interface OrderLine {
  purchaseRequestId: string | null;
  itemId: string;
  name: string;
  unit: string;
  precision: number;
  /** Prefilled: what the reporter asked for, or reorder-up-to minus the quantity. */
  suggested: number | null;
  /** The item's supplier when the place knows it; undefined: read it when the sheet opens. */
  supplierId?: string | null;
}

export interface OrderTarget {
  lines: OrderLine[];
}

/** The supplier every line shares, or null (none, or different ones). */
export function sharedSupplier(ids: ReadonlyArray<string | null>): string | null {
  const [first] = ids;
  return first !== undefined && first !== null && ids.every((id) => id === first) ? first : null;
}

/**
 * Mark as ordered (FR-PUR-02, FR-PUR-03; D-125, D-128), managers only: the expected arrival date
 * (required, today up to a year ahead), a time (optional), the supplier (optional, prefilled when
 * every item has the same one) and how many of each (optional, prefilled). One report, or 2–50
 * ordered together as one order. All or nothing: a report that was ordered or closed meanwhile
 * refuses the whole call and the list reloads (`onStale`).
 */
export function MarkOrderedSheet({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onStale,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: OrderTarget | null;
  timeZone: string | null;
  onClose: () => void;
  onDone: (count: number) => void;
  onStale: (text: string) => void;
  onEntitlementChange: () => void;
}) {
  return (
    <Dialog
      open={target !== null}
      title={ORDER_MESSAGES.orderTitle(target?.lines.length ?? 0, target?.lines[0]?.name ?? '')}
      placement="sheet"
      onCancel={onClose}
    >
      {/* Mounted only while open: the supplier names and the items' suppliers are read then. */}
      {target === null ? null : (
        <OrderForm
          companyId={companyId}
          target={target}
          timeZone={timeZone}
          onClose={onClose}
          onDone={onDone}
          onStale={onStale}
          onEntitlementChange={onEntitlementChange}
        />
      )}
    </Dialog>
  );
}

function OrderForm({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onStale,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: OrderTarget;
  timeZone: string | null;
  onClose: () => void;
  onDone: (count: number) => void;
  onStale: (text: string) => void;
  onEntitlementChange: () => void;
}) {
  const id = useId();
  const names = useReferenceNames(companyId);
  const lines = target.lines;
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [supplier, setSupplier] = useState(
    () => sharedSupplier(lines.map((l) => l.supplierId ?? null)) ?? '',
  );
  const [amounts, setAmounts] = useState(() =>
    lines.map((l) => (l.suggested === null ? '' : String(l.suggested))),
  );
  const [dateError, setDateError] = useState<string | null>(null);
  const [amountErrors, setAmountErrors] = useState<Array<string | null>>(() =>
    lines.map(() => null),
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One request ID for this opened sheet: a double tap or a retry orders once.
  const [requestId] = useState(() => newRequestId());
  const inFlight = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A report doesn't carry its item's supplier: read the items for the prefill.
    if (lines.every((l) => l.supplierId !== undefined)) return undefined;
    let live = true;
    void restockApi
      .readItemSuppliers(
        companyId,
        lines.map((l) => l.itemId),
      )
      .then((ids) => {
        const shared = sharedSupplier(ids);
        if (live && shared !== null) setSupplier((now) => (now === '' ? shared : now));
      });
    return () => {
      live = false;
    };
  }, [companyId, lines]);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  const suppliers =
    names.state === 'ready'
      ? Object.entries(names.names.supplier)
          .filter(([key, entry]) => entry.status === 'active' || key === supplier)
          .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      : [];

  function parsedAmounts(): Array<number | undefined> | null {
    const errors = lines.map((line, i) => {
      const text = (amounts[i] ?? '').trim();
      if (text === '') return null;
      const value = Number(text.replace(',', '.'));
      if (!Number.isFinite(value) || value <= 0) return RESTOCK_MESSAGES.quantityInvalid(line.unit);
      return fitsPrecision(value, line.precision as Precision)
        ? null
        : RESTOCK_MESSAGES.quantityDecimals(line.precision);
    });
    setAmountErrors(errors);
    if (errors.some((e) => e !== null)) return null;
    return lines.map((_, i) => {
      const text = (amounts[i] ?? '').trim();
      return text === '' ? undefined : Number(text.replace(',', '.'));
    });
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const dateProblem = arrivalError(date, timeZone, Date.now());
    setDateError(dateProblem);
    const parsed = parsedAmounts();
    if (dateProblem !== null || parsed === null) return;
    const only = lines.at(0);
    const fromItem = lines.length === 1 && only?.purchaseRequestId === null;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await restockApi.markOrdered(
        companyId,
        requestId,
        fromItem
          ? {
              kind: 'item',
              itemId: only.itemId,
              ...(parsed[0] === undefined ? {} : { orderedQuantity: parsed[0] }),
            }
          : {
              kind: 'requests',
              lines: lines.map((line, i) => ({
                purchaseRequestId: line.purchaseRequestId ?? '',
                ...(parsed[i] === undefined ? {} : { orderedQuantity: parsed[i] }),
              })),
            },
        { date, time: time === '' ? undefined : time },
        supplier === '' ? undefined : supplier,
      );
      onDone(lines.length);
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      const code = callableErrorCode(error);
      if (code === 'REQUEST_NOT_PENDING' && !fromItem) onStale(ORDER_MESSAGES.staleSelection);
      else if (code === 'REQUEST_ALREADY_OPEN' && only !== undefined) {
        onStale(RESTOCK_MESSAGES.alreadyReported(only.name));
      } else {
        setFailure(restockErrorText(error, only?.name ?? '', timeZone, MANAGERS_ONLY));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
      <ArrivalFields
        date={date}
        time={time}
        error={dateError}
        timeZone={timeZone}
        onDate={(value) => {
          setDate(value);
          setDateError(null);
        }}
        onTime={setTime}
      />
      <SelectField
        label={ORDER_MESSAGES.supplier}
        value={supplier}
        onChange={(event) => {
          setSupplier(event.target.value);
        }}
      >
        <option value="">{ORDER_MESSAGES.noSupplier}</option>
        {suppliers.map(([key, entry]) => (
          <option key={key} value={key}>
            {entry.name}
          </option>
        ))}
      </SelectField>
      <ul aria-label="Items" className="flex max-h-72 flex-col gap-3 overflow-y-auto">
        {lines.map((line, i) => {
          const error = amountErrors[i] ?? null;
          return (
            <li key={line.purchaseRequestId ?? line.itemId} className="flex flex-col gap-1">
              <label htmlFor={`${id}-q${String(i)}`} className="text-sm font-semibold text-fg">
                {ORDER_MESSAGES.orderedAmount(line.name)}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={`${id}-q${String(i)}`}
                  inputMode="decimal"
                  value={amounts[i] ?? ''}
                  aria-invalid={error === null ? undefined : true}
                  aria-describedby={error === null ? undefined : `${id}-q${String(i)}-error`}
                  className="min-h-12 w-32 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
                  onChange={(event) => {
                    const value = event.target.value;
                    setAmounts((now) => now.map((v, j) => (j === i ? value : v)));
                  }}
                />
                <span className="text-fg-muted">{line.unit}</span>
              </div>
              {error === null ? null : (
                <p
                  id={`${id}-q${String(i)}-error`}
                  className="text-sm font-semibold text-danger-fg"
                >
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {failure === null ? null : (
        <FormAlert ref={failureRef} tone="error">
          {failure}
        </FormAlert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" className="sm:w-auto" busy={busy}>
          {busy ? ORDER_MESSAGES.orderSaving : ORDER_MESSAGES.markOrdered}
        </Button>
      </div>
    </form>
  );
}
