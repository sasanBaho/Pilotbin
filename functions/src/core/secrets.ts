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
