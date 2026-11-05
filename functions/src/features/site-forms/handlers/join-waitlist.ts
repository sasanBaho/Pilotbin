import { joinWaitlistInputSchema, systemClock } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { SITE_IP_SALT, siteIpSalt } from '../../../core/secrets';
import { joinWaitlist as joinWaitlistService } from '../service/site-forms';

/** Manifest: class `account`, public (no sign-in); the marketing site's waitlist form. */
export const joinWaitlist = defineCallable({
  name: 'joinWaitlist',
  input: joinWaitlistInputSchema,
  handler: ({ input, requestId, clientIp }) =>
    joinWaitlistService(
      input,
      { requestId, ...(clientIp === undefined ? {} : { clientIp }) },
      { clock: systemClock, salt: siteIpSalt },
    ),
  appCheck: 'limited-use',
  // Bound to the two site forms only (SECURITY §10).
  secrets: [SITE_IP_SALT],
});
