import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/**
 * Admin SDK access. It bypasses Security Rules, so every caller must authorize explicitly
 * (SECURITY §3.2). Initialized lazily from the runtime identity; never from a key file.
 */
export function db(): Firestore {
  if (getApps().length === 0) initializeApp();
  return getFirestore();
}
