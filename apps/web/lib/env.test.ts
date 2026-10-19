import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PublicEnvError, readPublicEnv } from './env';

const BASE = {
  NEXT_PUBLIC_APP_ENV: 'local',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'demo-key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'demo-pilotbin.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-pilotbin',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'demo-pilotbin.appspot.com',
  NEXT_PUBLIC_FIREBASE_APP_ID: 'demo-app',
  NEXT_PUBLIC_FUNCTIONS_REGION: 'northamerica-northeast2',
  NEXT_PUBLIC_USE_EMULATORS: 'true',
};

beforeEach(() => {
  for (const [key, value] of Object.entries(BASE)) vi.stubEnv(key, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readPublicEnv: emulator port overrides (D-051)', () => {
  it('leaves every port unset when no override is given (dev defaults apply)', () => {
    expect(readPublicEnv().emulatorPorts).toEqual({
      auth: undefined,
      firestore: undefined,
      functions: undefined,
    });
  });

  it('parses overrides as numbers', () => {
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_AUTH_PORT', '12345');
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT', '23456');
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_FUNCTIONS_PORT', '34567');
    expect(readPublicEnv().emulatorPorts).toEqual({
      auth: 12345,
      firestore: 23456,
      functions: 34567,
    });
  });

  it.each(['80', '70000', 'abc', '23456 ', '', '-1'])('rejects the override %j', (value) => {
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT', value);
    expect(() => readPublicEnv()).toThrow(PublicEnvError);
  });
});
