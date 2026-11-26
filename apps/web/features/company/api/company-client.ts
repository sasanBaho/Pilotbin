import {
  createCompanyInputSchema,
  createCompanyResultSchema,
  isValidTimeZone,
  type CreateCompanyResult,
} from '@pilotbin/shared';
import { httpsCallable } from 'firebase/functions';

import { track } from '../../../lib/analytics/analytics';
import { getFunctionsClient } from '../../../lib/firebase/client';

/** Used when the browser reports no (or an unknown) time zone; editable in settings later. */
export const FALLBACK_TIME_ZONE = 'UTC';

/** The company time zone comes from this device (D-035). */
export function deviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : FALLBACK_TIME_ZONE;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/**
 * Calls the createCompany callable. Role, membership, plan and trial are decided by the server;
 * the client sends only the name, the device time zone and the requestId.
 */
export async function createCompany(input: {
  name: string;
  timezone: string;
  requestId: string;
}): Promise<CreateCompanyResult> {
  const payload = createCompanyInputSchema.parse(input);
  const callable = httpsCallable<typeof payload>(getFunctionsClient(), 'createCompany');
  const { data } = await callable(payload);
  const result = createCompanyResultSchema.parse(data);
  // Every new company starts on the trial plan (D-209 counts both; not on a retried request).
  if (result.created) {
    track('company_created', {});
    track('trial_started', {});
  }
  return result;
}
