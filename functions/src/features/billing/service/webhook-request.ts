import { randomUUID } from 'node:crypto';

import type { Clock } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';

import { errorFields } from '../../../core/logger';
import type { BillingGateway } from '../stripe-gateway';
import { validateWebhookSecret } from '../stripe-config';
import { processStripeEvent } from './stripe-events';

/** Stripe's events are a few kilobytes; anything near this is not one of them. */
export const MAX_WEBHOOK_BYTES = 1024 * 1024;

export interface WebhookRequest {
  method: string;
  rawBody: Buffer | undefined;
  signature: string | null;
}

export interface WebhookRequestDeps {
  webhookSecret: () => string | undefined;
  gateway: () => BillingGateway;
  clock: Clock;
}

export interface WebhookResponse {
  status: 200 | 400 | 405 | 413 | 500;
  body: string;
}

/**
 * The public endpoint's whole job (D-178 §8): POST only, a small body, the signature checked on
 * the raw bytes (5 minutes' tolerance, the SDK's default) before anything is read, then the event.
 * Logs carry the event's ID, type and outcome only: never the body, a name, an email or an
 * address. 500 means "try again": Stripe retries for 3 days in live mode, a few hours in a sandbox.
 */
export async function handleStripeWebhook(
  request: WebhookRequest,
  deps: WebhookRequestDeps,
): Promise<WebhookResponse> {
  const requestId = randomUUID();
  const log = (outcome: string, fields: Record<string, unknown> = {}) => {
    logger.info('stripeWebhook', { requestId, operation: 'stripeWebhook', outcome, ...fields });
  };
  if (request.method !== 'POST') return { status: 405, body: 'method not allowed' };
  if (request.rawBody === undefined || request.rawBody.length > MAX_WEBHOOK_BYTES) {
    log('body_refused');
    return { status: 413, body: 'too large' };
  }
  const secret = validateWebhookSecret(deps.webhookSecret());
  if (secret === null) {
    logger.error('stripeWebhook', {
      requestId,
      operation: 'stripeWebhook',
      outcome: 'secret_unset',
    });
    return { status: 500, body: 'not configured' };
  }

  let gateway: BillingGateway;
  try {
    gateway = deps.gateway();
  } catch (error) {
    logger.error('stripeWebhook', {
      requestId,
      operation: 'stripeWebhook',
      outcome: 'key_unusable',
      ...errorFields(error),
    });
    return { status: 500, body: 'not configured' };
  }

  let event;
  try {
    if (request.signature === null) throw new Error('no signature');
    event = gateway.verifyEvent(request.rawBody, request.signature, secret);
  } catch {
    log('signature_invalid');
    return { status: 400, body: 'bad signature' };
  }

  try {
    const result = await processStripeEvent(event, { gateway, clock: deps.clock });
    const fields = {
      eventId: event.id,
      eventType: event.type,
      ...(result.companyId === undefined ? {} : { companyId: result.companyId }),
    };
    if (result.alert === undefined) log(result.outcome, fields);
    else {
      // For the operator's log-based alert (runbook): IDs only.
      logger.error('stripeWebhook alert', {
        requestId,
        operation: 'stripeWebhook',
        outcome: result.outcome,
        alert: result.alert,
        ...fields,
      });
    }
    return { status: 200, body: 'ok' };
  } catch (error) {
    logger.error('stripeWebhook', {
      requestId,
      operation: 'stripeWebhook',
      outcome: 'failed',
      eventId: event.id,
      eventType: event.type,
      ...errorFields(error),
    });
    return { status: 500, body: 'try again' };
  }
}
