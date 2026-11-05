import { sendContactMessageInputSchema, systemClock } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { SITE_IP_SALT, siteIpSalt } from '../../../core/secrets';
import { sendContactMessage as sendContactMessageService } from '../service/site-forms';

/** Manifest: class `account`, public (no sign-in); the marketing site's contact form. */
export const sendContactMessage = defineCallable({
  name: 'sendContactMessage',
  input: sendContactMessageInputSchema,
  handler: ({ input, requestId, clientIp }) =>
    sendContactMessageService(
      input,
      { requestId, ...(clientIp === undefined ? {} : { clientIp }) },
      { clock: systemClock, salt: siteIpSalt },
    ),
  appCheck: 'limited-use',
  // Bound to the two site forms only (SECURITY §10).
  secrets: [SITE_IP_SALT],
});
