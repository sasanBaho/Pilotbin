#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';

import { connectAdmin } from './connect';
import { adcEmail } from './identity';
import { runSiteForms } from './site-forms';

/**
 * Entry point of export-site-forms.mjs (bundled to scripts/operator/dist, never deployed):
 * the owner's Application Default Credentials; no key files (marketing-site.md §4).
 */
const code = await runSiteForms(process.argv.slice(2), {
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
