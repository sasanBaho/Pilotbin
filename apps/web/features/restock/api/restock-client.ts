import {
  cancelPurchaseRequestInputSchema,
  closePurchaseRequestResultSchema,
  markOrderedInputSchema,
  markOrderedResultSchema,
  purchaseOrderDocSchema,
  purchaseRequestDocSchema,
  receiveItemInputSchema,
  receiveItemResultSchema,
  rejectPurchaseRequestInputSchema,
  reportLowStockInputSchema,
  reportLowStockResultSchema,
  sendFollowUpInputSchema,
  sendFollowUpResultSchema,
  updateExpectedArrivalInputSchema,
  updateExpectedArrivalResultSchema,
  type CompanyId,
  type MarkOrderedInput,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';
import { doc, getDoc, type QueryDocumentSnapshot } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { invoke } from '../../../lib/firebase/invoke';
import { countRestock } from '../queries/restock-counts';
import { fetchRestockPage, type RestockTab } from '../queries/restock-pages';

/**
 * Restock's calls (D-125, D-126). Each takes the requestId its screen keeps for one submission,
 * so a retry after a lost answer, or after the server gave up under contention, reports, follows
 * up or withdraws once.
 */
export const reportLowStock = (
  companyId: CompanyId,
  requestId: string,
  itemId: string,
  suggestedQuantity: number | undefined,
  note: string | undefined,
) =>
  invoke('reportLowStock', reportLowStockInputSchema, reportLowStockResultSchema, {
    companyId,
    requestId,
    itemId,
    ...(suggestedQuantity === undefined ? {} : { suggestedQuantity }),
    ...(note === undefined ? {} : { note }),
  });

export const sendFollowUp = (companyId: CompanyId, requestId: string, purchaseRequestId: string) =>
  invoke('sendFollowUp', sendFollowUpInputSchema, sendFollowUpResultSchema, {
    companyId,
    requestId,
    purchaseRequestId,
  });

export const withdrawReport = (
  companyId: CompanyId,
  requestId: string,
  purchaseRequestId: string,
) =>
  invoke(
    'cancelPurchaseRequest',
    cancelPurchaseRequestInputSchema,
    closePurchaseRequestResultSchema,
    { companyId, requestId, purchaseRequestId },
  );

/**
 * The arrival estimate: a date in the company's calendar, never a time (D-137). Without a time
 * the order is overdue from the start of the next day in the company's zone (`overdueFromMs`).
 */
export interface Arrival {
  date: string;
}

const arrivalOf = ({ date }: Arrival) => ({ expectedArrivalDate: date });

/** Mark as ordered (D-125, managers): reports from the Reported tab, or one item from its page. */
export const markOrdered = (
  companyId: CompanyId,
  requestId: string,
  target: MarkOrderedInput['target'],
  arrival: Arrival,
  supplierId: string | undefined,
) =>
  invoke('markOrdered', markOrderedInputSchema, markOrderedResultSchema, {
    companyId,
    requestId,
    target,
    ...arrivalOf(arrival),
    ...(supplierId === undefined ? {} : { supplierId }),
  });

export const changeArrival = (
  companyId: CompanyId,
  requestId: string,
  purchaseRequestId: string,
  arrival: Arrival,
) =>
  invoke(
    'updateExpectedArrival',
    updateExpectedArrivalInputSchema,
    updateExpectedArrivalResultSchema,
    { companyId, requestId, purchaseRequestId, ...arrivalOf(arrival) },
  );

/** Don't order (managers): the reason is required. */
export const rejectReport = (
  companyId: CompanyId,
  requestId: string,
  purchaseRequestId: string,
  note: string,
) =>
  invoke(
    'rejectPurchaseRequest',
    rejectPurchaseRequestInputSchema,
    closePurchaseRequestResultSchema,
    {
      companyId,
      requestId,
      purchaseRequestId,
      note,
    },
  );

/** Cancel order (managers): the reason is optional. */
export const cancelOrder = (
  companyId: CompanyId,
  requestId: string,
  purchaseRequestId: string,
  note: string | undefined,
) =>
  invoke(
    'cancelPurchaseRequest',
    cancelPurchaseRequestInputSchema,
    closePurchaseRequestResultSchema,
    { companyId, requestId, purchaseRequestId, ...(note === undefined ? {} : { note }) },
  );

/**
 * Receive delivery (any member): what arrived, and whether the order is complete. From the
 * Update dialog, `expectedQuantity` is the quantity it opened at (D-087's conflict check).
 */
export const receiveDelivery = (
  companyId: CompanyId,
  requestId: string,
  purchaseRequestId: string,
  delivery: {
    quantity: number;
    complete: boolean;
    expectedQuantity?: number | undefined;
    note?: string | undefined;
  },
) =>
  invoke('receiveItem', receiveItemInputSchema, receiveItemResultSchema, {
    companyId,
    requestId,
    purchaseRequestId,
    quantity: delivery.quantity,
    complete: delivery.complete,
    ...(delivery.expectedQuantity === undefined
      ? {}
      : { expectedQuantity: delivery.expectedQuantity }),
    ...(delivery.note === undefined ? {} : { note: delivery.note }),
  });

/** One page of a Restock tab (25 reads at most). */
export const readTabPage = (
  companyId: CompanyId,
  tab: RestockTab,
  after: QueryDocumentSnapshot | null,
) => fetchRestockPage(getDb(), companyId, tab, after);

/**
 * The items' suppliers, for Mark as ordered's prefill (one read per item, managers only, when
 * the sheet opens): a report doesn't carry its item's supplier. Unreadable items count as none.
 */
export async function readItemSuppliers(
  companyId: CompanyId,
  itemIds: readonly string[],
): Promise<Array<string | null>> {
  return Promise.all(
    itemIds.map(async (itemId) => {
      try {
        const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'items', itemId));
        const value: unknown = snapshot.get('supplierId');
        return typeof value === 'string' && value !== '' ? value : null;
      } catch {
        return null;
      }
    }),
  );
}

/** One report or order (1 read): only when the item points to one. Null if missing or unreadable. */
export async function readReport(
  companyId: CompanyId,
  purchaseRequestId: string,
): Promise<PurchaseRequestDoc | null> {
  const snapshot = await getDoc(
    doc(getDb(), 'companies', companyId, 'purchaseRequests', purchaseRequestId),
  );
  const parsed = purchaseRequestDocSchema.safeParse(snapshot.data());
  return parsed.success ? parsed.data : null;
}

/** How many items an order group holds (1 read); null if missing or unreadable. */
export async function readOrderSize(companyId: CompanyId, orderId: string): Promise<number | null> {
  const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'purchaseOrders', orderId));
  const parsed = purchaseOrderDocSchema.safeParse(snapshot.data());
  return parsed.success ? parsed.data.itemCount : null;
}

/** The restock calls (component tests replace this module). */
export const restockApi = {
  reportLowStock,
  sendFollowUp,
  withdrawReport,
  readReport,
  markOrdered,
  changeArrival,
  rejectReport,
  cancelOrder,
  receiveDelivery,
  readTabPage,
  countRestock,
  readItemSuppliers,
  readOrderSize,
};
