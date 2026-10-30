import {
  addQuantities,
  fitsPrecision,
  formatQuantity,
  MAX_QUANTITY,
  MAX_RECEIPTS,
  type Precision,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';

import { ORDER_MESSAGES, RESTOCK_MESSAGES } from './restock-messages';

/**
 * Receiving (FR-PUR-04, D-125 §10, D-128), pure: what the Receive delivery sheet and the Update
 * dialog's "Is this the order arriving?" decide before calling receiveItem. The server decides
 * again.
 */
export type OrderState = Pick<
  PurchaseRequestDoc,
  'orderedQuantity' | 'receivedQuantity' | 'receiptCount' | 'precision' | 'unit'
>;

/** The 20th delivery must complete or close the order: only Yes is offered. */
export const isLastReceipt = (order: Pick<OrderState, 'receiptCount'>) =>
  order.receiptCount >= MAX_RECEIPTS - 1;

/** What's left to arrive, when an ordered quantity was given and some is left; else null. */
export function stillToCome(order: OrderState): number | null {
  if (order.orderedQuantity === undefined) return null;
  const left = addQuantities(
    order.orderedQuantity,
    -order.receivedQuantity,
    order.precision as Precision,
  );
  return left > 0 ? left : null;
}

/**
 * "Is the order complete?" before anyone answers: Yes on the 20th delivery, or when this one
 * reaches the ordered amount; otherwise No. (The Update dialog asks whether it's the order at
 * all with nothing selected; this is the second question, under Yes.)
 */
export function defaultComplete(order: OrderState, quantity: number | null): boolean {
  if (isLastReceipt(order)) return true;
  if (order.orderedQuantity === undefined || quantity === null) return false;
  return (
    addQuantities(order.receivedQuantity, quantity, order.precision as Precision) >=
    order.orderedQuantity
  );
}

/** The typed quantity received, or why it can't be sent. 0 only closes an order that has some. */
export function receivedProblem(
  text: string,
  complete: boolean,
  order: OrderState,
): { quantity: number } | { error: string } {
  const trimmed = text.trim().replace(',', '.');
  const value = trimmed === '' ? Number.NaN : Number(trimmed);
  if (!/^\d+(\.\d+)?$/.test(trimmed) || !Number.isFinite(value) || value > MAX_QUANTITY) {
    return { error: RESTOCK_MESSAGES.quantityInvalid(order.unit) };
  }
  if (!fitsPrecision(value, order.precision as Precision)) {
    return { error: RESTOCK_MESSAGES.quantityDecimals(order.precision) };
  }
  if (value === 0) {
    if (order.receivedQuantity <= 0) return { error: ORDER_MESSAGES.zeroFirst };
    if (!complete) return { error: ORDER_MESSAGES.zeroNeedsYes };
  }
  return { quantity: value };
}

/** The notice after a delivery: "Received 6 box. More is coming.", or the order complete. */
export function receivedNotice(
  quantity: number,
  complete: boolean,
  order: Pick<OrderState, 'precision' | 'unit'>,
): string {
  if (quantity === 0) return ORDER_MESSAGES.closedEmpty;
  const amount = `${formatQuantity(quantity, order.precision)} ${order.unit}`;
  return complete ? ORDER_MESSAGES.receivedAll(amount) : ORDER_MESSAGES.receivedPart(amount);
}
