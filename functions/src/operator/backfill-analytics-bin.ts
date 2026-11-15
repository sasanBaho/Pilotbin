#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';

import { runBackfillAnalytics } from './backfill-analytics';
import { connectAdmin } from './connect';
import { adcEmail } from './identity';

/**
 * Entry point of backfill-analytics.mjs (bundled to scripts/operator/dist, never deployed): the
 * owner's Application Default Credentials; no key files (D-195).
 */
const code = await runBackfillAnalytics(process.argv.slice(2), {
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
});
process.exitCode = code;
