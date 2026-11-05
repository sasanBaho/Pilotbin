#!/usr/bin/env node
// The marketing site's Hosting predeploy check (docs/design/marketing-site.md §3): refuses to
// deploy apps/site/dist unless it is a cloud build for the project being deployed to, with that
// project's own site app ID and API key (firebase/site-apps.json), no other project's, and no
// inline script or style. `firebase deploy` sets GCLOUD_PROJECT for predeploy hooks.
//
//   node scripts/check-site-build.mjs [--project <id>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { distProblems } from './lib/site-build.mjs';

const REPO = new URL('../', import.meta.url).pathname;
const at = process.argv.indexOf('--project');
const target = at === -1 ? process.env['GCLOUD_PROJECT'] : process.argv[at + 1];
if (!target) {
  console.error('check-site-build: no project (GCLOUD_PROJECT unset and no --project)');
  process.exit(1);
}
const projects = Object.values(
  JSON.parse(readFileSync(join(REPO, '.firebaserc'), 'utf8')).projects,
);
const siteApps = JSON.parse(readFileSync(join(REPO, 'firebase/site-apps.json'), 'utf8'));
const problems = distProblems(join(REPO, 'apps/site/dist'), target, projects, siteApps);
if (problems.length > 0) {
  console.error(`check-site-build: refusing to deploy apps/site/dist to ${target}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`check-site-build: apps/site/dist is ${target}'s build`);
