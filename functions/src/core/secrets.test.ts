import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { AppError } from './errors';
import {
  EMULATOR_SITE_IP_SALT,
  EMULATOR_TRIAL_CLAIM_KEY,
  validateSiteIpSalt,
  validateTrialClaimKey,
} from './secrets';

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return `${error.code}:${String(error.reason)}`;
    throw error;
  }
  return 'ok';
};

describe('validateTrialClaimKey (D-057)', () => {
  it('refuses a missing or short key (fail closed)', () => {
    expect(reason(() => validateTrialClaimKey(undefined))).toBe('INTERNAL:trial_claim_key_missing');
    expect(reason(() => validateTrialClaimKey('x'.repeat(31)))).toBe(
      'INTERNAL:trial_claim_key_missing',
    );
  });

  it('accepts a long key', () => {
    expect(validateTrialClaimKey('k'.repeat(44), {})).toBe('k'.repeat(44));
  });

  it('refuses the public emulator key outside the emulator', () => {
    expect(reason(() => validateTrialClaimKey(EMULATOR_TRIAL_CLAIM_KEY, {}))).toBe(
      'INTERNAL:emulator_trial_key_outside_emulator',
    );
    expect(validateTrialClaimKey(EMULATOR_TRIAL_CLAIM_KEY, { FUNCTIONS_EMULATOR: 'true' })).toBe(
      EMULATOR_TRIAL_CLAIM_KEY,
    );
  });

  it('matches the value scripts/write-emulator-secrets.mjs writes', () => {
    const script = readFileSync(
      new URL('../../../scripts/write-emulator-secrets.mjs', import.meta.url),
      'utf8',
    );
    expect(script).toContain(`'${EMULATOR_TRIAL_CLAIM_KEY}'`);
  });
});

describe('validateSiteIpSalt (marketing-site.md §4)', () => {
  it('refuses a missing or short salt (fail closed)', () => {
    expect(reason(() => validateSiteIpSalt(undefined))).toBe('INTERNAL:site_ip_salt_missing');
    expect(reason(() => validateSiteIpSalt('x'.repeat(31)))).toBe('INTERNAL:site_ip_salt_missing');
  });

  it('accepts a long salt', () => {
    expect(validateSiteIpSalt('s'.repeat(44), {})).toBe('s'.repeat(44));
  });

  it('refuses the public emulator salt outside the emulator', () => {
    expect(reason(() => validateSiteIpSalt(EMULATOR_SITE_IP_SALT, {}))).toBe(
      'INTERNAL:emulator_site_salt_outside_emulator',
    );
    expect(validateSiteIpSalt(EMULATOR_SITE_IP_SALT, { FUNCTIONS_EMULATOR: 'true' })).toBe(
      EMULATOR_SITE_IP_SALT,
    );
  });

  it('matches the value scripts/write-emulator-secrets.mjs writes', () => {
    const script = readFileSync(
      new URL('../../../scripts/write-emulator-secrets.mjs', import.meta.url),
      'utf8',
    );
    expect(script).toContain(`SITE_IP_SALT: '${EMULATOR_SITE_IP_SALT}'`);
  });
});
