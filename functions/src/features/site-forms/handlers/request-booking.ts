import { requestBookingInputSchema, systemClock } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { SITE_IP_SALT, siteIpSalt } from '../../../core/secrets';
import { resendSender } from '../../notifications/email-sender';
import { RESEND_API_KEY, validateResendKey } from '../../notifications/notify-config';
import { requestBooking as requestBookingService } from '../service/booking';

/** Manifest: class `account`, public (no sign-in); the marketing site's Book page (D-203). */
export const requestBooking = defineCallable({
  name: 'requestBooking',
  input: requestBookingInputSchema,
  handler: ({ input, requestId, clientIp }) =>
    requestBookingService(
      input,
      { requestId, ...(clientIp === undefined ? {} : { clientIp }) },
      {
        clock: systemClock,
        salt: siteIpSalt,
        sender: () => resendSender(validateResendKey(RESEND_API_KEY.value())),
      },
    ),
  appCheck: 'limited-use',
  // The site forms' salt, and Resend for the one email to hello@ (SECURITY §10).
  secrets: [SITE_IP_SALT, RESEND_API_KEY],
});
