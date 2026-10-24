import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PublicEnvError, readPublicEnv } from './env';

const BASE = {
  NEXT_PUBLIC_APP_ENV: 'local',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'demo-key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'demo-pilotbin.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-pilotbin',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'demo-pilotbin.appspot.com',
  NEXT_PUBLIC_FIREBASE_APP_ID: 'demo-app',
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
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_STORAGE_PORT', '45678');
    expect(readPublicEnv().emulatorPorts).toEqual({
      auth: 12345,
      firestore: 23456,
      functions: 34567,
      storage: 45678,
    });
  });

  it.each(['80', '70000', 'abc', '23456 ', '-1'])('rejects the override %j', (value) => {
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT', value);
    expect(() => readPublicEnv()).toThrow(PublicEnvError);
  });
});

describe('readPublicEnv: empty values (cloud-dev launcher, D-053)', () => {
  it('treats an empty optional variable as unset', () => {
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_HOST', '');
    vi.stubEnv('NEXT_PUBLIC_EMULATOR_AUTH_PORT', '');
    vi.stubEnv('NEXT_PUBLIC_APP_CHECK_SITE_KEY', '');
    const env = readPublicEnv();
    expect(env.emulatorHost).toBeUndefined();
    expect(env.emulatorPorts.auth).toBeUndefined();
    expect(env.appCheckSiteKey).toBeUndefined();
  });

  it.each([
    'NEXT_PUBLIC_FIREBASE_API_KEY',
    'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
    'NEXT_PUBLIC_USE_EMULATORS',
  ])('still rejects an empty required variable (%s)', (name) => {
    vi.stubEnv(name, '');
    expect(() => readPublicEnv()).toThrow(PublicEnvError);
  });
});

describe('readPublicEnv: invite link origin and support address (D-068)', () => {
  it('are optional', () => {
    const env = readPublicEnv();
    expect(env.appUrl).toBeUndefined();
    expect(env.supportEmail).toBeUndefined();
  });

  it('keeps only the origin of NEXT_PUBLIC_APP_URL', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
    expect(readPublicEnv().appUrl).toBe('https://app.example.com');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com/');
    expect(readPublicEnv().appUrl).toBe('https://app.example.com');
  });

  it.each([
    'app.example.com',
    'javascript:alert(1)',
    'ftp://app.example.com',
    'https://app.example.com/path',
    'https://app.example.com/?next=x',
    'https://app.example.com/#frag',
  ])('rejects NEXT_PUBLIC_APP_URL %j', (value) => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', value);
    expect(() => readPublicEnv()).toThrow(PublicEnvError);
  });

  it('accepts a support email, rejects anything else', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPPORT_EMAIL', 'help@pilotbin.example');
    expect(readPublicEnv().supportEmail).toBe('help@pilotbin.example');
    vi.stubEnv('NEXT_PUBLIC_SUPPORT_EMAIL', 'not an email');
    expect(() => readPublicEnv()).toThrow(PublicEnvError);
  });
});
