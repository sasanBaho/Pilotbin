import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fingerprint } from '../../scripts/lib/hosting-build.mjs';
import {
  cloudConfig,
  distProblems,
  emulatorConfig,
  entryProblems,
  inlineProblems,
  SITE_IDS,
  type SiteAppEntry,
  siteEntryDraft,
  siteEntryRows,
} from '../../scripts/lib/site-build.mjs';
import { readRepoFile, REPO_ROOT } from '../support/emulators';

/**
 * The marketing site (docs/design/marketing-site.md §3): scripts/check-site-build.mjs, its own
 * firebase.site.json predeploy hook, refuses an emulator build, a build for another project, one
 * holding another project's name or a key that isn't the target's, and any inline script or style.
 */
const PROJECTS = ['demo-pilotbin', 'demo-pilotbin-test', 'pilotbin-dev', 'pilotbin-prod'];
// Made up, and assembled at run time so no key-shaped literal is committed.
const apiKey = (fill: string) => `AIzaSy${fill.repeat(33)}`;
const entry = (fill: string, number: string): SiteAppEntry => ({
  projectNumber: number,
  appId: `1:${number}:web:${fill.repeat(22)}`,
  apiKeySha256: fingerprint(apiKey(fill)),
  appCheckSiteKey: `6L${fill.repeat(38)}`,
  storageBucket: 'x.firebasestorage.app',
});
const SITE_APPS = { 'pilotbin-dev': entry('d', '111'), 'pilotbin-prod': entry('p', '222') };

function dist(info: object, html: string, js: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'site-dist-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify(info));
  writeFileSync(join(dir, 'index.html'), html);
  writeFileSync(join(dir, 'assets', 'site-AAAA.js'), js);
  return dir;
}
const PAGE =
  '<!doctype html><link rel="stylesheet" href="/assets/style-A.css"><script type="module" src="/assets/site-A.js"></script>';
const bundle = (project: 'pilotbin-dev' | 'pilotbin-prod', key: string) =>
  `const c=${JSON.stringify(cloudConfig(project, SITE_APPS[project], key))};`;

describe('check-site-build', () => {
  it('accepts a cloud build for the target, with its own app and key', () => {
    const dir = dist(
      { mode: 'cloud', projectId: 'pilotbin-prod' },
      PAGE,
      bundle('pilotbin-prod', apiKey('p')),
    );
    expect(distProblems(dir, 'pilotbin-prod', PROJECTS, SITE_APPS)).toEqual([]);
  });

  it("Analytics (D-209): a build holds its own measurement ID, never another project's", () => {
    const apps = {
      'pilotbin-dev': SITE_APPS['pilotbin-dev'],
      'pilotbin-prod': { ...SITE_APPS['pilotbin-prod'], measurementId: 'G-PROD123' },
    };
    const prodBundle = `const c=${JSON.stringify(cloudConfig('pilotbin-prod', apps['pilotbin-prod'], apiKey('p')))};`;
    expect(prodBundle).toContain('G-PROD123');
    const prod = dist({ mode: 'cloud', projectId: 'pilotbin-prod' }, PAGE, prodBundle);
    expect(distProblems(prod, 'pilotbin-prod', PROJECTS, apps)).toEqual([]);
    const without = dist(
      { mode: 'cloud', projectId: 'pilotbin-prod' },
      PAGE,
      bundle('pilotbin-prod', apiKey('p')),
    );
    expect(distProblems(without, 'pilotbin-prod', PROJECTS, apps)).toEqual([
      "the build lacks pilotbin-prod's measurement ID",
    ]);
    const dev = dist(
      { mode: 'cloud', projectId: 'pilotbin-dev' },
      PAGE,
      `${bundle('pilotbin-dev', apiKey('d'))}const g="G-PROD123";`,
    );
    expect(distProblems(dev, 'pilotbin-dev', PROJECTS, apps)).toEqual([
      "the build holds pilotbin-prod's measurement ID",
    ]);
    expect(emulatorConfig('demo-pilotbin', 5001).measurementId).toBe('');
    expect(
      entryProblems('pilotbin-prod', { ...apps['pilotbin-prod'], measurementId: 'UA-1' }),
    ).toEqual(["the entry's measurementId is not a GA4 measurement ID (G-…)"]);
  });

  it('refuses an emulator build, and one for the other project', () => {
    const local = dist(
      { mode: 'emulator', projectId: 'demo-pilotbin' },
      PAGE,
      `const c=${JSON.stringify(emulatorConfig('demo-pilotbin', 5001))};`,
    );
    expect(distProblems(local, 'pilotbin-prod', PROJECTS, SITE_APPS)).toEqual(
      expect.arrayContaining([
        'the build is an emulator build; it is never deployed',
        'the build mentions "demo-pilotbin", not only pilotbin-prod',
      ]),
    );
    const dev = dist(
      { mode: 'cloud', projectId: 'pilotbin-dev' },
      PAGE,
      bundle('pilotbin-dev', apiKey('d')),
    );
    expect(distProblems(dev, 'pilotbin-prod', PROJECTS, SITE_APPS)).toEqual(
      expect.arrayContaining([
        'the build is for pilotbin-dev, not pilotbin-prod',
        "the build lacks pilotbin-prod's site app ID",
        "the build does not hold exactly pilotbin-prod's API key",
      ]),
    );
  });

  it('refuses another key under the right app ID', () => {
    const dir = dist(
      { mode: 'cloud', projectId: 'pilotbin-prod' },
      PAGE,
      bundle('pilotbin-prod', apiKey('x')),
    );
    expect(distProblems(dir, 'pilotbin-prod', PROJECTS, SITE_APPS)).toEqual([
      "the build does not hold exactly pilotbin-prod's API key",
    ]);
  });

  it('refuses no build, a demo target and Google Fonts', () => {
    expect(
      distProblems(mkdtempSync(join(tmpdir(), 'none-')), 'pilotbin-prod', PROJECTS, SITE_APPS)[0],
    ).toMatch(/has no build/);
    const fonts = dist(
      { mode: 'cloud', projectId: 'pilotbin-prod' },
      PAGE,
      `${bundle('pilotbin-prod', apiKey('p'))}"https://fonts.googleapis.com/css2"`,
    );
    expect(distProblems(fonts, 'pilotbin-prod', PROJECTS, SITE_APPS)).toContain(
      'the build loads Google Fonts (the fonts are self-hosted)',
    );
    expect(distProblems(fonts, 'demo-pilotbin', PROJECTS, SITE_APPS)).toContain(
      '"demo-pilotbin" is a demo project; it has no Hosting',
    );
  });

  it.each([
    ['<script>alert(1)</script>', 'the page has an inline script'],
    ['<style>p{}</style>', 'the page has an inline style'],
    ['<p style="color:red">', 'the page has an inline style'],
    ['<button onclick="x()">', 'the page has an inline event handler'],
  ])('refuses %s', (html, problem) => {
    expect(inlineProblems(`${PAGE}${html}`)).toEqual([problem]);
    expect(inlineProblems(PAGE)).toEqual([]);
  });

  it('an entry needs every field before a cloud build', () => {
    expect(entryProblems('pilotbin-prod', undefined)).toEqual([
      'pilotbin-prod has no entry in firebase/site-apps.json',
    ]);
    expect(entryProblems('pilotbin-prod', { appId: '1:2:web:3' })).toEqual([
      'the entry has no projectNumber',
      'the entry has no apiKeySha256',
      'the entry has no appCheckSiteKey',
      'the entry has no storageBucket',
    ]);
    expect(() => emulatorConfig('pilotbin-dev', 5001)).toThrow(/not a demo- project/);
  });
});

describe('build.mjs --print-entry (RELEASE_RUNBOOK §7.0)', () => {
  const KEY = apiKey('d');
  const SDK = {
    projectId: 'pilotbin-dev',
    appId: SITE_APPS['pilotbin-dev'].appId,
    storageBucket: 'x.firebasestorage.app',
    apiKey: KEY,
    authDomain: 'pilotbin-dev.firebaseapp.com',
    messagingSenderId: '111',
  };

  it("lists Firebase's values next to the entry's, the key only as its fingerprint", () => {
    const rows = siteEntryRows('pilotbin-dev', SDK, SITE_APPS['pilotbin-dev']);
    expect(rows.map((row) => row.name)).toEqual([
      'projectId',
      'projectNumber',
      'appId',
      'apiKeySha256',
      'storageBucket',
      'appCheckSiteKey',
    ]);
    expect(rows.every((row) => row.same)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });

  it('marks every difference, and a missing site key', () => {
    const other = apiKey('x');
    const rows = siteEntryRows(
      'pilotbin-dev',
      { ...SDK, apiKey: other, appId: '1:111:web:other' },
      { ...SITE_APPS['pilotbin-dev'], appCheckSiteKey: '' },
    );
    expect(rows.filter((row) => !row.same).map((row) => row.name)).toEqual([
      'appId',
      'apiKeySha256',
      'appCheckSiteKey',
    ]);
    expect(rows.find((row) => row.name === 'apiKeySha256')?.firebase).toBe(fingerprint(other));
  });

  it('with no entry, nothing is the same and the draft holds public values only', () => {
    expect(siteEntryRows('pilotbin-dev', SDK, undefined).some((row) => row.same)).toBe(false);
    const draft = siteEntryDraft(SDK);
    expect(draft).toEqual({
      projectNumber: '111',
      appId: SITE_APPS['pilotbin-dev'].appId,
      apiKeySha256: fingerprint(KEY),
      appCheckSiteKey: '',
      storageBucket: 'x.firebasestorage.app',
    });
    expect(JSON.stringify(draft)).not.toContain(KEY);
    expect(entryProblems('pilotbin-dev', draft)).toEqual(['the entry has no appCheckSiteKey']);
  });

  // Each refusal comes before any lookup, so these never reach Firebase.
  const printEntry = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [`${REPO_ROOT}apps/site/scripts/build.mjs`, '--print-entry', ...args],
      {
        encoding: 'utf8',
      },
    );

  it.each([
    [[], /usage: build\.mjs --project <project id> --print-entry/],
    [['--project', 'dev'], /dev is not a cloud project in \.firebaserc/],
    [['--project', 'demo-pilotbin'], /demo-pilotbin is not a cloud project/],
  ])('refuses %j', (args, message) => {
    const result = printEntry(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
  });

  it('asks for --app for a project with no entry', () => {
    const entries = JSON.parse(readRepoFile('firebase/site-apps.json')) as Record<string, unknown>;
    const missing = ['pilotbin-dev', 'pilotbin-prod'].find((project) => !(project in entries));
    if (missing === undefined) return;
    const result = printEntry('--project', missing);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${missing} has no entry in firebase/site-apps.json: give the site's web app ID with --app`,
    );
  });
});

describe('the site’s own Hosting configs (marketing-site.md §3)', () => {
  const read = (file: string) =>
    JSON.parse(readRepoFile(file)) as {
      hosting: {
        site?: string;
        public: string;
        predeploy: string[];
        rewrites?: Array<{ source: string; destination: string }>;
        headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
      };
    };
  const header = (file: string, key: string) =>
    read(file).hosting.headers[0]?.headers.find((h) => h.key === key)?.value;

  it.each([
    ['firebase.site.json', 'pilotbin-prod'],
    ['firebase.site.dev.json', 'pilotbin-dev'],
  ] as const)('%s deploys apps/site/dist to its own site, checked first', (file, project) => {
    const { hosting } = read(file);
    expect(hosting.site).toBe(SITE_IDS[project]);
    expect(hosting.public).toBe('apps/site/dist');
    expect(hosting.predeploy).toEqual(['node "$PROJECT_DIR/scripts/check-site-build.mjs"']);
    const csp = header(file, 'Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("style-src 'self';");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain(`https://northamerica-northeast2-${project}.cloudfunctions.net`);
    expect(csp).not.toContain(project === 'pilotbin-dev' ? 'pilotbin-prod' : 'pilotbin-dev');
    // Google Analytics, loaded only after the visitor allows it (D-209).
    expect(csp).toMatch(/script-src [^;]*https:\/\/www\.googletagmanager\.com/);
    expect(csp).toMatch(/connect-src [^;]*https:\/\/\*\.google-analytics\.com/);
    expect(csp).toMatch(/img-src [^;]*https:\/\/\*\.google-analytics\.com/);
    expect(header(file, 'Strict-Transport-Security')).toMatch(/max-age=31536000/);
  });

  it.each(['firebase.site.json', 'firebase.site.dev.json'])(
    '%s serves the page at /privacy and /terms, and rewrites nothing else',
    (file) => {
      expect(read(file).hosting.rewrites).toEqual(
        ['/privacy', '/privacy/', '/terms', '/terms/'].map((source) => ({
          source,
          destination: '/index.html',
        })),
      );
    },
  );

  it('only the dev site is noindex; the app’s firebase.json names no site', () => {
    expect(header('firebase.site.dev.json', 'X-Robots-Tag')).toBe('noindex');
    expect(header('firebase.site.json', 'X-Robots-Tag')).toBeUndefined();
    expect(read('firebase.json').hosting.site).toBeUndefined();
    expect(read('firebase.json').hosting.public).toBe('apps/web/out');
  });
});
