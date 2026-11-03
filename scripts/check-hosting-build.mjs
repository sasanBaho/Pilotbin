#!/usr/bin/env node
// Firebase Hosting predeploy check (D-141, D-147): refuses to deploy apps/web/out unless it was
// built for the project being deployed to, with that project's own web app ID, API key and App
// Check site key from firebase/web-apps.json. `firebase deploy` sets GCLOUD_PROJECT for
// predeploy hooks.
//
//   node scripts/check-hosting-build.mjs [--project <id>] [--live <https://origin> [--live-only]]
//
// --live also crawls the site at that origin, checks it the same way, and compares its web config
// with the local build's (docs/RELEASE_RUNBOOK.md): before a deploy, the build must hold the same
// config as the working live site; after it, the live site must hold the build's. --live-only
// checks the live site alone (before a build, and after a rollback). The origin must be the
// target's own site (D-149): https://staging.pilotbin.com for pilotbin-dev, never production's.
//
// The deploy itself never builds: a build picks up whatever NEXT_PUBLIC_* values are around
// (apps/web/.env.local points at the emulators), so the build is a separate, explicit step
// (scripts/build-web.mjs) and this check makes a mismatch fail before anything is uploaded.
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  compareRows,
  configRows,
  crawlSite,
  ignoredSiteKeyLike,
  liveOriginProblems,
  outDirProblems,
  readSite,
  siteProblems,
} from './lib/hosting-build.mjs';

const REPO = new URL('../', import.meta.url).pathname;
const OUT = join(REPO, 'apps/web/out');

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const target = option('--project') ?? process.env['GCLOUD_PROJECT'];
const live = option('--live');
const liveOnly = process.argv.includes('--live-only');
if (!target) {
  console.error('check-hosting-build: no project (GCLOUD_PROJECT unset and no --project)');
  process.exit(1);
}

const projects = Object.values(
  JSON.parse(readFileSync(join(REPO, '.firebaserc'), 'utf8')).projects,
);
const webApps = JSON.parse(readFileSync(join(REPO, 'firebase/web-apps.json'), 'utf8'));
if (liveOnly && live === undefined) {
  console.error('check-hosting-build: --live-only needs --live <https://origin>');
  process.exit(1);
}
if (!liveOnly) checkLocal();
if (live !== undefined) await checkLive(live);

function checkLocal() {
  const problems = outDirProblems(OUT);
  const site = problems.length === 0 ? readSite(OUT) : '';
  if (problems.length === 0) problems.push(...siteProblems(site, target, projects, webApps));

  if (problems.length > 0) {
    console.error(`check-hosting-build: refusing to deploy apps/web/out to ${target}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const own = webApps[target];
  console.log(
    `check-hosting-build: apps/web/out is a build for ${target} at ` +
      `${own.appUrl ?? '(no appUrl)'} (app ${own.appId}, ` +
      `site key ${own.appCheckSiteKey}, API key sha256 ${own.apiKeySha256.slice(0, 12)}…)`,
  );
  const ignored = ignoredSiteKeyLike(site, webApps);
  if (ignored.length > 0) {
    console.log(
      `  ignored ${String(ignored.length)} unknown 6L… string(s), in no project's entry ` +
        `(minified code, not a site key): ${ignored.join(', ')}`,
    );
  }
}

async function checkLive(url) {
  const origin = url.replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+$/.test(origin)) {
    console.error(`check-hosting-build: --live needs an https origin, not "${url}"`);
    process.exit(1);
  }
  const wrongSite = liveOriginProblems(origin, target, webApps);
  if (wrongSite.length > 0) {
    console.error(
      `check-hosting-build: refusing to compare with ${origin}: ${wrongSite.join('; ')}`,
    );
    process.exit(1);
  }
  const fromLive = async (path) => {
    const response = await fetch(`${origin}${path}`, { redirect: 'follow' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${origin}${path}: HTTP ${String(response.status)}`);
    return response.text();
  };
  const fromOut = async (path) => {
    const file = join(OUT, path.endsWith('/') ? `${path}index.html` : path);
    return readFile(file, 'utf8').catch(() => null);
  };
  const liveSite = await crawlSite(fromLive);
  const liveRows = configRows(liveSite, projects, webApps);
  const liveProblems = siteProblems(liveSite, target, projects, webApps);
  if (liveOnly) {
    for (const [name, value] of liveRows) console.log(`  live  ${name}: ${value}`);
    for (const problem of liveProblems) console.error(`  live site: ${problem}`);
    if (liveProblems.length > 0) {
      console.error(`check-hosting-build: ${origin} is NOT a good ${target} build`);
      process.exit(1);
    }
    console.log(`check-hosting-build: ${origin} is a ${target} build`);
    return;
  }
  const rows = compareRows(configRows(await crawlSite(fromOut), projects, webApps), liveRows);
  for (const row of rows) {
    console.log(
      row.same
        ? `  same       ${row.name}: ${row.local}`
        : `  DIFFERENT  ${row.name}: build ${row.local} | live ${row.live}`,
    );
  }
  for (const problem of liveProblems) console.log(`  live site: ${problem}`);
  if (rows.some((row) => !row.same) || liveProblems.length > 0) {
    console.error(`check-hosting-build: apps/web/out does NOT hold the same config as ${origin}`);
    process.exit(1);
  }
  console.log(`check-hosting-build: apps/web/out holds the same config as ${origin}`);
}
