import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** firebase-admin's name for the default app. */
const DEFAULT_APP = '[DEFAULT]';

/**
 * Admin SDK access. It bypasses Security Rules, so every caller must authorize explicitly
 * (SECURITY §3.2). Initialized lazily from the runtime identity; never from a key file.
 *
 * Checks for the default app by name, not `getApps().length`: in the cloud, firebase-functions
 * verifies callable tokens with its own named app (`__FIREBASE_FUNCTIONS_SDK__`), so another app
 * already exists by the time a handler runs (D-055). The emulator skips that verification.
 */
export function db(): Firestore {
  if (!getApps().some((app) => app.name === DEFAULT_APP)) initializeApp();
  return getFirestore();
}
