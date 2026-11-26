import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, type Functions } from 'firebase/functions';
import { connectStorageEmulator, getStorage, type FirebaseStorage } from 'firebase/storage';

import { readPublicEnv } from '../env';
import { watchConnection } from './connection';
import { devAppCheckDebugToken, resolveFirebaseSetup, type FirebaseSetup } from './setup';

interface FirebaseClients {
  app: FirebaseApp;
  setup: FirebaseSetup;
  auth?: Auth;
  firestore?: Firestore;
  functions?: Functions;
  storage?: FirebaseStorage;
}

let clients: FirebaseClients | undefined;

/** Lazily initializes the one Firebase app. Browser only; never called during the static build. */
function getClients(): FirebaseClients {
  if (clients) return clients;
  const setup = resolveFirebaseSetup(readPublicEnv());
  const app =
    getApps()[0] ??
    initializeApp(
      setup.analytics === null
        ? setup.options
        : { ...setup.options, measurementId: setup.analytics.measurementId },
    );
  // Development only (D-095): `next dev` replaces NODE_ENV with 'development', `next build` with
  // 'production', so a build drops this whole block, the token's inlined value with it. Read
  // nowhere else (not in lib/env.ts), so no build ever holds the token.
  if (process.env.NODE_ENV === 'development') {
    const debugToken = devAppCheckDebugToken(process.env.NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN, setup);
    if (debugToken !== undefined) {
      // The App Check SDK reads this when initializeAppCheck runs, so it is set first.
      (
        self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }
      ).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
    }
  }
  if (setup.appCheck) {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(setup.appCheck.siteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }
  clients = { app, setup };
  return clients;
}

/** The app and how it connects, for Analytics (lib/analytics, D-209), which starts on consent. */
export function getFirebaseApp(): { app: FirebaseApp; setup: FirebaseSetup } {
  const { app, setup } = getClients();
  return { app, setup };
}

export function getFirebaseAuth(): Auth {
  const c = getClients();
  if (!c.auth) {
    c.auth = getAuth(c.app);
    if (c.setup.emulators) {
      const { host, ports } = c.setup.emulators;
      connectAuthEmulator(c.auth, `http://${host}:${String(ports.auth)}`, {
        disableWarnings: true,
      });
    }
  }
  return c.auth;
}

export function getDb(): Firestore {
  const c = getClients();
  if (!c.firestore) {
    c.firestore = getFirestore(c.app);
    if (c.setup.emulators) {
      const { host, ports } = c.setup.emulators;
      connectFirestoreEmulator(c.firestore, host, ports.firestore);
    }
    watchConnection(c.firestore);
  }
  return c.firestore;
}

export function getFunctionsClient(): Functions {
  const c = getClients();
  if (!c.functions) {
    c.functions = getFunctions(c.app, c.setup.functionsRegion);
    if (c.setup.emulators) {
      const { host, ports } = c.setup.emulators;
      connectFunctionsEmulator(c.functions, host, ports.functions);
    }
  }
  return c.functions;
}

export const UPLOAD_RETRY_MS = 30_000;

/** Item photo uploads (D-094); App Check tokens are attached by the SDK when App Check is on. */
export function getStorageClient(): FirebaseStorage {
  const c = getClients();
  if (!c.storage) {
    c.storage = getStorage(c.app);
    // The SDK retries a failing upload for up to 10 minutes by default; on a phone with a bad
    // connection, "didn't upload, try again" after 30 seconds is the better answer.
    c.storage.maxUploadRetryTime = UPLOAD_RETRY_MS;
    if (c.setup.emulators) {
      const { host, ports } = c.setup.emulators;
      connectStorageEmulator(c.storage, host, ports.storage);
    }
  }
  return c.storage;
}
