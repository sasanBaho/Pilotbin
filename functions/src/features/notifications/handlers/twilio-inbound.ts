import { systemClock } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';

import { FUNCTIONS_REGION } from '../../../core/config';
import { HTTP_FUNCTIONS } from '../../../core/http-functions';
import { secretManagerReader } from '../../../core/runtime-secrets';
import { TWILIO_AUTH_TOKEN } from '../sms-config';
import { handleTwilioInbound } from '../service/twilio-inbound';

/**
 * Twilio's incoming-message webhook (D-180 §12, slice S3): STOP, START and HELP. **Public by
 * design:** Twilio sends no Firebase token or App Check, so the `X-Twilio-Signature` over the URL
 * set in Twilio (platformConfig.sms.inboundUrl) is its only protection. The auth token is read
 * from Secret Manager at run time, not bound: until texts are set up, it answers 503. The release
 * runbook's private-services check expects it to show `allUsers`.
 */
const secrets = secretManagerReader();

export const twilioInbound = onRequest(
  { region: FUNCTIONS_REGION, ...HTTP_FUNCTIONS.twilioInbound },
  async (req, res) => {
    const result = await handleTwilioInbound(
      {
        method: req.method,
        rawBody: req.rawBody,
        signature: req.get('x-twilio-signature') ?? null,
      },
      { authToken: () => secrets.read(TWILIO_AUTH_TOKEN), clock: systemClock },
    );
    logger.info('twilioInbound', { outcome: result.outcome, status: result.status });
    res.status(result.status).type(result.contentType).send(result.body);
  },
);
