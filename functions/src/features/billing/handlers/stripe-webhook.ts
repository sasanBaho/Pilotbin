import { systemClock } from '@pilotbin/shared';
import { onRequest } from 'firebase-functions/v2/https';

import { HTTP_FUNCTIONS } from '../../../core/http-functions';
import { FUNCTIONS_REGION } from '../../../core/config';
import { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, validateStripeKey } from '../stripe-config';
import { stripeGateway } from '../stripe-gateway';
import { handleStripeWebhook } from '../service/webhook-request';

/**
 * Stripe's webhook endpoint (D-178 §8). **Public by design:** Stripe can send neither a Firebase
 * token nor App Check, so its only protection is the signature, checked on the raw body before
 * anything is read. The release runbook's private-services check expects it to show `allUsers`.
 */
export const stripeWebhook = onRequest(
  {
    region: FUNCTIONS_REGION,
    secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET],
    ...HTTP_FUNCTIONS.stripeWebhook,
  },
  async (req, res) => {
    const result = await handleStripeWebhook(
      {
        method: req.method,
        rawBody: req.rawBody,
        signature: req.get('stripe-signature') ?? null,
      },
      {
        webhookSecret: () => STRIPE_WEBHOOK_SECRET.value(),
        gateway: () => stripeGateway(validateStripeKey(STRIPE_SECRET_KEY.value())),
        clock: systemClock,
      },
    );
    res.status(result.status).type('text/plain').send(result.body);
  },
);
