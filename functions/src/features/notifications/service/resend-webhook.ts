import { randomUUID } from 'node:crypto';

import type { Clock } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';

import { errorFields } from '../../../core/logger';
import { verifySvix, type SvixHeaders } from '../svix';
import { processResendEvent } from './resend-events';

export const MAX_RESEND_WEBHOOK_BYTES = 256 * 1024;

export interface ResendWebhookRequest {
  method: string;
  rawBody: Buffer | undefined;
  headers: SvixHeaders;
}

/**
 * Resend's webhook endpoint (D-180 §10), public by design like stripeWebhook: POST only, at most
 * 256 KB, the Svix signature on the raw body before anything is read. Logs carry the message ID,
 * type and outcome only: never an address. 500 means "try again" (Resend retries).
 */
export async function handleResendWebhook(
  request: ResendWebhookRequest,
  deps: { secret: () => string | undefined; clock: Clock },
): Promise<{ status: 200 | 400 | 405 | 413 | 500; body: string }> {
  const requestId = randomUUID();
  if (request.method !== 'POST') return { status: 405, body: 'method not allowed' };
  if (request.rawBody === undefined || request.rawBody.length > MAX_RESEND_WEBHOOK_BYTES) {
    return { status: 413, body: 'too large' };
  }
  const secret = deps.secret();
  if (secret === undefined || !/^whsec_[A-Za-z0-9+/=]{20,}$/.test(secret)) {
    logger.error('resendWebhook', { requestId, outcome: 'secret_unset' });
    return { status: 500, body: 'not configured' };
  }
  if (!verifySvix(secret, request.headers, request.rawBody, deps.clock.now().getTime())) {
    logger.info('resendWebhook', { requestId, outcome: 'signature_invalid' });
    return { status: 400, body: 'bad signature' };
  }
  let event: unknown;
  try {
    event = JSON.parse(request.rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: 'bad body' };
  }
  const svixId = request.headers.id ?? '';
  try {
    const outcome = await processResendEvent(svixId, event, { clock: deps.clock });
    logger.info('resendWebhook', { requestId, svixId, outcome });
    return { status: 200, body: 'ok' };
  } catch (error) {
    logger.error('resendWebhook', { requestId, svixId, outcome: 'failed', ...errorFields(error) });
    return { status: 500, body: 'try again' };
  }
}
