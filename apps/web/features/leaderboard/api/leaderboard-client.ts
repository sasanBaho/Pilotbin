import {
  dismissThanksInputSchema,
  dismissThanksResultSchema,
  sendThanksInputSchema,
  sendThanksResultSchema,
  type CompanyId,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** One requestId per dialog (kept across retries), so a double tap can't send twice (D-201). */
export const sendThanks = (
  companyId: CompanyId,
  requestId: string,
  toUid: string,
  message: string,
  reward: string | null,
) =>
  invoke('sendThanks', sendThanksInputSchema, sendThanksResultSchema, {
    companyId,
    requestId,
    toUid,
    message,
    ...(reward === null ? {} : { reward }),
  });

export const dismissThanks = (companyId: CompanyId) =>
  invoke('dismissThanks', dismissThanksInputSchema, dismissThanksResultSchema, { companyId });
