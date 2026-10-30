import type { PurchaseRequestDoc } from '@pilotbin/shared';

import type { ArrivalTarget } from './components/arrival-sheet';
import type { OrderLine } from './components/mark-ordered-sheet';
import type { ReceiveTarget } from './components/receive-sheet';

/**
 * What each order sheet needs from a report or an order (D-128), from the request alone: the
 * item page's card and the Restock lists build the same targets.
 */
export function orderLineOf(id: string, request: PurchaseRequestDoc): OrderLine {
  return {
    purchaseRequestId: id,
    itemId: request.itemId,
    name: request.itemName,
    unit: request.unit,
    precision: request.precision,
    suggested: request.suggestedQuantity ?? null,
  };
}

export function receiveTargetOf(id: string, request: PurchaseRequestDoc): ReceiveTarget {
  return {
    purchaseRequestId: id,
    itemId: request.itemId,
    name: request.itemName,
    order: {
      ...(request.orderedQuantity === undefined
        ? {}
        : { orderedQuantity: request.orderedQuantity }),
      receivedQuantity: request.receivedQuantity,
      receiptCount: request.receiptCount,
      precision: request.precision,
      unit: request.unit,
    },
  };
}

export function arrivalTargetOf(id: string, request: PurchaseRequestDoc): ArrivalTarget {
  return {
    purchaseRequestId: id,
    name: request.itemName,
    date: request.expectedArrivalDate ?? '',
    time: request.expectedArrivalTime,
    changes: request.arrivalChangeCount,
  };
}
