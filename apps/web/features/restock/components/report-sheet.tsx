'use client';

import { fitsPrecision, type CompanyId, type Precision } from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import { openReportOf, RESTOCK_MESSAGES, restockErrorText } from '../restock-messages';

/** The item a report is for, as the place that opens the sheet knows it. */
export interface ReportTarget {
  id: string;
  name: string;
  unit: string;
  precision: number;
  /** Prefilled: reorder-up-to minus the quantity, when set and above 0 (D-125). */
  suggested: number | null;
}

export type ReportOutcome =
  | { kind: 'reported'; purchaseRequestId: string }
  /** Someone else's report was already open: the place shows it and points to it. */
  | { kind: 'already'; purchaseRequestId: string | null };

/**
 * "Report low stock" (FR-LOW-02, D-125, D-126): how many to order (optional, prefilled with
 * reorder-up-to minus the quantity), a note (optional, one line, 200 characters with a counter),
 * "Everyone in the company can read this.", and Report. One requestId per opened sheet, kept
 * across retries, so a double tap, a lost answer or a contended attempt reports once. An item
 * someone has reported meanwhile closes the sheet with `already`; any other failure stays in it.
 */
export function ReportSheet({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: ReportTarget | null;
  timeZone: string | null;
  onClose: () => void;
  onDone: (target: ReportTarget, outcome: ReportOutcome) => void;
  onEntitlementChange: () => void;
}) {
  const id = useId();
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [quantityError, setQuantityError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const inFlight = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);

  const [openedFor, setOpenedFor] = useState<ReportTarget | null>(null);
  if (target !== openedFor) {
    setOpenedFor(target);
    if (target !== null) {
      setQuantity(target.suggested === null ? '' : String(target.suggested));
      setNote('');
      setQuantityError(null);
      setFailure(null);
    }
  }
  useEffect(() => {
    if (target !== null) requestId.current = newRequestId();
  }, [target]);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  function parsedQuantity(item: ReportTarget): number | undefined | 'invalid' {
    const text = quantity.trim();
    if (text === '') return undefined;
    const value = Number(text.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      setQuantityError(RESTOCK_MESSAGES.quantityInvalid(item.unit));
      return 'invalid';
    }
    if (!fitsPrecision(value, item.precision as Precision)) {
      setQuantityError(RESTOCK_MESSAGES.quantityDecimals(item.precision));
      return 'invalid';
    }
    return value;
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || inFlight.current) return;
    setQuantityError(null);
    const amount = parsedQuantity(target);
    if (amount === 'invalid') return;
    const text = note.trim();
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await restockApi.reportLowStock(
        companyId,
        requestId.current,
        target.id,
        amount,
        text === '' ? undefined : text,
      );
      onDone(target, { kind: 'reported', purchaseRequestId: result.purchaseRequestId });
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      const open = openReportOf(error);
      if (open !== null) onDone(target, { kind: 'already', purchaseRequestId: open });
      else setFailure(restockErrorText(error, target.name, timeZone));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      title={target === null ? '' : RESTOCK_MESSAGES.sheetTitle(target.name)}
      placement="sheet"
      onCancel={onClose}
    >
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <p className="text-fg-muted">{RESTOCK_MESSAGES.sheetIntro}</p>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-quantity`} className="text-sm font-semibold text-fg">
            {RESTOCK_MESSAGES.quantityLabel}
          </label>
          <div className="flex items-center gap-2">
            <input
              id={`${id}-quantity`}
              inputMode="decimal"
              value={quantity}
              aria-invalid={quantityError === null ? undefined : true}
              aria-describedby={quantityError === null ? undefined : `${id}-quantity-error`}
              className="min-h-12 w-32 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
              onChange={(event) => {
                setQuantity(event.target.value);
              }}
            />
            <span className="text-fg-muted">{target?.unit}</span>
          </div>
          {quantityError === null ? null : (
            <p id={`${id}-quantity-error`} className="text-sm font-semibold text-danger-fg">
              {quantityError}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`} className="text-sm font-semibold text-fg">
            {RESTOCK_MESSAGES.noteLabel}
          </label>
          <textarea
            id={`${id}-note`}
            rows={2}
            maxLength={RESTOCK_MESSAGES.noteMax}
            value={note}
            aria-describedby={`${id}-everyone ${id}-count`}
            className="w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg"
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
          <div className="flex items-start justify-between gap-3 text-sm text-fg-muted">
            <p id={`${id}-everyone`}>{RESTOCK_MESSAGES.everyone}</p>
            <p id={`${id}-count`} className="shrink-0">
              {`${String(note.length)}/${String(RESTOCK_MESSAGES.noteMax)}`}
            </p>
          </div>
        </div>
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
            {busy ? RESTOCK_MESSAGES.submitting : RESTOCK_MESSAGES.submit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
