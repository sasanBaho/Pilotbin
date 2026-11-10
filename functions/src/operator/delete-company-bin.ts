#!/usr/bin/env node
import { connectAdmin } from './connect';
import { runDeleteCompany } from './delete-company';
import { adminDeletionReader } from './deletion-reader';
import { adcEmail } from './identity';

/**
 * Entry point of delete-company.mjs (bundled to scripts/operator/dist, never deployed): the
 * owner's Application Default Credentials; no key files (D-177). Read-only until slice 3.
 */
const code = await runDeleteCompany(process.argv.slice(2), {
  env: process.env,
  isTty: process.stdin.isTTY && process.stdout.isTTY,
  print: (line) => {
    process.stdout.write(`${line}\n`);
  },
  connect: connectAdmin,
  identity: () => adcEmail(),
  reader: adminDeletionReader,
});
process.exitCode = code;
