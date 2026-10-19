import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const publicEnvSchema = z.strictObject({
  appEnv: z.enum(['local', 'dev', 'staging', 'prod']),
  firebase: z.strictObject({
    apiKey: z.string().min(1),
    authDomain: z.string().min(1),
    projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    storageBucket: z.string().min(1),
    appId: z.string().min(1),
  }),
  functionsRegion: z.string().min(1),
  useEmulators: flag,
  emulatorHost: z.string().min(1).optional(),
  appCheckSiteKey: z.string().min(1).optional(),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export class PublicEnvError extends Error {
  override readonly name = 'PublicEnvError';
}

/**
 * Reads the public (NEXT_PUBLIC_*) config. Each variable is referenced literally so Next
 * inlines it into the static bundle. Called lazily, never at module load, so a static export
 * builds without config; any page that touches Firebase fails closed if config is missing.
 */
export function readPublicEnv(): PublicEnv {
  const parsed = publicEnvSchema.safeParse({
    appEnv: process.env.NEXT_PUBLIC_APP_ENV,
    firebase: {
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
      authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
      storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
      appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    },
    functionsRegion: process.env.NEXT_PUBLIC_FUNCTIONS_REGION,
    useEmulators: process.env.NEXT_PUBLIC_USE_EMULATORS,
    emulatorHost: process.env.NEXT_PUBLIC_EMULATOR_HOST,
    appCheckSiteKey: process.env.NEXT_PUBLIC_APP_CHECK_SITE_KEY,
  });
  if (!parsed.success) {
    // Names only; values are public anyway, but never echo config into logs.
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new PublicEnvError(`Invalid or missing public config: ${fields}`);
  }
  return parsed.data;
}
