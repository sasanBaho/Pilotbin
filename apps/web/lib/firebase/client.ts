import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, type Functions } from 'firebase/functions';

import { readPublicEnv } from '../env';
import { resolveFirebaseSetup, type FirebaseSetup } from './setup';

interface FirebaseClients {
  app: FirebaseApp;
  setup: FirebaseSetup;
  auth?: Auth;
  firestore?: Firestore;
  functions?: Functions;
}

let clients: FirebaseClients | undefined;

/** Lazily initializes the one Firebase app. Browser only; never called during the static build. */
function getClients(): FirebaseClients {
  if (clients) return clients;
  const setup = resolveFirebaseSetup(readPublicEnv());
  const app = getApps()[0] ?? initializeApp(setup.options);
  if (setup.appCheck) {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(setup.appCheck.siteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }
  clients = { app, setup };
  return clients;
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
