import { describe, expect, it } from 'vitest';

import { publicVarNames as cloudEnvNames } from '../../apps/web/scripts/with-cloud-env';
import {
  buildEnv,
  dirtyProblems,
  entryRows,
  parseSdkConfig,
  publicVarNames,
  sdkConfigProblems,
} from '../../scripts/lib/build-web.mjs';
import { fingerprint, type WebApp, type WebApps } from '../../scripts/lib/hosting-build.mjs';
import { readRepoFile } from '../support/emulators';

/**
 * D-147: scripts/build-web.mjs builds the web app for a cloud project from firebase/web-apps.json
 * alone, with the API key looked up from Firebase (`firebase apps:sdkconfig`) and checked against
 * the recorded fingerprint. Nothing comes from the shell or apps/web/.env*.
 */
const KEY = `AIzaSy${'P'.repeat(33)}`;
const PROD: WebApp = {
  projectNumber: '333333333333',
  appId: '1:333333333333:web:cccc',
  apiKeySha256: fingerprint(KEY),
  appCheckSiteKey: `6L${'p'.repeat(38)}`,
  authDomain: 'pilotbin-prod.firebaseapp.com',
  storageBucket: 'pilotbin-prod.firebasestorage.app',
  appEnv: 'prod',
  appUrl: 'https://app.example.com',
};
const SDK = {
  projectId: 'pilotbin-prod',
  appId: PROD.appId,
  storageBucket: PROD.storageBucket,
  apiKey: KEY,
  authDomain: PROD.authDomain,
  messagingSenderId: PROD.projectNumber,
};
const NAMES = publicVarNames(readRepoFile('apps/web/env.d.ts'));

describe('the build environment', () => {
  it('reads the same names from env.d.ts as cloud-dev mode does', () => {
    expect(NAMES).toEqual(cloudEnvNames(readRepoFile('apps/web/env.d.ts')));
    expect(NAMES).toContain('NEXT_PUBLIC_APP_CHECK_SITE_KEY');
  });

  it('sets every public name, from the entry or empty, so no .env file can fill one', () => {
    const env = buildEnv('pilotbin-prod', PROD, KEY, NAMES);
    expect(Object.keys(env).sort()).toEqual([...NAMES].sort());
    expect(env).toMatchObject({
      NEXT_PUBLIC_APP_ENV: 'prod',
      NEXT_PUBLIC_USE_EMULATORS: 'false',
      NEXT_PUBLIC_FIREBASE_API_KEY: KEY,
      NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: PROD.authDomain,
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'pilotbin-prod',
      NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: PROD.storageBucket,
      NEXT_PUBLIC_FIREBASE_APP_ID: PROD.appId,
      NEXT_PUBLIC_APP_CHECK_SITE_KEY: PROD.appCheckSiteKey,
      NEXT_PUBLIC_APP_URL: 'https://app.example.com',
      NEXT_PUBLIC_SUPPORT_EMAIL: '',
      // D-095: never in a build.
      NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN: '',
      NEXT_PUBLIC_EMULATOR_HOST: '',
    });
  });

  it("builds staging from pilotbin-dev's entry: staging.pilotbin.com, dev's App Check key (D-149)", () => {
    const committed = JSON.parse(readRepoFile('firebase/web-apps.json')) as WebApps;
    const dev = committed['pilotbin-dev'];
    if (dev === undefined) throw new Error('no pilotbin-dev entry');
    expect(buildEnv('pilotbin-dev', dev, `AIzaSy${'D'.repeat(33)}`, NAMES)).toMatchObject({
      NEXT_PUBLIC_APP_ENV: 'dev',
      NEXT_PUBLIC_USE_EMULATORS: 'false',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'pilotbin-dev',
      NEXT_PUBLIC_FIREBASE_APP_ID: dev.appId,
      NEXT_PUBLIC_APP_CHECK_SITE_KEY: dev.appCheckSiteKey,
      NEXT_PUBLIC_APP_URL: 'https://staging.pilotbin.com',
      NEXT_PUBLIC_SUPPORT_EMAIL: '',
      NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN: '',
    });
  });

  it('refuses when env.d.ts no longer declares a name it sets', () => {
    expect(() =>
      buildEnv(
        'pilotbin-prod',
        PROD,
        KEY,
        NAMES.filter((name) => name !== 'NEXT_PUBLIC_FIREBASE_APP_ID'),
      ),
    ).toThrow('apps/web/env.d.ts does not declare NEXT_PUBLIC_FIREBASE_APP_ID');
  });
});

describe('the Firebase config lookup', () => {
  const output = (sdkConfig: unknown) =>
    `✔ Downloading\n${JSON.stringify({ status: 'success', result: { sdkConfig } }, null, 2)}\n`;

  it('reads sdkConfig from `firebase apps:sdkconfig --json`', () => {
    expect(parseSdkConfig(output(SDK))).toEqual(SDK);
    expect(() => parseSdkConfig('{"status":"error","error":"Failed to authenticate"}')).toThrow(
      'Failed to authenticate',
    );
    expect(() => parseSdkConfig('nothing')).toThrow('no JSON');
  });

  it("accepts Firebase's config only when it matches the entry", () => {
    expect(sdkConfigProblems(SDK, 'pilotbin-prod', PROD)).toEqual([]);
    const devKey = `AIzaSy${'D'.repeat(33)}`;
    expect(
      sdkConfigProblems(
        { ...SDK, projectId: 'pilotbin-dev', messagingSenderId: '1', apiKey: devKey },
        'pilotbin-prod',
        PROD,
      ),
    ).toEqual([
      'Firebase says projectId is pilotbin-dev, not pilotbin-prod',
      "Firebase says the project number is 1, not the entry's 333333333333",
      `Firebase's API key has sha256 ${fingerprint(devKey).slice(0, 12)}…, not the entry's ${PROD.apiKeySha256.slice(0, 12)}…`,
    ]);
  });

  it("Analytics (D-209): the entry's measurement ID, only when it is the web app's own", () => {
    expect(buildEnv('pilotbin-prod', PROD, KEY, NAMES)['NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID']).toBe(
      '',
    );
    const withId = { ...PROD, measurementId: 'G-ABC123' };
    expect(
      buildEnv('pilotbin-prod', withId, KEY, NAMES)['NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID'],
    ).toBe('G-ABC123');
    expect(
      sdkConfigProblems({ ...SDK, measurementId: 'G-ABC123' }, 'pilotbin-prod', withId),
    ).toEqual([]);
    expect(sdkConfigProblems(SDK, 'pilotbin-prod', withId)).toEqual([
      "Firebase says measurementId is (none), not the entry's G-ABC123",
    ]);
    expect(
      sdkConfigProblems({ ...SDK, measurementId: 'G-OTHER1' }, 'pilotbin-prod', withId),
    ).toEqual(["Firebase says measurementId is G-OTHER1, not the entry's G-ABC123"]);
  });

  it("lists Firebase's values next to the entry's, with the key only as its fingerprint", () => {
    const rows = entryRows('pilotbin-prod', SDK, PROD);
    expect(rows).toContainEqual({
      name: 'apiKeySha256',
      firebase: PROD.apiKeySha256,
      entry: PROD.apiKeySha256,
      same: true,
    });
    expect(JSON.stringify(rows)).not.toContain(KEY);
    expect(entryRows('pilotbin-prod', SDK, undefined).every((row) => row.entry === '')).toBe(true);
  });
});

describe('what may be built', () => {
  it('refuses uncommitted changes in the folders that make the site', () => {
    expect(dirtyProblems('')).toEqual([]);
    expect(dirtyProblems(' M apps/web/lib/env.ts\n?? firebase/new.json\n')).toEqual([
      'uncommitted changes under apps/web, packages/shared or firebase/: apps/web/lib/env.ts, firebase/new.json',
    ]);
  });
});
