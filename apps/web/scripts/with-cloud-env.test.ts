// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildCloudEnv, CloudEnvError, parseEnvFile, publicVarNames } from './with-cloud-env';

const KNOWN = publicVarNames(readFileSync(resolve(process.cwd(), 'env.d.ts'), 'utf8'));

const CLOUD_FILE = `
# cloud-dev
NEXT_PUBLIC_APP_ENV=dev
NEXT_PUBLIC_USE_EMULATORS=false
NEXT_PUBLIC_FIREBASE_PROJECT_ID="pilotbin-dev"
NEXT_PUBLIC_FIREBASE_API_KEY=key
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=pilotbin-dev.firebaseapp.com
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=pilotbin-dev.firebasestorage.app
NEXT_PUBLIC_FIREBASE_APP_ID=app
NEXT_PUBLIC_APP_CHECK_SITE_KEY=site-key
`;

describe('cloud-dev launcher (D-053)', () => {
  it('knows every NEXT_PUBLIC_* variable declared in env.d.ts', () => {
    expect(KNOWN).toContain('NEXT_PUBLIC_EMULATOR_HOST');
    expect(KNOWN).toContain('NEXT_PUBLIC_APP_CHECK_SITE_KEY');
    expect(KNOWN.length).toBeGreaterThanOrEqual(12);
  });

  it('sets every known variable: from the file, or blank so .env.local cannot fill it', () => {
    const env = buildCloudEnv(parseEnvFile(CLOUD_FILE), KNOWN);
    expect(Object.keys(env).sort()).toEqual([...KNOWN].sort());
    expect(env['NEXT_PUBLIC_FIREBASE_PROJECT_ID']).toBe('pilotbin-dev');
    expect(env['NEXT_PUBLIC_EMULATOR_HOST']).toBe('');
    expect(env['NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT']).toBe('');
  });

  it.each([
    ['emulator mode', 'NEXT_PUBLIC_USE_EMULATORS=false', 'NEXT_PUBLIC_USE_EMULATORS=true'],
    ['no App Check site key', 'NEXT_PUBLIC_APP_CHECK_SITE_KEY=site-key', '# none yet'],
    [
      'an empty App Check site key',
      'NEXT_PUBLIC_APP_CHECK_SITE_KEY=site-key',
      'NEXT_PUBLIC_APP_CHECK_SITE_KEY=',
    ],
    [
      'a variable the app does not read',
      '# cloud-dev',
      'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1',
    ],
    ['a server-side variable', '# cloud-dev', 'GOOGLE_APPLICATION_CREDENTIALS=/key.json'],
    ['a malformed line', '# cloud-dev', 'NEXT_PUBLIC_APP_ENV dev'],
    ['a duplicate key', '# cloud-dev', 'NEXT_PUBLIC_APP_ENV=prod'],
  ])('refuses %s', (_label, from, to) => {
    expect(() => buildCloudEnv(parseEnvFile(CLOUD_FILE.replace(from, to)), KNOWN)).toThrow(
      CloudEnvError,
    );
  });
});
