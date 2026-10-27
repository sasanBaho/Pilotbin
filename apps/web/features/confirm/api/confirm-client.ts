import {
  cancelConfirmRequestInputSchema,
  cancelConfirmRequestResultSchema,
  sendConfirmRequestInputSchema,
  sendConfirmRequestResultSchema,
  type CompanyId,
  type SendConfirmRequestInput,
} from '@pilotbin/shared';
import { collection, getCountFromServer, query, where } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { invoke } from '../../../lib/firebase/invoke';

/** One requestId per sheet (kept across retries), so a double tap can't send two (D-109). */
export const sendConfirmRequest = (
  companyId: CompanyId,
  requestId: string,
  scope: SendConfirmRequestInput['scope'],
  audience: SendConfirmRequestInput['audience'],
  message: string,
  dueDays: number,
) =>
  invoke('sendConfirmRequest', sendConfirmRequestInputSchema, sendConfirmRequestResultSchema, {
    companyId,
    requestId,
    scope,
    audience,
    message,
    dueDays,
  });

export const cancelConfirmRequest = (
  companyId: CompanyId,
  requestId: string,
  confirmRequestId: string,
) =>
  invoke(
    'cancelConfirmRequest',
    cancelConfirmRequestInputSchema,
    cancelConfirmRequestResultSchema,
    { companyId, requestId, confirmRequestId },
  );

/**
 * How many active items a category or location has: for the "more than 200" message only (the
 * server refuses without counting past 201). The same equality-only query the server runs.
 */
export async function countActiveItems(
  companyId: CompanyId,
  kind: 'category' | 'location',
  id: string,
): Promise<number> {
  const snapshot = await getCountFromServer(
    query(
      collection(getDb(), 'companies', companyId, 'items'),
      where('status', '==', 'active'),
      where(kind === 'category' ? 'categoryId' : 'locationId', '==', id),
    ),
  );
  return snapshot.data().count;
}
