import { defineSecret } from 'firebase-functions/params';

import { AppError } from '../../core/errors';
import { stripeKeyProblem } from './stripe-version';

/**
 * Stripe's credentials (D-178 §14), in Secret Manager, one per project and bound only to the
 * billing functions. Set them at the CLI prompt, never in chat or a file:
 *   firebase functions:secrets:set STRIPE_SECRET_KEY --project pilotbin-dev
 *   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET --project pilotbin-dev
 */
export const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
export const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');

export { STRIPE_API_VERSION } from './stripe-version';

/**
 * Live keys in production only, test keys everywhere else (D-199; test mode only before it):
 * staging can never charge a real card, and production can never take a test card.
 */
export function validateStripeKey(
  key: string | undefined,
  project: string | undefined = process.env['GCLOUD_PROJECT'] ?? process.env['GCP_PROJECT'],
): string {
  const problem = stripeKeyProblem(project, key);
  if (problem !== null || key === undefined) {
    throw new AppError('INTERNAL', problem ?? 'stripe_key_missing');
  }
  return key;
}

/**
 * The endpoint's signing secret. The first deploy needs the secret to exist before Stripe can give
 * the real one, so a placeholder is set first (runbook): until it's replaced every event is
 * answered 500 and Stripe keeps retrying (3 days live, a few hours in a sandbox).
 */
export function validateWebhookSecret(secret: string | undefined): string | null {
  if (secret === undefined || !/^whsec_[A-Za-z0-9]{20,}$/.test(secret)) return null;
  return secret;
}
