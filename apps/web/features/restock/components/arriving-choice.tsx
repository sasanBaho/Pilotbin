'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useState, type ReactNode } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { useOpenReport } from '../queries/use-open-report';
import { defaultComplete, isLastReceipt, type OrderState } from '../receive';
import { arrivalLabel, ORDER_MESSAGES, RESTOCK_MESSAGES } from '../restock-messages';
import { ChoicePair, CompleteChoice } from './complete-choice';

export interface Arriving {
  /** The item is on order and the change is an increase: the question is asked. */
  asking: boolean;
  /** Yes: the save is the delivery, through receiveItem. */
  delivering: boolean;
  /** Save stays off: nothing chosen yet, or Yes before the order has loaded. */
  blocksSave: boolean;
  complete: boolean;
  /** The order, for the delivery's words. */
  order: OrderState | null;
  /** The order closed meanwhile (REQUEST_NOT_ORDERED): ask no more; the save is ordinary. */
  markGone: () => void;
  node: ReactNode;
}

/**
 * "Is this the order arriving?" in the Update dialog (FR-PUR-04; D-125 §10, owner: asked before
 * saving, with no preselected answer): only when the item is on order (`orderId`) and the typed
 * quantity is above the one the dialog opened at. "No, an ordinary change" / "Yes, record it as
 * the delivery", neither selected, and Save stays off until one is. Yes reveals "Is the order
 * complete?". In every other case it asks nothing and the dialog is unchanged. The order is read
 * once (1 read), only for an item on order.
 */
export function useArriving(
  companyId: CompanyId,
  orderId: string | undefined,
  openedAt: number,
  typed: number | null,
): Arriving {
  const [gone, setGone] = useState(false);
  const { report } = useOpenReport(companyId, gone ? undefined : orderId);
  const [answer, setAnswer] = useState<boolean | null>(null);
  const [complete, setComplete] = useState<boolean | null>(null);

  const ready = report.state === 'ready' && report.request.status === 'ordered';
  const order: OrderState | null = ready ? report.request : null;
  const asking = !gone && orderId !== undefined && typed !== null && typed > openedAt;
  const delivering = asking && answer === true;
  const increase = typed === null ? null : typed - openedAt;
  const isComplete =
    order !== null && (isLastReceipt(order) || (complete ?? defaultComplete(order, increase)));

  const node = asking ? (
    <div className="flex flex-col gap-3 rounded-control border border-border p-3">
      {report.state === 'ready' && report.request.expectedArrivalDate !== undefined ? (
        <p className="text-sm text-fg-muted">
          {ORDER_MESSAGES.onOrderSince(
            arrivalLabel(report.request.expectedArrivalDate, report.request.expectedArrivalTime),
          )}
        </p>
      ) : null}
      <ChoicePair
        legend={ORDER_MESSAGES.arriving}
        yes={ORDER_MESSAGES.arrivingYes}
        no={ORDER_MESSAGES.arrivingNo}
        value={answer}
        onChange={setAnswer}
      />
      {answer === true && order !== null ? (
        <CompleteChoice last={isLastReceipt(order)} value={isComplete} onChange={setComplete} />
      ) : null}
      {answer === true && report.state === 'loading' ? (
        <p role="status" className="text-sm text-fg-muted">
          Loading…
        </p>
      ) : null}
      {answer === true && (report.state === 'error' || (report.state === 'ready' && !ready)) ? (
        <FormAlert tone="warning">{RESTOCK_MESSAGES.loadFailed}</FormAlert>
      ) : null}
      {answer === true ? (
        <p className="text-sm font-semibold text-fg">{ORDER_MESSAGES.final}</p>
      ) : null}
    </div>
  ) : null;

  return {
    asking,
    delivering,
    blocksSave: asking && (answer === null || (answer && !ready)),
    complete: isComplete,
    order,
    markGone: () => {
      setGone(true);
      setAnswer(null);
    },
    node,
  };
}
