import type { PublicEnv } from '../env';

/** Must match firebase.json → emulators (a test enforces it). */
export const EMULATOR_PORTS = {
  auth: 9099,
  firestore: 8080,
  functions: 5001,
} as const;

const DEFAULT_EMULATOR_HOST = '127.0.0.1';

export interface FirebaseSetup {
  options: PublicEnv['firebase'];
  functionsRegion: string;
  emulators: { host: string; ports: typeof EMULATOR_PORTS } | null;
  /** App Check: enforced in cloud, off in the emulator (D-039). */
  appCheck: { siteKey: string } | null;
}

export class FirebaseSetupError extends Error {
  override readonly name = 'FirebaseSetupError';
}

/**
 * Pure decision of how the client connects. Refuses mixed setups so a misconfigured build can
 * neither point emulator mode at a real project nor ship to the cloud without App Check.
 */
export function resolveFirebaseSetup(env: PublicEnv): FirebaseSetup {
  const isDemoProject = env.firebase.projectId.startsWith('demo-');

  if (env.useEmulators) {
    if (env.appEnv !== 'local') {
      throw new FirebaseSetupError('Emulators are only allowed when NEXT_PUBLIC_APP_ENV=local');
    }
    if (!isDemoProject) {
      throw new FirebaseSetupError('Emulator mode requires a demo- project ID');
    }
    return {
      options: env.firebase,
      functionsRegion: env.functionsRegion,
      emulators: { host: env.emulatorHost ?? DEFAULT_EMULATOR_HOST, ports: EMULATOR_PORTS },
      appCheck: null,
    };
  }

  if (isDemoProject) {
    throw new FirebaseSetupError('A demo- project ID can only be used with the emulators');
  }
  if (env.appCheckSiteKey === undefined) {
    throw new FirebaseSetupError('App Check site key is required outside the emulator');
  }
  return {
    options: env.firebase,
    functionsRegion: env.functionsRegion,
    emulators: null,
    appCheck: { siteKey: env.appCheckSiteKey },
  };
}
