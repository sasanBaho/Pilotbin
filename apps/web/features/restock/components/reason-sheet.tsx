'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import {
  MANAGERS_ONLY,
  ORDER_MESSAGES,
  RESTOCK_MESSAGES,
  restockErrorText,
} from '../restock-messages';

/** Don't order a report, or cancel an order: which, on which request of which item. */
export interface ReasonTarget {
  kind: 'dont-order' | 'cancel-order';
  purchaseRequestId: string;
  name: string;
}

/**
 * Don't order (a report; the reason is required) and Cancel order (an order; the reason is
 * optional), managers only (D-125). The reason is one line of 200, "Everyone in the company can
 * read this.", and stays on the request. One requestId per opened sheet.
 */
export function ReasonSheet({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: ReasonTarget | null;
  timeZone: string | null;
  onClose: () => void;
  onDone: (target: ReasonTarget, text: string) => void;
  onEntitlementChange: () => void;
}) {
  const id = useId();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const inFlight = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);

  const [openedFor, setOpenedFor] = useState<ReasonTarget | null>(null);
  if (target !== openedFor) {
    setOpenedFor(target);
    if (target !== null) {
      setNote('');
      setMissing(false);
      setFailure(null);
    }
  }
  useEffect(() => {
    if (target !== null) requestId.current = newRequestId();
  }, [target]);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  const required = target?.kind === 'dont-order';

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || inFlight.current) return;
    const text = note.trim();
    if (required && text === '') {
      setMissing(true);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (target.kind === 'dont-order') {
        await restockApi.rejectReport(companyId, requestId.current, target.purchaseRequestId, text);
        onDone(target, ORDER_MESSAGES.notOrdered);
      } else {
        await restockApi.cancelOrder(
          companyId,
          requestId.current,
          target.purchaseRequestId,
          text === '' ? undefined : text,
        );
        onDone(target, ORDER_MESSAGES.cancelled);
      }
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setFailure(restockErrorText(error, target.name, timeZone, MANAGERS_ONLY));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const title =
    target === null
      ? ''
      : target.kind === 'dont-order'
        ? ORDER_MESSAGES.dontOrderTitle(target.name)
        : ORDER_MESSAGES.cancelTitle(target.name);
  return (
    <Dialog open={target !== null} title={title} placement="sheet" onCancel={onClose}>
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <p className="text-fg-muted">
          {required ? ORDER_MESSAGES.dontOrderIntro : ORDER_MESSAGES.cancelIntro}
        </p>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`} className="text-sm font-semibold text-fg">
            {required ? ORDER_MESSAGES.reason : ORDER_MESSAGES.reasonOptional}
          </label>
          <textarea
            id={`${id}-note`}
            rows={2}
            required={required}
            maxLength={RESTOCK_MESSAGES.noteMax}
            value={note}
            aria-invalid={missing ? true : undefined}
            aria-describedby={`${id}-everyone ${id}-count${missing ? ` ${id}-missing` : ''}`}
            className="w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
            onChange={(event) => {
              setNote(event.target.value);
              setMissing(false);
            }}
          />
          {missing ? (
            <p id={`${id}-missing`} className="text-sm font-semibold text-danger-fg">
              {ORDER_MESSAGES.reasonMissing}
            </p>
          ) : null}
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
            {required ? 'Cancel' : ORDER_MESSAGES.keepOrder}
          </Button>
          <Button type="submit" className="sm:w-auto" busy={busy}>
            {busy
              ? ORDER_MESSAGES.orderSaving
              : required
                ? ORDER_MESSAGES.dontOrder
                : ORDER_MESSAGES.cancelOrder}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
