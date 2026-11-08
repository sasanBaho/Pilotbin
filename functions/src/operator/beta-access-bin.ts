#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';

import { runBetaAccess } from './beta-access';
import { connectAdmin } from './connect';
import { adcEmail } from './identity';

/**
 * Entry point of beta-access.mjs (bundled to scripts/operator/dist, never deployed): the owner's
 * Application Default Credentials; no key files (D-169).
 */
const code = await runBetaAccess(process.argv.slice(2), {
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
  now: () => new Date(),
});
process.exitCode = code;
