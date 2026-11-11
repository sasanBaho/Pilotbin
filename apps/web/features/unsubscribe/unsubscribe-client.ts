import { unsubscribeEmailInputSchema, unsubscribeEmailResultSchema } from '@pilotbin/shared';

import { invoke } from '../../lib/firebase/invoke';

/** The email's unsubscribe link (D-180 §8): public, the token is the proof. */
export const unsubscribeEmail = (token: string) =>
  invoke('unsubscribeEmail', unsubscribeEmailInputSchema, unsubscribeEmailResultSchema, { token });
