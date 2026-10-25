import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({ name: 'app' })),
  initializeAppCheck: vi.fn(),
  ReCaptchaEnterpriseProvider: vi.fn(),
  getAuth: vi.fn(() => ({ kind: 'auth' })),
  connectAuthEmulator: vi.fn(),
  getFirestore: vi.fn(() => ({ kind: 'firestore' })),
  connectFirestoreEmulator: vi.fn(),
  getFunctions: vi.fn(() => ({ kind: 'functions' })),
  connectFunctionsEmulator: vi.fn(),
}));

vi.mock('firebase/app', () => ({ getApps: () => [], initializeApp: sdk.initializeApp }));
vi.mock('firebase/app-check', () => ({
  initializeAppCheck: sdk.initializeAppCheck,
  ReCaptchaEnterpriseProvider: sdk.ReCaptchaEnterpriseProvider,
}));
vi.mock('firebase/auth', () => ({
  getAuth: sdk.getAuth,
  connectAuthEmulator: sdk.connectAuthEmulator,
}));
vi.mock('firebase/firestore', () => ({
  getFirestore: sdk.getFirestore,
  connectFirestoreEmulator: sdk.connectFirestoreEmulator,
}));
vi.mock('firebase/functions', () => ({
  getFunctions: sdk.getFunctions,
  connectFunctionsEmulator: sdk.connectFunctionsEmulator,
}));

const BASE_ENV = {
  NEXT_PUBLIC_FIREBASE_API_KEY: 'key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'auth.example',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'bucket',
  NEXT_PUBLIC_FIREBASE_APP_ID: 'app-id',
};

function stubEnv(vars: Record<string, string>) {
  for (const [name, value] of Object.entries({ ...BASE_ENV, ...vars })) vi.stubEnv(name, value);
}

async function loadClient() {
  vi.resetModules();
  return import('./client');
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Firebase client wiring', () => {
  it('emulator mode connects Auth, Firestore, and Functions to the emulators; no App Check', async () => {
    stubEnv({
      NEXT_PUBLIC_APP_ENV: 'local',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-pilotbin',
      NEXT_PUBLIC_USE_EMULATORS: 'true',
    });
    const client = await loadClient();
    client.getFirebaseAuth();
    client.getDb();
    client.getFunctionsClient();
    client.getFirebaseAuth(); // second call must not reconnect

    expect(sdk.connectAuthEmulator).toHaveBeenCalledTimes(1);
    expect(sdk.connectAuthEmulator).toHaveBeenCalledWith(
      expect.anything(),
      'http://127.0.0.1:9099',
      expect.anything(),
    );
    expect(sdk.connectFirestoreEmulator).toHaveBeenCalledWith(expect.anything(), '127.0.0.1', 8080);
    expect(sdk.connectFunctionsEmulator).toHaveBeenCalledWith(expect.anything(), '127.0.0.1', 5001);
    expect(sdk.getFunctions).toHaveBeenCalledWith(expect.anything(), 'northamerica-northeast2');
    expect(sdk.initializeAppCheck).not.toHaveBeenCalled();
  });

  it('cloud mode enables App Check and never connects to emulators', async () => {
    stubEnv({
      NEXT_PUBLIC_APP_ENV: 'dev',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'pilotbin-dev',
      NEXT_PUBLIC_USE_EMULATORS: 'false',
      NEXT_PUBLIC_APP_CHECK_SITE_KEY: 'site-key',
    });
    const client = await loadClient();
    client.getFirebaseAuth();
    client.getDb();
    client.getFunctionsClient();

    expect(sdk.ReCaptchaEnterpriseProvider).toHaveBeenCalledWith('site-key');
    expect(sdk.initializeAppCheck).toHaveBeenCalledTimes(1);
    expect(sdk.connectAuthEmulator).not.toHaveBeenCalled();
    expect(sdk.connectFirestoreEmulator).not.toHaveBeenCalled();
    expect(sdk.connectFunctionsEmulator).not.toHaveBeenCalled();
  });

  describe('the App Check debug token (D-095): only under the dev server, only for pilotbin-dev', () => {
    const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const cloud = (projectId = 'pilotbin-dev') => ({
      NEXT_PUBLIC_APP_ENV: 'dev',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
      NEXT_PUBLIC_USE_EMULATORS: 'false',
      NEXT_PUBLIC_APP_CHECK_SITE_KEY: 'site-key',
      NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN: TOKEN,
    });
    const debugGlobal = () =>
      (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN;
    afterEach(() => {
      delete (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string })
        .FIREBASE_APPCHECK_DEBUG_TOKEN;
    });

    it('under the dev server: set on self before App Check starts', async () => {
      stubEnv(cloud());
      vi.stubEnv('NODE_ENV', 'development');
      let atInit: string | undefined;
      sdk.initializeAppCheck.mockImplementationOnce(() => {
        atInit = debugGlobal();
      });
      const client = await loadClient();
      client.getFirebaseAuth();
      expect(atInit).toBe(TOKEN);
      expect(sdk.initializeAppCheck).toHaveBeenCalledTimes(1);
    });

    it.each(['production', 'test'])(
      'NODE_ENV=%s: never set, even with the variable',
      async (mode) => {
        stubEnv(cloud());
        vi.stubEnv('NODE_ENV', mode);
        const client = await loadClient();
        client.getFirebaseAuth();
        expect(debugGlobal()).toBeUndefined();
        expect(sdk.initializeAppCheck).toHaveBeenCalledTimes(1);
      },
    );

    it('another project: refused under the dev server, before App Check or anything starts', async () => {
      stubEnv(cloud('pilotbin-prod'));
      vi.stubEnv('NODE_ENV', 'development');
      const client = await loadClient();
      expect(() => client.getFirebaseAuth()).toThrow(/only allowed for pilotbin-dev/);
      expect(debugGlobal()).toBeUndefined();
      expect(sdk.initializeAppCheck).not.toHaveBeenCalled();
    });

    it('unset: the dev server runs as before', async () => {
      stubEnv({ ...cloud(), NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN: '' });
      vi.stubEnv('NODE_ENV', 'development');
      const client = await loadClient();
      client.getFirebaseAuth();
      expect(debugGlobal()).toBeUndefined();
      expect(sdk.initializeAppCheck).toHaveBeenCalledTimes(1);
    });
  });

  it('the token is read only in client.ts, inside the development block, and not in lib/env.ts', () => {
    const client = readFileSync(resolve(process.cwd(), 'lib/firebase/client.ts'), 'utf8');
    const env = readFileSync(resolve(process.cwd(), 'lib/env.ts'), 'utf8');
    const reads = client.match(/process\.env\.NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN/g) ?? [];
    expect(reads).toHaveLength(1);
    const block =
      /if \(process\.env\.NODE_ENV === 'development'\) \{[\s\S]*?\n {2}\}/.exec(client)?.[0] ?? '';
    expect(block).toContain('process.env.NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN');
    expect(block).toContain('FIREBASE_APPCHECK_DEBUG_TOKEN');
    expect(env).not.toContain('APP_CHECK_DEBUG_TOKEN');
  });

  it('fails closed when public config is missing', async () => {
    stubEnv({ NEXT_PUBLIC_APP_ENV: 'local' }); // no project ID, no emulator flag
    const client = await loadClient();
    expect(() => client.getFirebaseAuth()).toThrow(/Invalid or missing public config/);
    expect(sdk.initializeApp).not.toHaveBeenCalled();
  });

  it('rejects a non-boolean emulator flag', async () => {
    stubEnv({
      NEXT_PUBLIC_APP_ENV: 'local',
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-pilotbin',
      NEXT_PUBLIC_USE_EMULATORS: 'yes',
    });
    const client = await loadClient();
    expect(() => client.getDb()).toThrow(/useEmulators/);
  });
});
