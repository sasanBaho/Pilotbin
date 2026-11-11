#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

import { connectAdmin } from './connect';
import { runDeleteCompany, type WebApps } from './delete-company';
import { adminDeletionStore } from './deletion-store';
import { adcEmail } from './identity';
import { operatorStripeFor } from './stripe-rest';

/**
 * Entry point of delete-company.mjs (bundled to scripts/operator/dist, never deployed): the
 * owner's Application Default Credentials; no key files (D-177). The bucket comes from
 * firebase/web-apps.json, read from the repo the bundle sits in.
 */
const webApps = JSON.parse(
  readFileSync(new URL('../../../firebase/web-apps.json', import.meta.url), 'utf8'),
) as WebApps;

const code = await runDeleteCompany(process.argv.slice(2), {
  env: process.env,
  isTty: process.stdin.isTTY && process.stdout.isTTY,
  print: (line) => {
    process.stdout.write(`${line}\n`);
  },
  prompt: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(question);
    } finally {
      rl.close();
    }
  },
  connect: connectAdmin,
  identity: () => adcEmail(),
  store: adminDeletionStore,
  // D-178 slice 5: the project's own test key, from Secret Manager with your credentials.
  stripe: operatorStripeFor,
  webApps,
  now: () => Date.now(),
  requestId: () => randomUUID(),
});
process.exitCode = code;
