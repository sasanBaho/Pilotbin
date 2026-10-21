#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';

import { systemClock } from '@pilotbin/shared';

import { runOperator } from './cli';
import { connectAdmin } from './connect';
import { adcEmail } from './identity';

/**
 * Entry point of `pnpm operator …` (bundled to scripts/operator/dist/operator.mjs, never
 * deployed). Owner's Application Default Credentials in the cloud; no key files (D-069).
 */
const code = await runOperator(process.argv.slice(2), {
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
  clock: systemClock,
  connect: connectAdmin,
  identity: () => adcEmail(),
});
process.exitCode = code;
