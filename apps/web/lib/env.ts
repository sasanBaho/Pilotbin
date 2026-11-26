import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

/**
 * Optional variables: an empty value counts as unset. The cloud-dev launcher blanks every
 * variable its env file does not set, so nothing leaks in from apps/web/.env.local (D-053).
 */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** Optional emulator port override (the browser checks target the test emulators, D-051). */
const portOverride = z
  .string()
  .regex(/^\d{4,5}$/)
  .transform(Number)
  .pipe(z.number().int().min(1024).max(65535));

const publicEnvSchema = z.strictObject({
  appEnv: z.enum(['local', 'dev', 'staging', 'prod']),
  firebase: z.strictObject({
    apiKey: z.string().min(1),
    authDomain: z.string().min(1),
    projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    storageBucket: z.string().min(1),
    appId: z.string().min(1),
  }),
  useEmulators: flag,
  emulatorHost: optional(z.string().min(1)),
  emulatorPorts: z.strictObject({
    auth: optional(portOverride),
    firestore: optional(portOverride),
    functions: optional(portOverride),
    storage: optional(portOverride),
  }),
  appCheckSiteKey: optional(z.string().min(1)),
  /**
   * The public web address invite links point to (D-068). Unset: the page's own origin. Set it
   * when the app runs somewhere a link can't come back to (the Capacitor shell). No path, query
   * or fragment: the link adds `/invite/#…` itself.
   */
  appUrl: optional(
    z
      .url({ protocol: /^https?$/ })
      .regex(/^https?:\/\//, { error: 'Start with https:// (or http:// locally).' })
      .refine(
        (value) => URL.canParse(value) && new URL(value).pathname === '/' && !/[?#]/.test(value),
        {
          error: 'Use an origin only, e.g. https://app.example.com',
        },
      )
      .transform((value) => new URL(value).origin),
  ),
  /**
   * Google Analytics for Firebase (D-209): the web app's measurement ID. Unset: no analytics, and
   * the app never asks. Used only in cloud mode, and only after the person allows it.
   */
  measurementId: optional(z.string().regex(/^G-[A-Z0-9]{4,20}$/)),
  /** Where the trial banner's "Contact us to extend" line points; hidden when unset (D-068). */
  supportEmail: optional(z.email()),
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
    useEmulators: process.env.NEXT_PUBLIC_USE_EMULATORS,
    emulatorHost: process.env.NEXT_PUBLIC_EMULATOR_HOST,
    emulatorPorts: {
      auth: process.env.NEXT_PUBLIC_EMULATOR_AUTH_PORT,
      firestore: process.env.NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT,
      functions: process.env.NEXT_PUBLIC_EMULATOR_FUNCTIONS_PORT,
      storage: process.env.NEXT_PUBLIC_EMULATOR_STORAGE_PORT,
    },
    appCheckSiteKey: process.env.NEXT_PUBLIC_APP_CHECK_SITE_KEY,
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
    measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
    supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL,
  });
  if (!parsed.success) {
    // Names only; values are public anyway, but never echo config into logs.
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new PublicEnvError(`Invalid or missing public config: ${fields}`);
  }
  return parsed.data;
}
