import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  compareRows,
  configRows,
  crawlSite,
  fingerprint,
  ignoredSiteKeyLike,
  liveOriginProblems,
  outDirProblems,
  readSite,
  siteProblems,
  webAppsProblems,
  type WebApp,
  type WebApps,
} from '../../scripts/lib/hosting-build.mjs';
import { readRepoFile } from '../support/emulators';

/**
 * D-141: the web app is a static export served by Firebase Hosting. The deploy never builds, so
 * scripts/check-hosting-build.mjs (the hosting predeploy hook) refuses a build made for another
 * project, an emulator build, or one holding the App Check debug path (D-095).
 *
 * D-147: it also refuses a build whose web app ID, API key or App Check site key is not the
 * target's own, from firebase/web-apps.json (a production build once shipped with pilotbin-prod's
 * project ID and pilotbin-dev's other three values).
 *
 * D-149: staging (staging.pilotbin.com) is pilotbin-dev's Hosting site. The build's appEnv,
 * appUrl, support email, auth domain and bucket must be the entry's too, so a staging build never
 * goes to production, a production build never goes to staging, and a cloud-dev build (another
 * appUrl) never goes to staging.
 */
// .firebaserc's projects, plus a made-up third cloud project (pilotbin-staging, D-149: none exists)
// so the checks are exercised with more than two.
const PROJECTS = [
  'demo-pilotbin',
  'demo-pilotbin-test',
  'pilotbin-dev',
  'pilotbin-staging',
  'pilotbin-prod',
];

// Made up, and assembled at run time so no key-shaped literal is committed.
const apiKey = (fill: string) => `AIzaSy${fill.repeat(33)}`;
const siteKey = (fill: string) => `6L${fill.repeat(38)}`;
const DEV_KEY = apiKey('D');
const PROD_KEY = apiKey('P');
const KEYS: Record<string, string> = {
  'pilotbin-dev': DEV_KEY,
  'pilotbin-staging': apiKey('S'),
  'pilotbin-prod': PROD_KEY,
};
const entry = (
  project: string,
  number: string,
  app: string,
  fill: string,
  appUrl?: string,
): WebApp => ({
  projectNumber: number,
  appId: `1:${number}:web:${app}`,
  apiKeySha256: fingerprint(KEYS[project] ?? ''),
  appCheckSiteKey: siteKey(fill),
  authDomain: `${project}.firebaseapp.com`,
  storageBucket: `${project}.firebasestorage.app`,
  appEnv: project.replace('pilotbin-', ''),
  ...(appUrl === undefined ? {} : { appUrl }),
});
// As in the committed file: dev's Hosting site is staging (D-149).
const DEV_URL = 'https://staging.example.com';
const PROD_URL = 'https://app.example.com';
const DEV = entry('pilotbin-dev', '111111111111', 'aaaaaaaaaaaaaaaaaaaaaa', 'd', DEV_URL);
const STAGING = entry('pilotbin-staging', '222222222222', 'bbbbbbbbbbbbbbbbbbbbbb', 's');
const PROD = {
  ...entry('pilotbin-prod', '333333333333', 'cccccccccccccccccccccc', 'p', PROD_URL),
  measurementId: 'G-NGFKG6J8MY',
};
const WEB_APPS: WebApps = {
  'pilotbin-dev': DEV,
  'pilotbin-staging': STAGING,
  'pilotbin-prod': PROD,
};

/** What readPublicEnv's literal NEXT_PUBLIC_* reads look like in the minified bundle. */
function built(
  projectId: string,
  over: {
    apiKey?: string;
    appId?: string;
    siteKey?: string;
    appEnv?: string;
    appUrl?: string;
    supportEmail?: string;
    measurementId?: string;
  } = {},
): string {
  const app = WEB_APPS[projectId];
  const config = [
    `apiKey:"${over.apiKey ?? KEYS[projectId] ?? 'demo-key'}"`,
    `authDomain:"${projectId}.firebaseapp.com"`,
    `projectId:"${projectId}"`,
    `storageBucket:"${projectId}.firebasestorage.app"`,
    `appId:"${over.appId ?? app?.appId ?? 'demo-app'}"`,
  ].join(',');
  const key = over.siteKey ?? app?.appCheckSiteKey ?? '';
  const appUrl = over.appUrl ?? app?.appUrl ?? '';
  const env = `appEnv:"${over.appEnv ?? app?.appEnv ?? 'local'}",appUrl:"${appUrl}",supportEmail:"${over.supportEmail ?? ''}",measurementId:"${over.measurementId ?? app?.measurementId ?? ''}"`;
  return `e.safeParse({${env},firebase:{${config}},appCheckSiteKey:"${key}"})`;
}
const check = (site: string, target: string) => siteProblems(site, target, PROJECTS, WEB_APPS);

/** Seen in a real production bundle: shaped like a site key, but minified data. */
const NOISE = '6LFFBIICFFBqBqBFBBiBFFBIICFFBQQ6BFFBkCkC';

describe('the Hosting predeploy check', () => {
  it('passes a build made for the project being deployed to', () => {
    expect(check(built('pilotbin-staging'), 'pilotbin-staging')).toEqual([]);
    expect(check(built('pilotbin-prod'), 'pilotbin-prod')).toEqual([]);
  });

  it('refuses a build made for another cloud project', () => {
    expect(check(built('pilotbin-staging'), 'pilotbin-prod')).toEqual([
      'the build has no pilotbin-prod config: it was built for another project',
      'the build mentions "pilotbin-staging", not only pilotbin-prod',
      `the build has no pilotbin-prod app ID (${PROD.appId})`,
      `the build holds app ID 1:222222222222:web:bbbbbbbbbbbbbbbbbbbbbb (pilotbin-staging's): project number 222222222222, not pilotbin-prod's 333333333333`,
      'the build has no pilotbin-prod API key',
      "the build holds pilotbin-staging's API key",
      `the build has no pilotbin-prod App Check site key (${PROD.appCheckSiteKey})`,
      "the build holds pilotbin-staging's App Check site key",
      "the build's authDomain is pilotbin-staging.firebaseapp.com, not pilotbin-prod's pilotbin-prod.firebaseapp.com",
      "the build's storageBucket is pilotbin-staging.firebasestorage.app, not pilotbin-prod's pilotbin-prod.firebasestorage.app",
      "the build's appEnv is staging, not pilotbin-prod's prod",
      `the build has no appUrl; pilotbin-prod's is ${PROD_URL}`,
      "the build has no measurementId; pilotbin-prod's is G-NGFKG6J8MY",
    ]);
  });

  it("refuses the incident: prod's project ID with dev's app ID, API key and site key (D-147)", () => {
    const site = built('pilotbin-prod', {
      apiKey: DEV_KEY,
      appId: DEV.appId,
      siteKey: DEV.appCheckSiteKey,
    });
    expect(check(site, 'pilotbin-prod')).toEqual([
      `the build has no pilotbin-prod app ID (${PROD.appId})`,
      `the build holds app ID ${DEV.appId} (pilotbin-dev's): project number 111111111111, not pilotbin-prod's 333333333333`,
      'the build has no pilotbin-prod API key',
      "the build holds pilotbin-dev's API key",
      `the build has no pilotbin-prod App Check site key (${PROD.appCheckSiteKey})`,
      "the build holds pilotbin-dev's App Check site key",
    ]);
  });

  it("refuses each wrong value on its own, even next to the target's", () => {
    const ok = built('pilotbin-prod');
    expect(check(`${ok};x("${DEV.appId}")`, 'pilotbin-prod')).toEqual([
      `the build holds app ID ${DEV.appId} (pilotbin-dev's): project number 111111111111, not pilotbin-prod's 333333333333`,
    ]);
    // The right project number, another web app.
    expect(check(`${ok};x("1:333333333333:web:dddd")`, 'pilotbin-prod')).toEqual([
      `the build holds app ID 1:333333333333:web:dddd, not pilotbin-prod's ${PROD.appId}`,
    ]);
    expect(check(`${ok};x("${DEV.appCheckSiteKey}")`, 'pilotbin-prod')).toEqual([
      "the build holds pilotbin-dev's App Check site key",
    ]);
    expect(check(`${ok};x("${DEV_KEY}")`, 'pilotbin-prod')).toEqual([
      "the build holds pilotbin-dev's API key",
    ]);
  });

  it('refuses an API key or app ID it does not know', () => {
    const ok = built('pilotbin-prod');
    const unknown = apiKey('U');
    expect(check(`${ok};x("${unknown}")`, 'pilotbin-prod')).toEqual([
      `the build holds an unknown API key (sha256 ${fingerprint(unknown).slice(0, 12)}…)`,
    ]);
    // Only a key standing alone counts: the same run inside longer minified text is not one.
    expect(check(`${ok};x("q${unknown}")`, 'pilotbin-prod')).toEqual([]);
    expect(check(`${ok};x("${unknown}q")`, 'pilotbin-prod')).toEqual([]);
    expect(check(`${ok};x("1:444444444444:web:eeee")`, 'pilotbin-prod')).toEqual([
      "the build holds app ID 1:444444444444:web:eeee: project number 444444444444, not pilotbin-prod's 333333333333",
    ]);
  });

  it('ignores unknown 6L… strings: minified code is full of them (D-147)', () => {
    // As it sits in the real bundle: inside a longer run of letters.
    const site = `${built('pilotbin-prod')};var t="lBlBBCBoBlBlBQOOBjBBnGCCBDBCBB${NOISE}BhBhBBBBbFB3CBBHBB+U"`;
    expect(check(site, 'pilotbin-prod')).toEqual([]);
    expect(check(`${built('pilotbin-prod')};x("${NOISE}")`, 'pilotbin-prod')).toEqual([]);
    expect(ignoredSiteKeyLike(site, WEB_APPS)).toEqual([NOISE]);
    expect(ignoredSiteKeyLike(built('pilotbin-prod'), WEB_APPS)).toEqual([]);
  });

  it('refuses a project with no entry in firebase/web-apps.json', () => {
    const rest = { 'pilotbin-dev': DEV, 'pilotbin-prod': PROD };
    expect(siteProblems(built('pilotbin-staging'), 'pilotbin-staging', PROJECTS, rest)).toEqual([
      'pilotbin-staging has no entry in firebase/web-apps.json',
    ]);
  });

  it('refuses an emulator build (the demo project from apps/web/.env.local)', () => {
    expect(check(built('demo-pilotbin'), 'pilotbin-dev')).toEqual([
      'the build has no pilotbin-dev config: it was built for another project',
      'the build mentions "demo-pilotbin", not only pilotbin-dev',
      `the build has no pilotbin-dev app ID (${DEV.appId})`,
      'the build has no pilotbin-dev API key',
      `the build has no pilotbin-dev App Check site key (${DEV.appCheckSiteKey})`,
      "the build's authDomain is demo-pilotbin.firebaseapp.com, not pilotbin-dev's pilotbin-dev.firebaseapp.com",
      "the build's storageBucket is demo-pilotbin.firebasestorage.app, not pilotbin-dev's pilotbin-dev.firebasestorage.app",
      "the build's appEnv is local, not pilotbin-dev's dev",
      `the build has no appUrl; pilotbin-dev's is ${DEV_URL}`,
    ]);
  });

  it('refuses a demo project as the target', () => {
    expect(check(built('demo-pilotbin'), 'demo-pilotbin')).toEqual([
      '"demo-pilotbin" is a demo project; it has no Hosting',
    ]);
  });

  it('refuses the App Check debug path (D-095)', () => {
    const site = `${built('pilotbin-dev')};self.FIREBASE_APPCHECK_DEBUG_TOKEN="x"`;
    expect(check(site, 'pilotbin-dev')).toEqual([
      'the build assigns FIREBASE_APPCHECK_DEBUG_TOKEN (D-095)',
    ]);
    const reads = `${built('pilotbin-dev')};if(self.FIREBASE_APPCHECK_DEBUG_TOKEN===true){}`;
    expect(check(reads, 'pilotbin-dev')).toEqual([]);
    const guard = `${built('pilotbin-dev')};throw Error("debug token is malformed")`;
    expect(check(guard, 'pilotbin-dev')).toEqual([
      'the build contains the development-only debug-token guard (D-095)',
    ]);
  });

  it('reads every .js and .html file of an export, and needs its index.html', () => {
    const out = mkdtempSync(join(tmpdir(), 'hosting-build-'));
    expect(outDirProblems(out)).toEqual([`${out}/index.html is missing: build the web app first`]);
    mkdirSync(join(out, '_next/static/chunks'), { recursive: true });
    writeFileSync(join(out, 'index.html'), '<html>a</html>');
    writeFileSync(join(out, '_next/static/chunks/app.js'), 'b');
    writeFileSync(join(out, 'icon.svg'), 'pilotbin-prod');
    expect(outDirProblems(out)).toEqual([]);
    const site = readSite(out);
    expect(site).toContain('<html>a</html>');
    expect(site).toContain('b');
    expect(site).not.toContain('pilotbin-prod');
  });
});

describe('staging is pilotbin-dev: never deployed to production, or the reverse (D-149)', () => {
  it('passes a staging build for pilotbin-dev, and a production build for pilotbin-prod', () => {
    expect(check(built('pilotbin-dev'), 'pilotbin-dev')).toEqual([]);
    expect(check(built('pilotbin-prod'), 'pilotbin-prod')).toEqual([]);
  });

  it('refuses a staging build deployed to production', () => {
    expect(check(built('pilotbin-dev'), 'pilotbin-prod')).toEqual([
      'the build has no pilotbin-prod config: it was built for another project',
      'the build mentions "pilotbin-dev", not only pilotbin-prod',
      `the build has no pilotbin-prod app ID (${PROD.appId})`,
      `the build holds app ID ${DEV.appId} (pilotbin-dev's): project number 111111111111, not pilotbin-prod's 333333333333`,
      'the build has no pilotbin-prod API key',
      "the build holds pilotbin-dev's API key",
      `the build has no pilotbin-prod App Check site key (${PROD.appCheckSiteKey})`,
      "the build holds pilotbin-dev's App Check site key",
      "the build's authDomain is pilotbin-dev.firebaseapp.com, not pilotbin-prod's pilotbin-prod.firebaseapp.com",
      "the build's storageBucket is pilotbin-dev.firebasestorage.app, not pilotbin-prod's pilotbin-prod.firebasestorage.app",
      "the build's appEnv is dev, not pilotbin-prod's prod",
      `the build's appUrl is ${DEV_URL}, not pilotbin-prod's ${PROD_URL}`,
      "the build has no measurementId; pilotbin-prod's is G-NGFKG6J8MY",
    ]);
  });

  it('refuses a production build deployed to staging', () => {
    expect(check(built('pilotbin-prod'), 'pilotbin-dev')).toEqual([
      'the build has no pilotbin-dev config: it was built for another project',
      'the build mentions "pilotbin-prod", not only pilotbin-dev',
      `the build has no pilotbin-dev app ID (${DEV.appId})`,
      `the build holds app ID ${PROD.appId} (pilotbin-prod's): project number 333333333333, not pilotbin-dev's 111111111111`,
      'the build has no pilotbin-dev API key',
      "the build holds pilotbin-prod's API key",
      `the build has no pilotbin-dev App Check site key (${DEV.appCheckSiteKey})`,
      "the build holds pilotbin-prod's App Check site key",
      "the build's authDomain is pilotbin-prod.firebaseapp.com, not pilotbin-dev's pilotbin-dev.firebaseapp.com",
      "the build's storageBucket is pilotbin-prod.firebasestorage.app, not pilotbin-dev's pilotbin-dev.firebasestorage.app",
      "the build's appEnv is prod, not pilotbin-dev's dev",
      `the build's appUrl is ${PROD_URL}, not pilotbin-dev's ${DEV_URL}`,
      "the build's measurementId is G-NGFKG6J8MY; pilotbin-dev's entry has none",
    ]);
  });

  it("refuses each of the entry's other values on its own: a cloud-dev build is not staging", () => {
    // pnpm dev:web:cloud's values (another appUrl), or none at all: invite links would be wrong.
    expect(
      check(built('pilotbin-dev', { appUrl: 'http://localhost:3000' }), 'pilotbin-dev'),
    ).toEqual([`the build's appUrl is http://localhost:3000, not pilotbin-dev's ${DEV_URL}`]);
    expect(check(built('pilotbin-dev', { appUrl: '' }), 'pilotbin-dev')).toEqual([
      `the build has no appUrl; pilotbin-dev's is ${DEV_URL}`,
    ]);
    expect(check(built('pilotbin-dev', { appUrl: PROD_URL }), 'pilotbin-dev')).toEqual([
      `the build's appUrl is ${PROD_URL}, not pilotbin-dev's ${DEV_URL}`,
    ]);
    expect(check(built('pilotbin-dev', { appEnv: 'staging' }), 'pilotbin-dev')).toEqual([
      "the build's appEnv is staging, not pilotbin-dev's dev",
    ]);
    // An optional value the entry leaves out must be left out of the build too.
    expect(
      check(built('pilotbin-dev', { supportEmail: 'help@example.com' }), 'pilotbin-dev'),
    ).toEqual(["the build's supportEmail is help@example.com; pilotbin-dev's entry has none"]);
    // Analytics (D-209): prod's measurement ID in a dev build counts staging in production.
    expect(check(built('pilotbin-dev', { measurementId: 'G-NGFKG6J8MY' }), 'pilotbin-dev')).toEqual(
      ["the build's measurementId is G-NGFKG6J8MY; pilotbin-dev's entry has none"],
    );
    expect(check(built('pilotbin-prod', { measurementId: '' }), 'pilotbin-prod')).toEqual([
      "the build has no measurementId; pilotbin-prod's is G-NGFKG6J8MY",
    ]);
    expect(check(`${built('pilotbin-dev')};x({appUrl:"${PROD_URL}"})`, 'pilotbin-dev')).toEqual([
      `the build's appUrl is ${PROD_URL}, ${DEV_URL}, not pilotbin-dev's ${DEV_URL}`,
    ]);
    // The target's value first, another after it: still refused.
    expect(
      check(`${built('pilotbin-dev')};x({appUrl:"https://zz.example.com"})`, 'pilotbin-dev'),
    ).toEqual([
      `the build's appUrl is ${DEV_URL}, https://zz.example.com, not pilotbin-dev's ${DEV_URL}`,
    ]);
  });

  it("compares the live site only with the target's own site", () => {
    expect(liveOriginProblems(DEV_URL, 'pilotbin-dev', WEB_APPS)).toEqual([]);
    expect(liveOriginProblems('https://pilotbin-dev.web.app', 'pilotbin-dev', WEB_APPS)).toEqual(
      [],
    );
    expect(
      liveOriginProblems('https://pilotbin-dev.firebaseapp.com', 'pilotbin-dev', WEB_APPS),
    ).toEqual([]);
    expect(liveOriginProblems(PROD_URL, 'pilotbin-dev', WEB_APPS)).toEqual([
      `${PROD_URL} is pilotbin-prod's site, not pilotbin-dev's (${DEV_URL}, https://pilotbin-dev.web.app, https://pilotbin-dev.firebaseapp.com)`,
    ]);
    expect(liveOriginProblems(DEV_URL, 'pilotbin-prod', WEB_APPS)).toEqual([
      `${DEV_URL} is pilotbin-dev's site, not pilotbin-prod's (${PROD_URL}, https://pilotbin-prod.web.app, https://pilotbin-prod.firebaseapp.com)`,
    ]);
    expect(liveOriginProblems('https://pilotbin-dev.web.app', 'pilotbin-prod', WEB_APPS)).toEqual([
      `https://pilotbin-dev.web.app is pilotbin-dev's site, not pilotbin-prod's (${PROD_URL}, https://pilotbin-prod.web.app, https://pilotbin-prod.firebaseapp.com)`,
    ]);
    expect(liveOriginProblems('https://example.org', 'pilotbin-prod', WEB_APPS)).toEqual([
      `https://example.org is not pilotbin-prod's site (${PROD_URL}, https://pilotbin-prod.web.app, https://pilotbin-prod.firebaseapp.com)`,
    ]);
    expect(liveOriginProblems(DEV_URL, 'pilotbin-x', WEB_APPS)).toEqual([
      'pilotbin-x has no entry in firebase/web-apps.json',
    ]);
  });
});

describe('firebase/web-apps.json (D-147)', () => {
  const committed = JSON.parse(readRepoFile('firebase/web-apps.json')) as WebApps;
  const projects = Object.values(
    (JSON.parse(readRepoFile('.firebaserc')) as { projects: Record<string, string> }).projects,
  );

  it('is consistent: each app ID carries its project number, nothing is shared', () => {
    expect(webAppsProblems(committed, projects)).toEqual([]);
  });

  it('holds dev and prod; there is no separate staging project (D-149)', () => {
    expect(Object.keys(committed).sort()).toEqual(['pilotbin-dev', 'pilotbin-prod']);
    // The stale `staging` alias (a pilotbin-staging project that never existed) is gone.
    expect(projects).not.toContain('pilotbin-staging');
    expect(siteProblems('', 'pilotbin-staging', projects, committed)).toContain(
      'pilotbin-staging has no entry in firebase/web-apps.json',
    );
  });

  it('serves staging.pilotbin.com from pilotbin-dev, and app.pilotbin.com from pilotbin-prod (D-149)', () => {
    expect(committed['pilotbin-dev']?.appUrl).toBe('https://staging.pilotbin.com');
    expect(committed['pilotbin-dev']?.appEnv).toBe('dev');
    expect(committed['pilotbin-prod']?.appUrl).toBe('https://app.pilotbin.com');
    expect(liveOriginProblems('https://staging.pilotbin.com', 'pilotbin-dev', committed)).toEqual(
      [],
    );
    expect(liveOriginProblems('https://app.pilotbin.com', 'pilotbin-dev', committed)).toHaveLength(
      1,
    );
    expect(
      liveOriginProblems('https://staging.pilotbin.com', 'pilotbin-prod', committed),
    ).toHaveLength(1);
  });

  it("refuses a prod build holding dev's real app ID and site key", () => {
    const dev = committed['pilotbin-dev'];
    const site = `projectId:"pilotbin-prod",appId:"${dev?.appId ?? ''}",k:"${dev?.appCheckSiteKey ?? ''}"`;
    const problems = siteProblems(site, 'pilotbin-prod', projects, committed);
    expect(problems).toContain("the build holds pilotbin-dev's App Check site key");
    expect(problems.some((p) => p.startsWith(`the build holds app ID ${dev?.appId ?? ''}`))).toBe(
      true,
    );
  });

  it('names what is wrong with a bad file', () => {
    const good = DEV;
    expect(
      webAppsProblems(
        {
          'pilotbin-dev': { ...good, appId: '1:999:web:aa' },
          'pilotbin-prod': { ...good, appId: PROD.appId, projectNumber: PROD.projectNumber },
          'demo-pilotbin': good,
          'pilotbin-other': { ...PROD, apiKeySha256: 'abc', appCheckSiteKey: 'x', extra: 1 },
        },
        PROJECTS,
      ),
    ).toEqual([
      'pilotbin-dev: appId 1:999:web:aa does not carry project number 111111111111',
      "pilotbin-prod: apiKeySha256 is also pilotbin-dev's",
      "pilotbin-prod: appCheckSiteKey is also pilotbin-dev's",
      'demo-pilotbin: a demo project has no web app entry',
      'pilotbin-other: not a project in .firebaserc',
      'pilotbin-other: unknown field extra',
      'pilotbin-other: apiKeySha256 is not 64 hex characters',
      'pilotbin-other: appCheckSiteKey is not a site key (6L and 38 more characters)',
      "pilotbin-other: projectNumber is also pilotbin-prod's",
      "pilotbin-other: appId is also pilotbin-prod's",
    ]);
  });
});

describe('the same config as the live site (D-147)', () => {
  it('lists the config a site holds, naming whose values they are', () => {
    const rows = Object.fromEntries(configRows(built('pilotbin-prod'), PROJECTS, WEB_APPS));
    expect(rows).toEqual({
      'project IDs': 'pilotbin-prod',
      'app IDs': `${PROD.appId} (pilotbin-prod)`,
      'API keys': `pilotbin-prod (sha256 ${PROD.apiKeySha256.slice(0, 12)}…)`,
      'App Check site keys': `${PROD.appCheckSiteKey} (pilotbin-prod)`,
      authDomain: 'pilotbin-prod.firebaseapp.com',
      storageBucket: 'pilotbin-prod.firebasestorage.app',
      appEnv: 'prod',
      appUrl: PROD_URL,
      supportEmail: '(none)',
      measurementId: 'G-NGFKG6J8MY',
    });
  });

  it('compares two sites row by row', () => {
    const local = configRows(built('pilotbin-prod'), PROJECTS, WEB_APPS);
    const live = configRows(
      built('pilotbin-prod', { siteKey: DEV.appCheckSiteKey }),
      PROJECTS,
      WEB_APPS,
    );
    const rows = compareRows(local, live);
    expect(rows.filter((row) => !row.same).map((row) => row.name)).toEqual(['App Check site keys']);
    expect(compareRows(local, local).every((row) => row.same)).toBe(true);
  });

  it('crawls a site from its pages through every chunk they load, and no further', async () => {
    const files: Record<string, string> = {
      '/': '<script src="/_next/static/chunks/a.js"></script>',
      '/login/': '<script src="/_next/static/chunks/a.js"></script><a href="https://x.y/z.js">',
      '/_next/static/chunks/a.js': 'load("static/chunks/b-1_x.js")',
      '/_next/static/chunks/b-1_x.js': 'config;load("/_next/static/chunks/missing.js")',
    };
    const asked: string[] = [];
    const site = await crawlSite((path) => {
      asked.push(path);
      return Promise.resolve(files[path] ?? null);
    });
    expect(site).toContain('config');
    expect(asked).toEqual([
      '/',
      '/login/',
      '/_next/static/chunks/a.js',
      '/_next/static/chunks/b-1_x.js',
      '/_next/static/chunks/missing.js',
    ]);
    await expect(crawlSite(() => Promise.resolve(files['/'] ?? ''), 2)).rejects.toThrow(
      'more than 2 files',
    );
  });
});
