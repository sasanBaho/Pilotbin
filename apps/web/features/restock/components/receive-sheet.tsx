'use client';

import { formatQuantity, type CompanyId, type ReceiveItemResult } from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { newRequestId } from '../../../lib/ids';
import { adjustStock } from '../../items/api/items-client';
import { adjustMessage, NOTE_HINT, NOTE_MAX, noteCounter } from '../../items/stock-adjust';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import { turnedOffMeanwhile, useLatest } from '../../company/employee-access';
import {
  defaultComplete,
  isLastReceipt,
  receivedNotice,
  receivedProblem,
  stillToCome,
  type OrderState,
} from '../receive';
import { ORDER_MESSAGES, restockErrorText } from '../restock-messages';
import { CompleteChoice } from './complete-choice';

/** The order a delivery is for. */
export interface ReceiveTarget {
  purchaseRequestId: string;
  itemId: string;
  name: string;
  order: OrderState;
}

/** What a save did: a delivery, or (the order closed meanwhile) an ordinary Add stock. */
export type Received =
  | { kind: 'delivery'; result: ReceiveItemResult; text: string }
  | { kind: 'stock'; quantity: number; lowStock: boolean; text: string };

/**
 * Receive delivery (FR-PUR-04; D-125 §10), every member, on an order: the quantity received
 * (prefilled with what's left when an ordered quantity was given), "Is the order complete?" (Yes
 * by default when this reaches the ordered amount; only Yes on the 20th delivery), an optional
 * note for History, and, before saving, that a delivery can't be corrected afterwards. 0 with
 * Yes closes an order that has received something. If someone completed or cancelled the order
 * meanwhile, it offers to add the quantity to stock instead, so a real delivery is never lost.
 */
export function ReceiveSheet({
  companyId,
  target,
  timeZone,
  canReceive = true,
  onClose,
  onTurnedOff,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: ReceiveTarget | null;
  timeZone: string | null;
  /** This member may receive deliveries (D-135), live. */
  canReceive?: boolean;
  onClose: () => void;
  /** Refused because a manager turned "Receive deliveries" off meanwhile (D-135 §5.3). */
  onTurnedOff?: () => void;
  onDone: (target: ReceiveTarget, received: Received) => void;
  onEntitlementChange: () => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [complete, setComplete] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The order closed meanwhile: the quantity that can go to stock instead. */
  const [gone, setGone] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const inFlight = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);
  const allowed = useLatest(canReceive);

  const [openedFor, setOpenedFor] = useState<ReceiveTarget | null>(null);
  if (target !== openedFor) {
    setOpenedFor(target);
    if (target !== null) {
      const left = stillToCome(target.order);
      setText(left === null ? '' : String(left));
      setComplete(null);
      setNote('');
      setError(null);
      setFailure(null);
      setGone(null);
    }
  }
  useEffect(() => {
    if (target !== null) requestId.current = newRequestId();
  }, [target]);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  const typed = Number(text.trim().replace(',', '.'));
  const last = target !== null && isLastReceipt(target.order);
  /** Untouched, the answer follows the quantity (D-125 §10); the 20th is always Yes. */
  const isComplete =
    last ||
    (complete ??
      (target !== null &&
        defaultComplete(
          target.order,
          text.trim() === '' || !Number.isFinite(typed) ? null : typed,
        )));

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || inFlight.current) return;
    const checked = receivedProblem(text, isComplete, target.order);
    if ('error' in checked) {
      setError(checked.error);
      return;
    }
    setError(null);
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const trimmed = note.trim();
    try {
      const result = await restockApi.receiveDelivery(
        companyId,
        requestId.current,
        target.purchaseRequestId,
        {
          quantity: checked.quantity,
          complete: isComplete,
          note: trimmed === '' ? undefined : trimmed,
        },
      );
      onDone(target, {
        kind: 'delivery',
        result,
        text: receivedNotice(checked.quantity, isComplete, target.order),
      });
    } catch (caught) {
      if (changesEntitlement(caught)) onEntitlementChange();
      if (onTurnedOff !== undefined && turnedOffMeanwhile(caught, allowed.current)) {
        onTurnedOff();
      } else if (callableErrorCode(caught) === 'REQUEST_NOT_ORDERED' && checked.quantity > 0) {
        setGone(checked.quantity);
      } else {
        setFailure(restockErrorText(caught, target.name, timeZone));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /** The order is gone: the same quantity as an ordinary Add stock (the same submission). */
  async function addInstead(quantity: number) {
    if (target === null || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    const trimmed = note.trim();
    try {
      const result = await adjustStock(companyId, target.itemId, requestId.current, {
        mode: 'delta',
        delta: quantity,
        ...(trimmed === '' ? {} : { note: trimmed }),
      });
      onDone(target, {
        kind: 'stock',
        quantity: result.quantity,
        lowStock: result.lowStock,
        text: ORDER_MESSAGES.addedInstead(
          `${formatQuantity(quantity, target.order.precision)} ${target.order.unit}`,
        ),
      });
    } catch (caught) {
      if (changesEntitlement(caught)) onEntitlementChange();
      setFailure(adjustMessage(caught, target.name));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={target !== null}
      title={target === null ? '' : ORDER_MESSAGES.receiveTitle(target.name)}
      placement="sheet"
      onCancel={onClose}
    >
      {gone !== null && target !== null ? (
        <div className="flex flex-col gap-4">
          <FormAlert tone="warning">{ORDER_MESSAGES.goneMeanwhile}</FormAlert>
          {failure === null ? null : (
            <FormAlert ref={failureRef} tone="error">
              {failure}
            </FormAlert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button className="sm:w-auto" busy={busy} onClick={() => void addInstead(gone)}>
              {ORDER_MESSAGES.asStock}
            </Button>
          </div>
        </div>
      ) : (
        <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-quantity`} className="text-sm font-semibold text-fg">
              {ORDER_MESSAGES.received}
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`${id}-quantity`}
                inputMode="decimal"
                value={text}
                aria-invalid={error === null ? undefined : true}
                aria-describedby={error === null ? undefined : `${id}-quantity-error`}
                className="min-h-12 w-32 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
                onChange={(event) => {
                  setText(event.target.value);
                }}
              />
              <span className="text-fg-muted">{target?.order.unit}</span>
            </div>
            {error === null ? null : (
              <p id={`${id}-quantity-error`} className="text-sm font-semibold text-danger-fg">
                {error}
              </p>
            )}
            {target !== null && target.order.receivedQuantity > 0 ? (
              <p className="text-sm text-fg-muted">{ORDER_MESSAGES.zeroCloses}</p>
            ) : null}
          </div>
          <CompleteChoice last={last} value={isComplete} onChange={setComplete} />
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
          <p id={`${id}-final`} className="text-sm font-semibold text-fg">
            {ORDER_MESSAGES.final}
          </p>
          {failure === null ? null : (
            <FormAlert ref={failureRef} tone="error">
              {failure}
            </FormAlert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="sm:w-auto"
              busy={busy}
              aria-describedby={`${id}-final`}
            >
              {busy ? ORDER_MESSAGES.orderSaving : ORDER_MESSAGES.saveDelivery}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
