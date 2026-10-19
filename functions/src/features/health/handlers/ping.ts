import { buildPong, pingInputSchema, type PingResult } from '@pilotbin/shared';
import { HttpsError, onCall } from 'firebase-functions/v2/https';

import { FUNCTIONS_REGION } from '../../../core/config';

/**
 * Phase 0 Spike A: proves packages/shared is bundled into Functions. Unauthenticated and
 * touches no data; the Phase 1 callable wrapper (auth, App Check, rate limit) replaces the
 * hand-rolled validation here before anything is deployed.
 */
export const ping = onCall<unknown, PingResult>({ region: FUNCTIONS_REGION }, (request) => {
  const parsed = pingInputSchema.safeParse(request.data ?? {});
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'INVALID_INPUT');
  }
  return buildPong(parsed.data);
});
