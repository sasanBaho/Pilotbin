import { FUNCTIONS_REGION } from '@pilotbin/shared';

import type { PublicEnv } from '../env';

/**
 * Default emulator ports: the DEV emulators (firebase.json → emulators; a test enforces it), so
 * `pnpm dev:web` with apps/web/.env.local needs no port settings. A build can override them with
 * NEXT_PUBLIC_EMULATOR_*_PORT, which the browser checks do to target the test emulators
 * (firebase.test.json, D-051).
 */
export const EMULATOR_PORTS = {
  auth: 9099,
  firestore: 8080,
  functions: 5001,
  storage: 9199,
} as const;

export type EmulatorPorts = Record<keyof typeof EMULATOR_PORTS, number>;

const DEFAULT_EMULATOR_HOST = '127.0.0.1';

export interface FirebaseSetup {
  options: PublicEnv['firebase'];
  functionsRegion: string;
  emulators: { host: string; ports: EmulatorPorts } | null;
  /** App Check: enforced in cloud, off in the emulator (D-039). */
  appCheck: { siteKey: string } | null;
  /** Google Analytics (D-209): cloud mode with a measurement ID only; never in the emulator. */
  analytics: { measurementId: string } | null;
}

export class FirebaseSetupError extends Error {
  override readonly name = 'FirebaseSetupError';
}

/**
 * Pure decision of how the client connects. Refuses mixed setups so a misconfigured build can
 * neither point emulator mode at a real project nor ship to the cloud without App Check:
 *   emulator mode  ⇔ NEXT_PUBLIC_APP_ENV=local ⇔ a demo- project; no App Check;
 *   cloud mode (dev/staging/prod) ⇒ a real project, App Check site key, no emulator settings.
 * Functions are always called in FUNCTIONS_REGION (D-011, D-053).
 */
export function resolveFirebaseSetup(env: PublicEnv): FirebaseSetup {
  const isDemoProject = env.firebase.projectId.startsWith('demo-');
  const overrides = env.emulatorPorts;
  const hasOverrides = Object.values(overrides).some((port) => port !== undefined);

  if (env.useEmulators) {
    if (env.appEnv !== 'local') {
      throw new FirebaseSetupError('Emulators are only allowed when NEXT_PUBLIC_APP_ENV=local');
    }
    if (!isDemoProject) {
      throw new FirebaseSetupError('Emulator mode requires a demo- project ID');
    }
    return {
      options: env.firebase,
      functionsRegion: FUNCTIONS_REGION,
      emulators: {
        host: env.emulatorHost ?? DEFAULT_EMULATOR_HOST,
        ports: {
          auth: overrides.auth ?? EMULATOR_PORTS.auth,
          firestore: overrides.firestore ?? EMULATOR_PORTS.firestore,
          functions: overrides.functions ?? EMULATOR_PORTS.functions,
          storage: overrides.storage ?? EMULATOR_PORTS.storage,
        },
      },
      appCheck: null,
      analytics: null,
    };
  }

  if (env.appEnv === 'local') {
    throw new FirebaseSetupError('NEXT_PUBLIC_APP_ENV=local requires the emulators');
  }
  if (isDemoProject) {
    throw new FirebaseSetupError('A demo- project ID can only be used with the emulators');
  }
  if (hasOverrides || env.emulatorHost !== undefined) {
    throw new FirebaseSetupError(
      'Emulator host and port settings are only allowed with the emulators',
    );
  }
  if (env.appCheckSiteKey === undefined) {
    throw new FirebaseSetupError('App Check site key is required outside the emulator');
  }
  return {
    options: env.firebase,
    functionsRegion: FUNCTIONS_REGION,
    emulators: null,
    appCheck: { siteKey: env.appCheckSiteKey },
    analytics: env.measurementId === undefined ? null : { measurementId: env.measurementId },
  };
}

/** The only project an App Check debug token may be used with (development, D-095). */
export const DEBUG_TOKEN_PROJECT = 'pilotbin-dev';
const DEBUG_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Development only (D-095): the App Check debug token for the dev server on a phone, which can't
 * pass reCAPTCHA at a LAN address. client.ts calls this only under `next dev`; production builds
 * drop that code and never contain the token. Unset: nothing. Set: allowed only in cloud mode on
 * pilotbin-dev with a debug token's shape; anything else is refused (fail closed), so it can never
 * reach another project or the emulators.
 */
export function devAppCheckDebugToken(
  value: string | undefined,
  setup: FirebaseSetup,
): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (setup.emulators !== null || setup.appCheck === null) {
    throw new FirebaseSetupError('An App Check debug token is only for cloud-dev mode');
  }
  if (setup.options.projectId !== DEBUG_TOKEN_PROJECT) {
    throw new FirebaseSetupError(
      `An App Check debug token is only allowed for ${DEBUG_TOKEN_PROJECT}`,
    );
  }
  if (!DEBUG_TOKEN_PATTERN.test(value)) {
    throw new FirebaseSetupError('The App Check debug token is malformed');
  }
  return value;
}
