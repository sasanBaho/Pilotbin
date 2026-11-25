#!/usr/bin/env node
// Builds the marketing site into apps/site/dist (docs/design/marketing-site.md §2).
//
//   node apps/site/scripts/build.mjs                        a local build: the forms go to the
//                                                           emulators (demo-pilotbin); never deployed
//   node apps/site/scripts/build.mjs --emulator <demo-id> --functions-port <port>   (the E2E journey)
//   node apps/site/scripts/build.mjs --project pilotbin-dev | pilotbin-prod
//   node apps/site/scripts/build.mjs --project pilotbin-dev --print-entry [--app <web app ID>]
//
// A cloud build takes its web app from firebase/site-apps.json, looks the API key up from Firebase
// with your own CLI login (never printed) and checks it against the entry's fingerprint, and is
// refused from uncommitted changes under apps/site or firebase/, or from a commit not on
// origin/main, as the app's build is (scripts/build-web.mjs). It does not deploy.
//
// --print-entry builds nothing and needs no commit: it shows Firebase's values for the site's web
// app (the entry's, or --app's for a project with no entry yet) next to the entry's, the API key
// only as its fingerprint, and exits 0 only when every row is the same (RELEASE_RUNBOOK §7.0).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { build } from 'esbuild';

import { parseSdkConfig, sdkConfigProblems } from '../../../scripts/lib/build-web.mjs';
import {
  cloudConfig,
  emulatorConfig,
  entryProblems,
  inlineProblems,
  parsePageSource,
  separatePage,
  siteEntryDraft,
  siteEntryRows,
} from '../../../scripts/lib/site-build.mjs';
import { fillPage } from '../site.config.mjs';

const SITE = new URL('../', import.meta.url).pathname;
const REPO = join(SITE, '../..');
const DIST = join(SITE, 'dist');

function fail(lines) {
  console.error(`site build: ${lines[0]}`);
  for (const line of lines.slice(1)) console.error(`  - ${line}`);
  process.exit(1);
}
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const run = (command, args) => spawnSync(command, args, { cwd: REPO, encoding: 'utf8' });

/** A cloud project ID from --project, refused unless .firebaserc names it. */
function cloudProject(projectId) {
  const projects = Object.values(
    JSON.parse(readFileSync(join(REPO, '.firebaserc'), 'utf8')).projects,
  );
  if (!projects.includes(projectId) || projectId.startsWith('demo-')) {
    fail([`${projectId} is not a cloud project in .firebaserc (use the project ID, not an alias)`]);
  }
  return projectId;
}
const siteEntry = (projectId) =>
  JSON.parse(readFileSync(join(REPO, 'firebase/site-apps.json'), 'utf8'))[projectId];

/** Firebase's own config for a web app (your CLI login; nothing is written or printed). */
function lookUp(projectId, appId) {
  const looked = run('pnpm', [
    'exec',
    'firebase',
    'apps:sdkconfig',
    'WEB',
    appId,
    '--project',
    projectId,
    '--json',
    '--non-interactive',
  ]);
  try {
    return parseSdkConfig(looked.stdout ?? '');
  } catch (error) {
    // stdout holds the key on success only; print the reason, never the output.
    return fail([`could not look up ${projectId}'s site web config`, String(error.message)]);
  }
}

function printEntry(projectId) {
  const entry = siteEntry(projectId);
  const appId = option('--app') ?? entry?.appId;
  if (appId === undefined || appId.startsWith('-')) {
    fail([
      `${projectId} has no entry in firebase/site-apps.json: give the site's web app ID with --app`,
    ]);
  }
  const sdkConfig = lookUp(projectId, appId);
  const rows = siteEntryRows(projectId, sdkConfig, entry);
  console.log(`site build: ${projectId}'s site web app, Firebase | firebase/site-apps.json`);
  for (const row of rows) {
    console.log(
      `  ${row.same ? 'same     ' : 'DIFFERENT'}  ${row.name}: ${row.firebase} | ${row.entry || '(none)'}`,
    );
  }
  if (entry === undefined) {
    console.log('No entry yet. Its public values (appCheckSiteKey is the reCAPTCHA key ID):');
    console.log(JSON.stringify({ [projectId]: siteEntryDraft(sdkConfig) }, null, 2));
  }
  process.exit(rows.every((row) => row.same) ? 0 : 1);
}

function configFor() {
  const projectId = option('--project');
  if (projectId === undefined) {
    return emulatorConfig(
      option('--emulator') ?? 'demo-pilotbin',
      option('--functions-port') ?? 5001,
    );
  }
  cloudProject(projectId);
  const entry = siteEntry(projectId);
  const problems = entryProblems(projectId, entry);
  if (problems.length > 0) fail(['refusing to build:', ...problems]);
  const dirty = run('git', ['status', '--porcelain', '--', 'apps/site', 'firebase']).stdout.trim();
  if (dirty !== '') fail(['refusing to build: uncommitted changes under apps/site or firebase/']);
  if (run('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/main']).status !== 0) {
    fail(['refusing to build: HEAD is not on origin/main (push it first, or git fetch origin)']);
  }
  const sdkConfig = lookUp(projectId, entry.appId);
  const mismatch = sdkConfigProblems(sdkConfig, projectId, entry);
  if (mismatch.length > 0) fail([`Firebase's config does not match the entry:`, ...mismatch]);
  return cloudConfig(projectId, entry, String(sdkConfig.apiKey));
}

if (process.argv.includes('--print-entry')) {
  const projectId = option('--project');
  if (projectId === undefined || projectId.startsWith('-')) {
    fail(['usage: build.mjs --project <project id> --print-entry [--app <web app ID>]']);
  }
  printEntry(cloudProject(projectId));
}

const config = configFor();
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
cpSync(join(SITE, 'public'), DIST, { recursive: true });

const result = await build({
  entryPoints: { site: join(SITE, 'src/main.ts'), style: join(SITE, 'src/site.css') },
  bundle: true,
  format: 'esm',
  splitting: true,
  minify: true,
  target: 'es2022',
  outdir: join(DIST, 'assets'),
  entryNames: '[name]-[hash]',
  chunkNames: 'chunk-[hash]',
  external: ['/fonts/*'],
  define: { __SITE_CONFIG__: JSON.stringify(config) },
  metafile: true,
  logLevel: 'warning',
});
const outputs = Object.entries(result.metafile.outputs);
const named = (entry, ext) =>
  outputs.find(([path, out]) => out.entryPoint?.endsWith(entry) && path.endsWith(ext))?.[0];
const js = named('src/main.ts', '.js');
const css = named('src/site.css', '.css');
if (js === undefined || css === undefined) fail(['esbuild produced no site script or stylesheet']);
const asset = (path) => `/assets/${path.split('/assets/')[1]}`;

let html = fillPage(readFileSync(join(SITE, 'src/index.html'), 'utf8'));
for (const [from, to] of [
  ['/site.css', asset(css)],
  ['/site.js', asset(js)],
]) {
  if (!html.includes(`"${from}"`)) fail([`src/index.html does not reference ${from}`]);
  html = html.replace(`"${from}"`, `"${to}"`);
}
const inline = inlineProblems(html);
if (inline.length > 0) fail(['refusing the page:', ...inline]);
writeFileSync(join(DIST, 'index.html'), html);

// The separate pages (D-207): each its own HTML file, so search engines index it on its own URL.
// /industries/print-shops is written as industries/print-shops.html (Hosting's cleanUrls), and a
// path ending in / as that folder's index.html (/industries/).
const PAGES = join(SITE, 'src/pages');
for (const file of readdirSync(PAGES, { recursive: true }).filter((f) => f.endsWith('.html'))) {
  const page = parsePageSource(fillPage(readFileSync(join(PAGES, file), 'utf8')), file);
  const out = separatePage(html, page);
  const problems = inlineProblems(out);
  if (problems.length > 0) fail([`refusing ${file}:`, ...problems]);
  const target = join(
    DIST,
    page.path.endsWith('/') ? `${page.path.slice(1)}index.html` : `${page.path.slice(1)}.html`,
  );
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, out);
}

const commit = run('git', ['rev-parse', 'HEAD']).stdout.trim();
writeFileSync(
  join(DIST, 'build-info.json'),
  `${JSON.stringify({ mode: config.mode, projectId: config.projectId, commit }, null, 2)}\n`,
);
console.log(
  `site build: apps/site/dist for ${config.projectId} (${config.mode}) at ${commit.slice(0, 12)}`,
);
