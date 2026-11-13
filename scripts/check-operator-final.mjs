#!/usr/bin/env node
// Functions predeploy step (D-186): refuses to deploy functions/lib to pilotbin-prod while the
// alert emails' footer would still show the placeholder legal operator name. `firebase deploy`
// sets GCLOUD_PROJECT for predeploy hooks; it runs after the build step.
//
//   node scripts/check-operator-final.mjs [--project <id>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { operatorPlaceholderProblems } from './lib/operator-final.mjs';

const REPO = new URL('../', import.meta.url).pathname;
const at = process.argv.indexOf('--project');
const target = at === -1 ? process.env['GCLOUD_PROJECT'] : process.argv[at + 1];
if (!target) {
  console.error('check-operator-final: no project (GCLOUD_PROJECT unset and no --project)');
  process.exit(1);
}
const bundle = readFileSync(join(REPO, 'functions/lib/index.js'), 'utf8');
const problems = operatorPlaceholderProblems(bundle, target);
if (problems.length > 0) {
  console.error(`check-operator-final: refusing to deploy functions to ${target}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`check-operator-final: functions/lib is fine for ${target}`);
