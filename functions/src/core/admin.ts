import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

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
function ensureApp(): void {
  if (!getApps().some((app) => app.name === DEFAULT_APP)) initializeApp();
}

export function db(): Firestore {
  ensureApp();
  return getFirestore();
}

/** The project's default Storage bucket (item photos, D-094). Same rules as db(). */
export function storageBucket(): ReturnType<ReturnType<typeof getStorage>['bucket']> {
  ensureApp();
  return getStorage().bucket();
}

/** Firebase Auth, for the one server-side account check (D-177 slice 5). Same rules as db(). */
export function auth(): Auth {
  ensureApp();
  return getAuth();
}
