import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { outDirProblems, readSite, siteProblems } from '../../scripts/lib/hosting-build.mjs';
import { readRepoFile } from '../support/emulators';

/**
 * D-141: the web app is a static export served by Firebase Hosting. The deploy never builds, so
 * scripts/check-hosting-build.mjs (the hosting predeploy hook) refuses a build made for another
 * project, an emulator build, or one holding the App Check debug path (D-095).
 */
const PROJECTS = [
  'demo-pilotbin',
  'demo-pilotbin-test',
  'pilotbin-dev',
  'pilotbin-staging',
  'pilotbin-prod',
];
const built = (projectId: string) =>
  `self.__next_f.push(["projectId","${projectId}","authDomain","${projectId}.firebaseapp.com"])`;

describe('the Hosting predeploy check', () => {
  it('passes a build made for the project being deployed to', () => {
    expect(siteProblems(built('pilotbin-staging'), 'pilotbin-staging', PROJECTS)).toEqual([]);
  });

  it('refuses a build made for another cloud project', () => {
    expect(siteProblems(built('pilotbin-staging'), 'pilotbin-prod', PROJECTS)).toEqual([
      'the build has no pilotbin-prod config: it was built for another project',
      'the build mentions "pilotbin-staging", not only pilotbin-prod',
    ]);
  });

  it('refuses an emulator build (the demo project from apps/web/.env.local)', () => {
    expect(siteProblems(built('demo-pilotbin'), 'pilotbin-dev', PROJECTS)).toEqual([
      'the build has no pilotbin-dev config: it was built for another project',
      'the build mentions "demo-pilotbin", not only pilotbin-dev',
    ]);
  });

  it('refuses a demo project as the target', () => {
    expect(siteProblems(built('demo-pilotbin'), 'demo-pilotbin', PROJECTS)).toContain(
      '"demo-pilotbin" is a demo project; it has no Hosting',
    );
  });

  it('refuses the App Check debug path (D-095)', () => {
    const site = `${built('pilotbin-dev')};self.FIREBASE_APPCHECK_DEBUG_TOKEN="x"`;
    expect(siteProblems(site, 'pilotbin-dev', PROJECTS)).toEqual([
      'the build assigns FIREBASE_APPCHECK_DEBUG_TOKEN (D-095)',
    ]);
    const reads = `${built('pilotbin-dev')};if(self.FIREBASE_APPCHECK_DEBUG_TOKEN===true){}`;
    expect(siteProblems(reads, 'pilotbin-dev', PROJECTS)).toEqual([]);
    const guard = `${built('pilotbin-dev')};throw Error("debug token is malformed")`;
    expect(siteProblems(guard, 'pilotbin-dev', PROJECTS)).toEqual([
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

describe('firebase.json hosting', () => {
  const hosting = (JSON.parse(readRepoFile('firebase.json')) as { hosting: Hosting }).hosting;
  const headers = (source: string) =>
    Object.fromEntries(
      (hosting.headers.find((rule) => rule.source === source)?.headers ?? []).map((h) => [
        h.key,
        h.value,
      ]),
    );

  it('serves the static export and runs the check before every deploy', () => {
    expect(hosting.public).toBe('apps/web/out');
    expect(hosting.trailingSlash).toBe(true);
    expect(hosting.predeploy).toEqual(['node "$PROJECT_DIR/scripts/check-hosting-build.mjs"']);
  });

  it('sends the baseline security headers on every response (SECURITY §8)', () => {
    const all = headers('**');
    expect(all['Strict-Transport-Security']).toMatch(/^max-age=\d{8,}/);
    expect(all['X-Content-Type-Options']).toBe('nosniff');
    expect(all['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    // D-094: the photo picker is a file input, so the camera stays off.
    expect(all['Permissions-Policy']).toContain('camera=()');
    expect(all['Content-Security-Policy']).toContain("frame-ancestors 'self'");
  });

  it('pages revalidate; hashed build files are cached for good', () => {
    expect(headers('**')['Cache-Control']).toBe('no-cache');
    expect(headers('/_next/static/**')['Cache-Control']).toContain('immutable');
  });
});

interface Hosting {
  public: string;
  trailingSlash: boolean;
  predeploy: string[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
}
