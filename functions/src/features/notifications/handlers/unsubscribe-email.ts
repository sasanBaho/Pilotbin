import { systemClock, unsubscribeEmailInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { NOTIFY_LINK_KEY, validateLinkKey } from '../notify-config';
import { unsubscribeEmail as run } from '../service/unsubscribe';

/** Manifest: class `account`, public: the email's unsubscribe link, no sign-in (D-180 §8). */
export const unsubscribeEmail = defineCallable({
  name: 'unsubscribeEmail',
  input: unsubscribeEmailInputSchema,
  secrets: [NOTIFY_LINK_KEY],
  handler: ({ input }) =>
    run(input.token, {
      clock: systemClock,
      linkKey: () => validateLinkKey(NOTIFY_LINK_KEY.value()),
    }),
});
