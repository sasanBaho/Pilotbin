import { systemClock } from '@pilotbin/shared';
import { onRequest } from 'firebase-functions/v2/https';

import { FUNCTIONS_REGION } from '../../../core/config';
import { HTTP_FUNCTIONS } from '../../../core/http-functions';
import { RESEND_WEBHOOK_SECRET } from '../notify-config';
import { handleResendWebhook } from '../service/resend-webhook';

/**
 * Resend's webhook (D-180 §10): bounces and complaints. **Public by design:** Resend sends no
 * Firebase token or App Check, so the Svix signature on the raw body is its only protection. The
 * release runbook's private-services check expects it to show `allUsers`.
 */
export const resendWebhook = onRequest(
  { region: FUNCTIONS_REGION, secrets: [RESEND_WEBHOOK_SECRET], ...HTTP_FUNCTIONS.resendWebhook },
  async (req, res) => {
    const result = await handleResendWebhook(
      {
        method: req.method,
        rawBody: req.rawBody,
        headers: {
          id: req.get('svix-id') ?? null,
          timestamp: req.get('svix-timestamp') ?? null,
          signature: req.get('svix-signature') ?? null,
        },
      },
      { secret: () => RESEND_WEBHOOK_SECRET.value(), clock: systemClock },
    );
    res.status(result.status).type('text/plain').send(result.body);
  },
);
