#!/usr/bin/env node
// Builds the web app for a cloud project from one source of truth (D-147): the project's entry in
// firebase/web-apps.json. The API key is the one value not committed (only its fingerprint is):
// it is looked up from Firebase with your own CLI login and must match the fingerprint. Never
// prints the key. Does not deploy; docs/RELEASE_RUNBOOK.md has the whole sequence.
//
//   node scripts/build-web.mjs --project pilotbin-dev     (staging.pilotbin.com, D-149)
//   node scripts/build-web.mjs --project pilotbin-prod    (app.pilotbin.com)
//   node scripts/build-web.mjs --project pilotbin-prod --print-entry
//
// --print-entry builds nothing: it shows Firebase's values for the project's web app next to the
// entry's (to fill in or confirm an entry; the App Check site key is not in Firebase's web config,
// so take it from the console: App Check → Apps).
//
// A build is refused from uncommitted changes under apps/web, packages/shared or firebase/, and
// from a commit not already on origin/main; there is no override.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildEnv,
  dirtyProblems,
  entryRows,
  parseSdkConfig,
  publicVarNames,
  sdkConfigProblems,
} from './lib/build-web.mjs';

const REPO = new URL('../', import.meta.url).pathname;

function fail(lines) {
  console.error(`build-web: ${lines[0]}`);
  for (const line of lines.slice(1)) console.error(`  - ${line}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { cwd: REPO, encoding: 'utf8', ...options });
}

const at = process.argv.indexOf('--project');
const projectId = at === -1 ? undefined : process.argv[at + 1];
const printEntry = process.argv.includes('--print-entry');
if (projectId === undefined || projectId.startsWith('-')) {
  fail(['usage: build-web.mjs --project <project id> [--print-entry]']);
}
const projects = Object.values(
  JSON.parse(readFileSync(join(REPO, '.firebaserc'), 'utf8')).projects,
);
if (!projects.includes(projectId) || projectId.startsWith('demo-')) {
  fail([`${projectId} is not a cloud project in .firebaserc (use the project ID, not an alias)`]);
}
const entry = JSON.parse(readFileSync(join(REPO, 'firebase/web-apps.json'), 'utf8'))[projectId];

/** Firebase's own config for the project's web app (your CLI login; nothing is written). */
function lookUp() {
  const args = ['exec', 'firebase', 'apps:sdkconfig', 'WEB'];
  if (entry !== undefined) args.push(entry.appId);
  const result = run('pnpm', [...args, '--project', projectId, '--json', '--non-interactive']);
  try {
    return parseSdkConfig(result.stdout ?? '');
  } catch (error) {
    // stdout holds the key on success only; on failure print the reason, never the output.
    return fail([`could not look up ${projectId}'s web config`, String(error.message)]);
  }
}

if (printEntry) {
  const sdkConfig = lookUp();
  const rows = entryRows(projectId, sdkConfig, entry);
  console.log(`build-web: ${projectId}'s web app, Firebase | firebase/web-apps.json`);
  for (const row of rows) {
    console.log(
      `  ${row.same ? 'same     ' : 'DIFFERENT'}  ${row.name}: ${row.firebase} | ${row.entry || '(none)'}`,
    );
  }
  if (entry === undefined) {
    console.log(
      'No entry yet. To add one, use the values above (projectNumber, appId, apiKeySha256, ' +
        'authDomain, storageBucket), appEnv, appUrl, and appCheckSiteKey from App Check → Apps.',
    );
  }
  process.exit(rows.every((row) => row.same) ? 0 : 1);
}

if (entry === undefined) fail([`${projectId} has no entry in firebase/web-apps.json`]);

const dirty = dirtyProblems(
  run('git', ['status', '--porcelain', '--', 'apps/web', 'packages/shared', 'firebase']).stdout,
);
if (dirty.length > 0) fail(['refusing to build:', ...dirty]);
const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
if (run('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main']).status !== 0) {
  fail([
    'refusing to build:',
    `${sha} is not on origin/main (push it first, or \`git fetch origin\` if it is already there)`,
  ]);
}

const sdkConfig = lookUp();
const problems = sdkConfigProblems(sdkConfig, projectId, entry);
if (problems.length > 0)
  fail([`Firebase's config for ${projectId} does not match its entry:`, ...problems]);

const names = publicVarNames(readFileSync(join(REPO, 'apps/web/env.d.ts'), 'utf8'));
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('NEXT_PUBLIC_')),
);
console.log(`build-web: building ${sha} for ${projectId}`);
const build = run('pnpm', ['--filter', '@pilotbin/web', 'build'], {
  env: { ...inherited, ...buildEnv(projectId, entry, String(sdkConfig.apiKey), names) },
  stdio: 'inherit',
});
if (build.status !== 0) fail([`the web build failed (exit ${String(build.status)})`]);

const check = run('node', ['scripts/check-hosting-build.mjs', '--project', projectId], {
  stdio: 'inherit',
});
if (check.status !== 0) fail(['the build did not pass the predeploy check']);
console.log(
  `build-web: apps/web/out is ${projectId}'s build of ${sha} for ${entry.appUrl ?? '(no appUrl)'} ` +
    `(app ${entry.appId}, site key ${entry.appCheckSiteKey}, ` +
    `API key sha256 ${entry.apiKeySha256.slice(0, 12)}…)`,
);
console.log(
  `Next (docs/RELEASE_RUNBOOK.md): compare with the live site, then deploy with --project ${projectId}.`,
);
