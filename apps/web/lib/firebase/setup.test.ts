import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { PublicEnv } from '../env';
import {
  devAppCheckDebugToken,
  EMULATOR_PORTS,
  FirebaseSetupError,
  resolveFirebaseSetup,
} from './setup';

const localEnv: PublicEnv = {
  appEnv: 'local',
  firebase: {
    apiKey: 'demo-key',
    authDomain: 'demo-pilotbin.firebaseapp.com',
    projectId: 'demo-pilotbin',
    storageBucket: 'demo-pilotbin.appspot.com',
    appId: 'demo-app',
  },
  useEmulators: true,
  emulatorPorts: {},
};

const cloudEnv: PublicEnv = {
  ...localEnv,
  appEnv: 'dev',
  firebase: { ...localEnv.firebase, projectId: 'pilotbin-dev' },
  useEmulators: false,
  appCheckSiteKey: 'site-key',
};

describe('resolveFirebaseSetup', () => {
  it('emulator mode: connects to the emulators and leaves App Check off', () => {
    const setup = resolveFirebaseSetup(localEnv);
    expect(setup.emulators).toEqual({ host: '127.0.0.1', ports: EMULATOR_PORTS });
    expect(setup.appCheck).toBeNull();
  });

  it('emulator mode: per-port overrides (the test emulators, D-051) replace only what is set', () => {
    const env: PublicEnv = {
      ...localEnv,
      firebase: { ...localEnv.firebase, projectId: 'demo-pilotbin-test' },
      emulatorPorts: { auth: 12345, firestore: 23456 },
    };
    expect(resolveFirebaseSetup(env).emulators?.ports).toEqual({
      auth: 12345,
      firestore: 23456,
      functions: EMULATOR_PORTS.functions,
      storage: EMULATOR_PORTS.storage,
    });
  });

  it('refuses emulator port overrides outside emulator mode', () => {
    expect(() => resolveFirebaseSetup({ ...cloudEnv, emulatorPorts: { auth: 12345 } })).toThrow(
      FirebaseSetupError,
    );
  });

  it('cloud-dev mode (pilotbin-dev): App Check on, no emulators, functions in Toronto', () => {
    const setup = resolveFirebaseSetup(cloudEnv);
    expect(setup).toMatchObject({
      options: { projectId: 'pilotbin-dev' },
      functionsRegion: 'northamerica-northeast2',
      emulators: null,
      appCheck: { siteKey: 'site-key' },
    });
  });

  it('refuses NEXT_PUBLIC_APP_ENV=local without the emulators', () => {
    expect(() => resolveFirebaseSetup({ ...cloudEnv, appEnv: 'local' })).toThrow(
      /local requires the emulators/,
    );
  });

  it('refuses an emulator host in cloud mode', () => {
    expect(() => resolveFirebaseSetup({ ...cloudEnv, emulatorHost: '127.0.0.1' })).toThrow(
      FirebaseSetupError,
    );
  });

  it('cloud mode: no emulators and App Check on', () => {
    const setup = resolveFirebaseSetup(cloudEnv);
    expect(setup.emulators).toBeNull();
    expect(setup.appCheck).toEqual({ siteKey: 'site-key' });
  });

  it('Analytics (D-209): only in cloud mode with a measurement ID, never in the emulator', () => {
    expect(resolveFirebaseSetup(cloudEnv).analytics).toBeNull();
    expect(resolveFirebaseSetup({ ...cloudEnv, measurementId: 'G-ABC123' }).analytics).toEqual({
      measurementId: 'G-ABC123',
    });
    expect(resolveFirebaseSetup({ ...localEnv, measurementId: 'G-ABC123' }).analytics).toBeNull();
  });

  it('refuses the cloud without an App Check site key (fail closed)', () => {
    const withoutKey: PublicEnv = { ...cloudEnv };
    delete withoutKey.appCheckSiteKey;
    expect(() => resolveFirebaseSetup(withoutKey)).toThrow(FirebaseSetupError);
  });

  it('refuses emulators outside the local environment', () => {
    expect(() => resolveFirebaseSetup({ ...localEnv, appEnv: 'prod' })).toThrow(FirebaseSetupError);
  });

  it('refuses emulators pointed at a real project', () => {
    const env = { ...localEnv, firebase: { ...localEnv.firebase, projectId: 'pilotbin-prod' } };
    expect(() => resolveFirebaseSetup(env)).toThrow(FirebaseSetupError);
  });

  it('refuses a demo project outside the emulators', () => {
    const env = { ...cloudEnv, firebase: { ...cloudEnv.firebase, projectId: 'demo-pilotbin' } };
    expect(() => resolveFirebaseSetup(env)).toThrow(FirebaseSetupError);
  });

  it('client emulator ports match firebase.json', () => {
    const firebaseJson = JSON.parse(
      // Tests run from apps/web (pnpm --filter / workspace scripts); jsdom has no file: import.meta.url.
      readFileSync(resolve(process.cwd(), '../../firebase.json'), 'utf8'),
    ) as { emulators: Record<keyof typeof EMULATOR_PORTS, { port: number }> };
    for (const [name, port] of Object.entries(EMULATOR_PORTS)) {
      expect(firebaseJson.emulators[name as keyof typeof EMULATOR_PORTS].port, name).toBe(port);
    }
  });
});

describe('devAppCheckDebugToken (D-095, development only)', () => {
  const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const devSetup = () => resolveFirebaseSetup(cloudEnv);

  it('unset or empty: nothing', () => {
    expect(devAppCheckDebugToken(undefined, devSetup())).toBeUndefined();
    expect(devAppCheckDebugToken('', devSetup())).toBeUndefined();
  });

  it('pilotbin-dev in cloud mode with a debug token: the token', () => {
    expect(devAppCheckDebugToken(TOKEN, devSetup())).toBe(TOKEN);
  });

  it.each(['pilotbin-prod', 'pilotbin-staging', 'pilotbin-dev2', 'other-project'])(
    'refused for %s: only pilotbin-dev',
    (projectId) => {
      const setup = resolveFirebaseSetup({
        ...cloudEnv,
        firebase: { ...cloudEnv.firebase, projectId },
      });
      expect(() => devAppCheckDebugToken(TOKEN, setup)).toThrow(FirebaseSetupError);
    },
  );

  it('refused in emulator mode', () => {
    expect(() => devAppCheckDebugToken(TOKEN, resolveFirebaseSetup(localEnv))).toThrow(
      FirebaseSetupError,
    );
  });

  it.each(['not-a-token', `${TOKEN} `, `${TOKEN}0`, 'debug'])(
    'refused when malformed: %j',
    (value) => {
      expect(() => devAppCheckDebugToken(value, devSetup())).toThrow(FirebaseSetupError);
    },
  );
});
