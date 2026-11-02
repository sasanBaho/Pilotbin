#!/usr/bin/env node
// Firebase Hosting predeploy check (D-141): refuses to deploy apps/web/out unless it was built for
// the project being deployed to. `firebase deploy` sets GCLOUD_PROJECT for predeploy hooks.
//
//   node scripts/check-hosting-build.mjs [--project <id>]
//
// The deploy itself never builds: a build picks up whatever NEXT_PUBLIC_* values are around
// (apps/web/.env.local points at the emulators), so the build is a separate, explicit step
// (ENVIRONMENT_SETUP §6) and this check makes a mismatch fail before anything is uploaded.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { outDirProblems, readSite, siteProblems } from './lib/hosting-build.mjs';

const REPO = new URL('../', import.meta.url).pathname;
const OUT = join(REPO, 'apps/web/out');

const flag = process.argv.indexOf('--project');
const target = flag === -1 ? process.env['GCLOUD_PROJECT'] : process.argv[flag + 1];
if (!target) {
  console.error('check-hosting-build: no project (GCLOUD_PROJECT unset and no --project)');
  process.exit(1);
}

const projects = Object.values(
  JSON.parse(readFileSync(join(REPO, '.firebaserc'), 'utf8')).projects,
);
const problems = outDirProblems(OUT);
if (problems.length === 0) problems.push(...siteProblems(readSite(OUT), target, projects));

if (problems.length > 0) {
  console.error(`check-hosting-build: refusing to deploy apps/web/out to ${target}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`check-hosting-build: apps/web/out is a build for ${target}`);
