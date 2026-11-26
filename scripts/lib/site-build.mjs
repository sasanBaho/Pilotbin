// The marketing site's build and predeploy checks (docs/design/marketing-site.md §2, §3), as pure
// functions so tests/integration/site-build.test.ts can pin them without a build or a deploy.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { fingerprint } from './hosting-build.mjs';
import { operatorPlaceholderProblems } from './operator-final.mjs';

/** The Hosting site of each cloud project (firebase.site.json, firebase.site.dev.json). */
export const SITE_IDS = Object.freeze({
  'pilotbin-dev': 'pilotbin-dev-marketing',
  'pilotbin-prod': 'pilotbin-prod-marketing',
});

/** The functions' region (functions/src/core/config.ts). */
export const FUNCTIONS_REGION = 'northamerica-northeast2';

/** What the page needs to reach the forms: public values only (a web config is not secret). */
export function cloudConfig(projectId, entry, apiKey) {
  return {
    mode: 'cloud',
    projectId,
    apiKey,
    appId: entry.appId,
    appCheckSiteKey: entry.appCheckSiteKey,
    region: FUNCTIONS_REGION,
    functionsEmulator: '',
    // Google Analytics (D-209): the entry's, else none. Public, as the page sends it to Google.
    measurementId: entry.measurementId ?? '',
  };
}

/** A local build: the forms go to the Functions emulator, with no App Check. Never deployed. */
export function emulatorConfig(projectId, functionsPort) {
  if (!projectId.startsWith('demo-')) throw new Error(`${projectId} is not a demo- project`);
  return {
    mode: 'emulator',
    projectId,
    apiKey: 'demo-key',
    appId: 'demo-app',
    appCheckSiteKey: '',
    region: FUNCTIONS_REGION,
    functionsEmulator: `127.0.0.1:${String(functionsPort)}`,
    measurementId: '',
  };
}

/** Why an entry of firebase/site-apps.json can't be built from, or []. */
export function entryProblems(projectId, entry) {
  if (entry === undefined) return [`${projectId} has no entry in firebase/site-apps.json`];
  const problems = [];
  for (const field of [
    'projectNumber',
    'appId',
    'apiKeySha256',
    'appCheckSiteKey',
    'storageBucket',
  ]) {
    if (typeof entry[field] !== 'string' || entry[field] === '') {
      problems.push(`the entry has no ${field}`);
    }
  }
  // Optional (D-209): a GA4 measurement ID, or none for no analytics.
  if (entry.measurementId !== undefined && !/^G-[A-Z0-9]{4,20}$/u.test(entry.measurementId)) {
    problems.push("the entry's measurementId is not a GA4 measurement ID (G-…)");
  }
  return problems;
}

/**
 * Firebase's values for the site's web app next to the entry's (`build.mjs --print-entry`); the API
 * key only as its fingerprint. The App Check site key is not in Firebase's web config: its row shows
 * the entry's alone, and is `same` once the entry has one.
 */
export function siteEntryRows(projectId, sdkConfig, entry) {
  const firebase = {
    projectId: sdkConfig.projectId,
    projectNumber: sdkConfig.messagingSenderId,
    appId: sdkConfig.appId,
    apiKeySha256: fingerprint(String(sdkConfig.apiKey)),
    storageBucket: sdkConfig.storageBucket,
  };
  const recorded = { ...entry, projectId: entry === undefined ? undefined : projectId };
  const rows = Object.entries(firebase).map(([name, value]) => ({
    name,
    firebase: String(value ?? ''),
    entry: String(recorded[name] ?? ''),
    same: value !== undefined && value === recorded[name],
  }));
  const siteKey = String(entry?.appCheckSiteKey ?? '');
  rows.push({
    name: 'appCheckSiteKey',
    firebase: '(App Check → Apps)',
    entry: siteKey,
    same: siteKey !== '',
  });
  return rows;
}

/**
 * The entry Firebase's values make, for a project with none yet: public values only, the key as its
 * fingerprint, and the App Check site key left for the owner (the reCAPTCHA key's ID).
 */
export function siteEntryDraft(sdkConfig) {
  return {
    projectNumber: String(sdkConfig.messagingSenderId ?? ''),
    appId: String(sdkConfig.appId ?? ''),
    apiKeySha256: fingerprint(String(sdkConfig.apiKey)),
    appCheckSiteKey: '',
    storageBucket: String(sdkConfig.storageBucket ?? ''),
  };
}

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>/i;
const INLINE_STYLE = /<style\b|\sstyle="/i;
const INLINE_HANDLER = /\son[a-z]+\s*=\s*"/i;

/** Inline script, style or event handler in a page: refused by the CSP, so refused here. */
export function inlineProblems(html) {
  const problems = [];
  if (INLINE_SCRIPT.test(html)) problems.push('the page has an inline script');
  if (INLINE_STYLE.test(html)) problems.push('the page has an inline style');
  if (INLINE_HANDLER.test(html)) problems.push('the page has an inline event handler');
  return problems;
}

/** Every .js and .html file under `dir`, joined: the text a browser could receive. */
function readText(dir) {
  const out = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|html)$/.test(name)) out.push(readFileSync(path, 'utf8'));
    }
  };
  walk(dir);
  return out.join('\n');
}

/**
 * Why `dist` must not be deployed to `target`, or [] when it may (check-site-build.mjs). It must
 * exist, have no inline script or style, be built for the target alone (an emulator build never
 * goes anywhere), and hold the target's own app ID and API key from firebase/site-apps.json.
 */
export function distProblems(dist, target, projects, siteApps) {
  if (!existsSync(join(dist, 'index.html')) || !existsSync(join(dist, 'build-info.json'))) {
    return [`${dist} has no build: run node apps/site/scripts/build.mjs --project ${target}`];
  }
  const problems = [];
  if (target.startsWith('demo-')) problems.push(`"${target}" is a demo project; it has no Hosting`);
  if (!(target in SITE_IDS)) problems.push(`${target} has no marketing site`);
  const info = JSON.parse(readFileSync(join(dist, 'build-info.json'), 'utf8'));
  if (info.mode !== 'cloud') problems.push('the build is an emulator build; it is never deployed');
  if (info.projectId !== target) {
    problems.push(`the build is for ${String(info.projectId)}, not ${target}`);
  }
  problems.push(...inlineProblems(readFileSync(join(dist, 'index.html'), 'utf8')));
  const text = readText(dist);
  for (const project of new Set(projects)) {
    if (project !== target && text.includes(project)) {
      problems.push(`the build mentions "${project}", not only ${target}`);
    }
  }
  const entry = siteApps[target];
  if (entry === undefined) problems.push(`${target} has no entry in firebase/site-apps.json`);
  else {
    if (!text.includes(entry.appId)) problems.push(`the build lacks ${target}'s site app ID`);
    const keys = [...new Set(text.match(/AIza[0-9A-Za-z_-]{35}/g) ?? [])];
    if (keys.length !== 1 || fingerprint(keys[0]) !== entry.apiKeySha256) {
      problems.push(`the build does not hold exactly ${target}'s API key`);
    }
    if (entry.measurementId !== undefined && !text.includes(entry.measurementId)) {
      problems.push(`the build lacks ${target}'s measurement ID`);
    }
  }
  // Another project's Analytics would count this site's visits there (D-209).
  for (const [project, other] of Object.entries(siteApps)) {
    const id = other?.measurementId;
    if (
      project !== target &&
      id !== undefined &&
      id !== entry?.measurementId &&
      text.includes(id)
    ) {
      problems.push(`the build holds ${project}'s measurement ID`);
    }
  }
  if (/fonts\.(googleapis|gstatic)\.com/.test(text)) {
    problems.push('the build loads Google Fonts (the fonts are self-hosted)');
  }
  problems.push(...operatorPlaceholderProblems(text, target));
  return problems;
}

/** The site's public origin: canonical and sharing URLs of the separate pages. */
const ORIGIN = 'https://www.pilotbin.com';

/**
 * A source page under apps/site/src/pages (D-207): a `<!--page {json}-->` header with its path,
 * title, description and breadcrumb name, then one `<main>`. Throws on a malformed one.
 */
export function parsePageSource(source, file = 'page') {
  const match = /^<!--page\s*(\{[\s\S]*?\})\s*-->\s*(<main\b[\s\S]*<\/main>)\s*$/u.exec(source);
  if (match === null)
    throw new Error(`${file}: expected a <!--page {...}--> header and one <main>`);
  const meta = JSON.parse(match[1]);
  for (const key of ['path', 'title', 'description', 'crumb']) {
    if (typeof meta[key] !== 'string' || meta[key] === '') throw new Error(`${file}: no ${key}`);
  }
  if (!/^\/[a-z0-9/-]+$/u.test(meta.path)) throw new Error(`${file}: bad path ${meta.path}`);
  return { ...meta, main: match[2] };
}

const escapeAttr = (value) =>
  value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');

/**
 * A separate page with its own URL, title and description (D-207): the built home page's head,
 * header and footer around the page's `<main>`, its hash links pointed back at the home page.
 */
export function separatePage(indexHtml, page) {
  const url = `${ORIGIN}${page.path}`;
  const title = escapeAttr(page.title);
  const description = escapeAttr(page.description);
  let html = indexHtml
    .replace(/<title>[\s\S]*?<\/title>/u, `<title>${title}</title>`)
    .replace(
      /(<meta\s+(?:name="description"|property="og:description"|name="twitter:description")\s+content=")[^"]*"/gu,
      `$1${description}"`,
    )
    .replace(
      /(<meta\s+(?:property="og:title"|name="twitter:title")\s+content=")[^"]*"/gu,
      `$1${title}"`,
    )
    .replace(/(<link rel="canonical" href=")[^"]*"/u, `$1${url}"`)
    .replace(/(<meta property="og:url" content=")[^"]*"/u, `$1${url}"`);
  const start = html.indexOf('<div id="main">');
  const end = html.indexOf('<footer class="site-foot">');
  if (start === -1 || end === -1) throw new Error('the home page has no #main or footer');
  const chrome = (part) =>
    part.replace(/href="#home"/gu, 'href="/"').replace(/href="#(?!main")/gu, 'href="/#');
  html = `${chrome(html.slice(0, start))}<div id="main">\n${page.main}\n    </div>\n    ${chrome(html.slice(end))}`;
  // The menu marks the page's section as current, when the menu has it (Industries is in the
  // footer only since 2026-11-25): only inside the header's menu, never the footer's link.
  const section = `/${page.path.split('/')[1] ?? ''}/`;
  return html.replace(/<nav class="nav" id="site-nav"[\s\S]*?<\/nav>/u, (menu) =>
    menu.replace(`<a href="${section}">`, `<a href="${section}" aria-current="page">`),
  );
}
