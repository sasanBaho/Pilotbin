import {
  cancelPurchaseRequestInputSchema,
  closePurchaseRequestResultSchema,
  purchaseRequestDocSchema,
  reportLowStockInputSchema,
  reportLowStockResultSchema,
  sendFollowUpInputSchema,
  sendFollowUpResultSchema,
  type CompanyId,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';
import { doc, getDoc } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { invoke } from '../../../lib/firebase/invoke';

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

/** The restock calls (component tests replace this module). */
export const restockApi = { reportLowStock, sendFollowUp, withdrawReport, readReport };
