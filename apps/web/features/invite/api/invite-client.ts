import {
  acceptInviteInputSchema,
  acceptInviteResultSchema,
  type AcceptInviteResult,
} from '@pilotbin/shared';
import { httpsCallable } from 'firebase/functions';

import { getFunctionsClient } from '../../../lib/firebase/client';
import type { InviteRef } from '../pending-invite';

/** acceptInvite (D-067): the role and email come from the server, never from here. */
export async function acceptInvite(invite: InviteRef): Promise<AcceptInviteResult> {
  const payload = acceptInviteInputSchema.parse(invite);
  const callable = httpsCallable<typeof payload>(getFunctionsClient(), 'acceptInvite');
  const { data } = await callable(payload);
  return acceptInviteResultSchema.parse(data);
}
