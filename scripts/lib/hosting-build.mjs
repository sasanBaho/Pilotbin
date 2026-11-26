// What scripts/check-hosting-build.mjs checks before a Firebase Hosting deploy (D-141, D-147), as
// pure functions so tests/integration/hosting-build.test.ts can pin them without a build.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Every .js and .html file under `dir`, read and joined: the text a browser could receive. */
export function readSite(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|html)$/.test(entry)) files.push(path);
    }
  };
  walk(dir);
  return files.map((file) => readFileSync(file, 'utf8')).join('\n');
}

/** How firebase/web-apps.json records an API key (D-147): never the key itself. */
export function fingerprint(apiKey) {
  return createHash('sha256').update(apiKey).digest('hex');
}

// A Google API key and a Firebase web app ID, standing alone (quoted, in the bundle).
const API_KEY = /(?<![0-9A-Za-z_-])AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g;
const APP_ID = /(?<![0-9A-Za-z_:-])1:(\d+):web:[0-9a-f]+(?![0-9A-Za-z_-])/g;
// A reCAPTCHA site key's shape. Minified code is full of such runs, so an unknown one is ignored.
const SITE_KEY_LIKE = /6L[0-9A-Za-z_-]{38}/g;

const CONFIG_FIELDS = [
  'authDomain',
  'storageBucket',
  'appEnv',
  'appUrl',
  'supportEmail',
  'measurementId',
];
const unique = (values) => [...new Set(values)].sort();
/** A readPublicEnv value as the bundle holds it (`appUrl:"…"`), each once; empty is none. */
const configValues = (site, field) =>
  unique([...site.matchAll(new RegExp(`\\b${field}:"([^"]*)"`, 'g'))].map((m) => m[1])).filter(
    (value) => value !== '',
  );
const ownerOf = (webApps, field, value) =>
  Object.keys(webApps).find((project) => webApps[project][field] === value);

/**
 * Why a built site must not go to `target`, or [] when it may. `projects` is every project ID in
 * .firebaserc; `webApps` is firebase/web-apps.json. The build must be for the target alone (no
 * demo, emulator or other cloud project: an emulator build from apps/web/.env.local would deploy
 * a site that cannot reach any data), must hold no App Check debug path (D-095), the same checks
 * run-e2e.mjs makes on its builds, and must hold the target's own web app ID, API key and App
 * Check site key and no other project's (D-147), and the entry's auth domain, bucket, appEnv,
 * appUrl and support email (D-149: pilotbin-dev's site is staging, so a staging build differs
 * from a cloud-dev one only there, and from a production one everywhere).
 */
export function siteProblems(site, target, projects, webApps) {
  const problems = [];
  if (target.startsWith('demo-')) problems.push(`"${target}" is a demo project; it has no Hosting`);
  if (!site.includes(target)) {
    problems.push(`the build has no ${target} config: it was built for another project`);
  }
  for (const project of new Set(projects)) {
    if (project !== target && site.includes(project)) {
      problems.push(`the build mentions "${project}", not only ${target}`);
    }
  }
  if (/FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/.test(site)) {
    problems.push('the build assigns FIREBASE_APPCHECK_DEBUG_TOKEN (D-095)');
  }
  if (/only for cloud-dev mode|only allowed for pilotbin-dev|debug token is malformed/.test(site)) {
    problems.push('the build contains the development-only debug-token guard (D-095)');
  }
  if (!target.startsWith('demo-')) problems.push(...webAppProblems(site, target, webApps));
  return problems;
}

/** The D-147 part of siteProblems: the target's web app, API key and site key, and no other. */
function webAppProblems(site, target, webApps) {
  const own = webApps[target];
  if (own === undefined) return [`${target} has no entry in firebase/web-apps.json`];
  const problems = [];

  const appIds = unique([...site.matchAll(APP_ID)].map((match) => match[0]));
  if (!appIds.includes(own.appId))
    problems.push(`the build has no ${target} app ID (${own.appId})`);
  for (const appId of appIds.filter((id) => id !== own.appId)) {
    const number = appId.split(':')[1];
    const owner = ownerOf(webApps, 'appId', appId);
    const named = owner === undefined ? '' : ` (${owner}'s)`;
    problems.push(
      number === own.projectNumber
        ? `the build holds app ID ${appId}${named}, not ${target}'s ${own.appId}`
        : `the build holds app ID ${appId}${named}: project number ${number}, not ${target}'s ${own.projectNumber}`,
    );
  }

  const keys = unique([...site.matchAll(API_KEY)].map((match) => fingerprint(match[0])));
  if (!keys.includes(own.apiKeySha256)) problems.push(`the build has no ${target} API key`);
  for (const key of keys.filter((k) => k !== own.apiKeySha256)) {
    const owner = ownerOf(webApps, 'apiKeySha256', key);
    problems.push(
      owner === undefined
        ? `the build holds an unknown API key (sha256 ${key.slice(0, 12)}…)`
        : `the build holds ${owner}'s API key`,
    );
  }

  if (!site.includes(own.appCheckSiteKey)) {
    problems.push(`the build has no ${target} App Check site key (${own.appCheckSiteKey})`);
  }
  for (const [project, app] of Object.entries(webApps)) {
    if (project !== target && site.includes(app.appCheckSiteKey)) {
      problems.push(`the build holds ${project}'s App Check site key`);
    }
  }

  for (const field of CONFIG_FIELDS) {
    const values = configValues(site, field);
    const expected = own[field];
    if (expected === undefined) {
      if (values.length > 0) {
        problems.push(`the build's ${field} is ${values.join(', ')}; ${target}'s entry has none`);
      }
    } else if (values.length === 0) {
      problems.push(`the build has no ${field}; ${target}'s is ${expected}`);
    } else if (values.length > 1 || values[0] !== expected) {
      problems.push(`the build's ${field} is ${values.join(', ')}, not ${target}'s ${expected}`);
    }
  }
  return problems;
}

/**
 * Why `origin` is not `target`'s Hosting site, or [] when it is: its entry's appUrl or Firebase's
 * own addresses for it (D-149). `--live` must never compare a staging build with production's
 * site, or the reverse.
 */
export function liveOriginProblems(origin, target, webApps) {
  const own = webApps[target];
  if (own === undefined) return [`${target} has no entry in firebase/web-apps.json`];
  const sitesOf = (project, app) => [
    ...(app.appUrl === undefined ? [] : [app.appUrl]),
    `https://${project}.web.app`,
    `https://${project}.firebaseapp.com`,
  ];
  const allowed = sitesOf(target, own);
  if (allowed.includes(origin)) return [];
  const owner = Object.entries(webApps).find(([project, app]) =>
    sitesOf(project, app).includes(origin),
  )?.[0];
  return [
    owner === undefined
      ? `${origin} is not ${target}'s site (${allowed.join(', ')})`
      : `${origin} is ${owner}'s site, not ${target}'s (${allowed.join(', ')})`,
  ];
}

/** The site-key-shaped strings siteProblems ignored: in no entry of firebase/web-apps.json. */
export function ignoredSiteKeyLike(site, webApps) {
  const known = new Set(Object.values(webApps).map((app) => app.appCheckSiteKey));
  return unique([...site.matchAll(SITE_KEY_LIKE)].map((m) => m[0]).filter((k) => !known.has(k)));
}

const FIELDS = [
  'projectNumber',
  'appId',
  'apiKeySha256',
  'appCheckSiteKey',
  'authDomain',
  'storageBucket',
  'appEnv',
];
const OPTIONAL = ['appUrl', 'supportEmail', 'measurementId'];
const UNIQUE = ['projectNumber', 'appId', 'apiKeySha256', 'appCheckSiteKey'];

/** What is wrong with firebase/web-apps.json, or []. `projects` is every ID in .firebaserc. */
export function webAppsProblems(webApps, projects) {
  const problems = [];
  const seen = [];
  for (const [project, app] of Object.entries(webApps)) {
    const say = (problem) => problems.push(`${project}: ${problem}`);
    if (project.startsWith('demo-')) {
      say('a demo project has no web app entry');
      continue;
    }
    if (!projects.includes(project)) say('not a project in .firebaserc');
    for (const field of Object.keys(app)) {
      if (!FIELDS.includes(field) && !OPTIONAL.includes(field)) say(`unknown field ${field}`);
    }
    for (const field of FIELDS) {
      if (typeof app[field] !== 'string' || app[field] === '') say(`${field} is missing`);
    }
    for (const field of OPTIONAL) {
      if (field in app && (typeof app[field] !== 'string' || app[field] === '')) {
        say(`${field} is empty (leave it out instead)`);
      }
    }
    if (!/^\d+$/.test(String(app.projectNumber))) say('projectNumber is not a number');
    if (!new RegExp(`^1:${String(app.projectNumber)}:web:[0-9a-f]+$`).test(String(app.appId))) {
      say(`appId ${String(app.appId)} does not carry project number ${String(app.projectNumber)}`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(app.apiKeySha256))) {
      say('apiKeySha256 is not 64 hex characters');
    }
    if (!/^6L[0-9A-Za-z_-]{38}$/.test(String(app.appCheckSiteKey))) {
      say('appCheckSiteKey is not a site key (6L and 38 more characters)');
    }
    if (!['dev', 'staging', 'prod'].includes(String(app.appEnv))) {
      say('appEnv is not dev, staging or prod');
    }
    if ('appUrl' in app && !/^https:\/\/[^/]+$/.test(String(app.appUrl))) {
      say('appUrl is not an https origin');
    }
    if ('measurementId' in app && !/^G-[A-Z0-9]{4,20}$/.test(String(app.measurementId))) {
      say('measurementId is not a GA4 measurement ID (G-…)');
    }
    for (const field of UNIQUE) {
      const other = seen.find((entry) => entry.app[field] === app[field]);
      if (other !== undefined) say(`${field} is also ${other.project}'s`);
    }
    seen.push({ project, app });
  }
  return problems;
}

/** The web config a site holds, as [name, value] rows, to compare two sites (`--live`). */
export function configRows(site, projects, webApps) {
  const list = (values) => (values.length === 0 ? '(none)' : values.join(', '));
  const named = (field, value) => {
    const owner = ownerOf(webApps, field, value);
    return owner === undefined ? 'unknown' : owner;
  };
  const keys = unique([...site.matchAll(API_KEY)].map((match) => fingerprint(match[0])));
  const siteKeys = Object.entries(webApps)
    .filter(([, app]) => site.includes(app.appCheckSiteKey))
    .map(([project, app]) => `${app.appCheckSiteKey} (${project})`);
  return [
    ['project IDs', list(unique(projects.filter((project) => site.includes(project))))],
    [
      'app IDs',
      list(
        unique([...site.matchAll(APP_ID)].map((m) => m[0])).map(
          (id) => `${id} (${named('appId', id)})`,
        ),
      ),
    ],
    [
      'API keys',
      list(keys.map((key) => `${named('apiKeySha256', key)} (sha256 ${key.slice(0, 12)}…)`)),
    ],
    ['App Check site keys', list(siteKeys.sort())],
    ...CONFIG_FIELDS.map((field) => [field, list(configValues(site, field))]),
  ];
}

/** Two sites' configRows side by side. */
export function compareRows(local, live) {
  const liveValues = new Map(live);
  return local.map(([name, value]) => ({
    name,
    local: value,
    live: liveValues.get(name) ?? '(none)',
    same: value === liveValues.get(name),
  }));
}

const PAGES = ['/', '/login/'];
const CHUNK = /(?:\/_next\/)?static\/chunks\/[0-9A-Za-z._-]+\.js/g;

/**
 * The text of a site's pages and every script chunk they load, followed transitively: what a
 * browser could run there. `read(path)` returns a file's text or null; the same crawl serves the
 * live site (fetch) and a local build (files), so the two compare like with like.
 */
export async function crawlSite(read, limit = 500) {
  const queue = [...PAGES];
  const done = new Set();
  const texts = [];
  while (queue.length > 0) {
    const path = queue.shift();
    if (done.has(path)) continue;
    if (done.size >= limit) throw new Error(`crawl: more than ${String(limit)} files`);
    done.add(path);
    const text = await read(path);
    if (text === null) continue;
    texts.push(text);
    for (const [match] of text.matchAll(CHUNK)) {
      queue.push(match.startsWith('/') ? match : `/_next/${match}`);
    }
  }
  return texts.join('\n');
}

/** Problems with the export directory itself, before its contents are read. */
export function outDirProblems(outDir) {
  return existsSync(join(outDir, 'index.html'))
    ? []
    : [`${outDir}/index.html is missing: build the web app first`];
}
