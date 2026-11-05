import { defineSecret } from 'firebase-functions/params';

import { AppError } from './errors';

/**
 * Key for the trial-claim HMAC (D-057). Lives in Secret Manager and is bound only to the
 * functions that record trials (createCompany). Set it once per project before deploying:
 *   firebase functions:secrets:set TRIAL_CLAIM_HMAC_KEY --project <alias>
 */
export const TRIAL_CLAIM_HMAC_KEY = defineSecret('TRIAL_CLAIM_HMAC_KEY');

/**
 * The emulators' value, written to `.secret.local` by scripts/write-emulator-secrets.mjs (a test
 * checks the two match). It is public, so it is refused anywhere but the emulator.
 */
export const EMULATOR_TRIAL_CLAIM_KEY = 'emulator-only-trial-claim-key-not-secret-0000000000';

export const MIN_TRIAL_CLAIM_KEY_LENGTH = 32;

/** The key, validated: long enough, and never the public emulator key outside the emulator. */
export function validateTrialClaimKey(
  key: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (key === undefined || key.length < MIN_TRIAL_CLAIM_KEY_LENGTH) {
    throw new AppError('INTERNAL', 'trial_claim_key_missing');
  }
  if (key === EMULATOR_TRIAL_CLAIM_KEY && env['FUNCTIONS_EMULATOR'] !== 'true') {
    throw new AppError('INTERNAL', 'emulator_trial_key_outside_emulator');
  }
  return key;
}

export function trialClaimKey(): string {
  return validateTrialClaimKey(TRIAL_CLAIM_HMAC_KEY.value());
}

/**
 * Salt for the marketing site's IP hashes (docs/design/marketing-site.md §4): the forms count
 * submissions per HMAC of the caller's address, never the address. Bound only to joinWaitlist and
 * sendContactMessage. Set it once per project before deploying:
 *   firebase functions:secrets:set SITE_IP_SALT --project pilotbin-prod
 */
export const SITE_IP_SALT = defineSecret('SITE_IP_SALT');

/** The emulators' salt (scripts/write-emulator-secrets.mjs); refused anywhere but the emulator. */
export const EMULATOR_SITE_IP_SALT = 'emulator-only-site-ip-salt-not-secret-000000000000000';

export const MIN_SITE_IP_SALT_LENGTH = 32;

/** The salt, validated as the trial key is: long enough, and never the emulator's outside it. */
export function validateSiteIpSalt(
  salt: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (salt === undefined || salt.length < MIN_SITE_IP_SALT_LENGTH) {
    throw new AppError('INTERNAL', 'site_ip_salt_missing');
  }
  if (salt === EMULATOR_SITE_IP_SALT && env['FUNCTIONS_EMULATOR'] !== 'true') {
    throw new AppError('INTERNAL', 'emulator_site_salt_outside_emulator');
  }
  return salt;
}

export function siteIpSalt(): string {
  return validateSiteIpSalt(SITE_IP_SALT.value());
}
