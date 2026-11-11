import { defineSecret } from 'firebase-functions/params';

import { AppError } from '../../core/errors';

/**
 * Email alerts' secrets (D-180 §11), in Secret Manager, one per project, bound only to the
 * functions that use them. Set them at the CLI prompt, never in chat or a file:
 *   firebase functions:secrets:set RESEND_API_KEY --project pilotbin-dev
 *   firebase functions:secrets:set NOTIFY_LINK_KEY --project pilotbin-dev   (openssl rand -base64 48)
 */
export const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
export const NOTIFY_LINK_KEY = defineSecret('NOTIFY_LINK_KEY');
export const RESEND_WEBHOOK_SECRET = defineSecret('RESEND_WEBHOOK_SECRET');

/** Who the alerts come from, and where replies go (D-180 §7). */
export const ALERT_FROM = 'Pilotbin <alerts@pilotbin.com>';
export const ALERT_REPLY_TO = 'support@pilotbin.com';

/** Resend's keys start `re_`; the emulators' placeholder doesn't, so they can never send. */
export function validateResendKey(key: string | undefined): string {
  if (key === undefined || !/^re_[A-Za-z0-9_]{10,}$/.test(key)) {
    throw new AppError('INTERNAL', 'resend_key_missing');
  }
  return key;
}

/** The emulators' link key (scripts/write-emulator-secrets.mjs): public, refused anywhere else. */
export const EMULATOR_NOTIFY_LINK_KEY = 'emulator-only-notify-link-key-not-secret-000000000000';
export const MIN_NOTIFY_LINK_KEY_LENGTH = 32;

export function validateLinkKey(
  key: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (key === undefined || key.length < MIN_NOTIFY_LINK_KEY_LENGTH) {
    throw new AppError('INTERNAL', 'notify_link_key_missing');
  }
  if (key === EMULATOR_NOTIFY_LINK_KEY && env['FUNCTIONS_EMULATOR'] !== 'true') {
    throw new AppError('INTERNAL', 'emulator_link_key_outside_emulator');
  }
  return key;
}
