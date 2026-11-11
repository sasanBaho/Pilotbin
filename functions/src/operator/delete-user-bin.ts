#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

import { connectAdmin } from './connect';
import { resolveBucket, type WebApps } from './delete-company';
import { runDeleteUser } from './delete-user';
import { adminDeletionStore, adminUserDeletionStore } from './deletion-store';
import { checkTarget, DELETION_PROJECTS } from './guards';
import { adcEmail } from './identity';
import { operatorStripeFor } from './stripe-rest';

/**
 * Entry point of delete-user.mjs (bundled to scripts/operator/dist, never deployed): the owner's
 * Application Default Credentials; no key files (D-177). The bucket (for --delete-sole-companies)
 * comes from firebase/web-apps.json.
 */
const webApps = JSON.parse(
  readFileSync(new URL('../../../firebase/web-apps.json', import.meta.url), 'utf8'),
) as WebApps;
const argv = process.argv.slice(2);

const code = await runDeleteUser(argv, {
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
  // Built only after the guards passed (runDeleteUser calls it after connect).
  userStore: () => {
    const project = argv[argv.indexOf('--project') + 1];
    return adminUserDeletionStore(
      resolveBucket(checkTarget(project, process.env, DELETION_PROJECTS), undefined, webApps),
    );
  },
  store: adminDeletionStore,
  // D-178 slice 5: a sole company with a Stripe subscription is cancelled first.
  stripe: operatorStripeFor,
  webApps,
  now: () => Date.now(),
  requestId: () => randomUUID(),
});
process.exitCode = code;
