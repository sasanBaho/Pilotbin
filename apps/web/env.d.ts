// Public build-time config read by lib/env.ts. Declared as properties (not the index signature)
// so the code can use the literal `process.env.NEXT_PUBLIC_*` form that Next inlines.
declare namespace NodeJS {
  interface ProcessEnv {
    readonly NEXT_PUBLIC_APP_ENV?: string;
    readonly NEXT_PUBLIC_FIREBASE_API_KEY?: string;
    readonly NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?: string;
    readonly NEXT_PUBLIC_FIREBASE_PROJECT_ID?: string;
    readonly NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?: string;
    readonly NEXT_PUBLIC_FIREBASE_APP_ID?: string;
    /** Google Analytics for Firebase (D-209); unset: no analytics. Public. */
    readonly NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID?: string;
    readonly NEXT_PUBLIC_USE_EMULATORS?: string;
    readonly NEXT_PUBLIC_EMULATOR_HOST?: string;
    readonly NEXT_PUBLIC_EMULATOR_AUTH_PORT?: string;
    readonly NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT?: string;
    readonly NEXT_PUBLIC_EMULATOR_FUNCTIONS_PORT?: string;
    readonly NEXT_PUBLIC_EMULATOR_STORAGE_PORT?: string;
    readonly NEXT_PUBLIC_APP_CHECK_SITE_KEY?: string;
    /** Development only, a credential (D-095): read in lib/firebase/client.ts under next dev. */
    readonly NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN?: string;
    readonly NEXT_PUBLIC_APP_URL?: string;
    readonly NEXT_PUBLIC_SUPPORT_EMAIL?: string;
  }
}
