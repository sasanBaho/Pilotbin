#!/usr/bin/env node
// Writes the Functions emulator's secret values (D-057) to `.secret.local` in each functions
// codebase, which the emulator reads instead of Secret Manager. The values are public test
// values: functions/src/core/secrets.ts refuses them outside the emulator, and `.secret.local`
// is gitignored and never deployed (firebase.json ignores dotfiles).
//
//   node scripts/write-emulator-secrets.mjs
//
// Cloud projects get their real values with `firebase functions:secrets:set` instead.
import { readFileSync, writeFileSync } from 'node:fs';

const REPO = new URL('../', import.meta.url);

/** Must equal EMULATOR_TRIAL_CLAIM_KEY and EMULATOR_SITE_IP_SALT in functions/src/core/secrets.ts (a test checks them). */
const SECRETS = {
  TRIAL_CLAIM_HMAC_KEY: 'emulator-only-trial-claim-key-not-secret-0000000000',
  SITE_IP_SALT: 'emulator-only-site-ip-salt-not-secret-000000000000000',
  // D-178: deliberately not Stripe-shaped, so the emulator can never reach Stripe: billing
  // refuses them (validateStripeKey, validateWebhookSecret) and tests use a fake gateway.
  STRIPE_SECRET_KEY: 'emulator-no-stripe',
  STRIPE_WEBHOOK_SECRET: 'emulator-no-stripe',
  // D-180: Resend placeholders are refused (they don't start `re_` / `whsec_`); the link key is
  // EMULATOR_NOTIFY_LINK_KEY, refused anywhere but the emulator.
  RESEND_API_KEY: 'emulator-no-resend',
  RESEND_WEBHOOK_SECRET: 'emulator-no-resend',
  NOTIFY_LINK_KEY: 'emulator-only-notify-link-key-not-secret-000000000000',
};

const CODEBASES = ['functions', 'tests/probe-functions'];

const body = `${Object.entries(SECRETS)
  .map(([name, value]) => `${name}=${value}`)
  .join('\n')}\n`;

for (const dir of CODEBASES) {
  const file = new URL(`${dir}/.secret.local`, REPO);
  let current = null;
  try {
    current = readFileSync(file, 'utf8');
  } catch {
    // not there yet
  }
  if (current === body) continue;
  writeFileSync(file, body, { mode: 0o600 });
  console.log(`write-emulator-secrets: wrote ${dir}/.secret.local`);
}
