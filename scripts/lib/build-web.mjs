// What scripts/build-web.mjs decides (D-147), as pure functions so
// tests/integration/build-web.test.ts can pin them without building or calling Firebase.
import { fingerprint } from './hosting-build.mjs';

/** The NEXT_PUBLIC_* names the app reads, as declared in apps/web/env.d.ts (as with-cloud-env.ts). */
export function publicVarNames(envDts) {
  return [...envDts.matchAll(/readonly (NEXT_PUBLIC_[A-Z0-9_]+)\?:/g)].map((m) => m[1] ?? '');
}

/**
 * The build's whole public environment: every name env.d.ts declares, from the entry or ''. A name
 * set to '' is never filled from apps/web/.env* (Next only loads env-file values for unset
 * variables), so nothing from the shell or a local file reaches the build. Emulators off; the
 * App Check debug token always empty (D-095).
 */
export function buildEnv(projectId, entry, apiKey, names) {
  const values = {
    NEXT_PUBLIC_APP_ENV: entry.appEnv,
    NEXT_PUBLIC_USE_EMULATORS: 'false',
    NEXT_PUBLIC_FIREBASE_API_KEY: apiKey,
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: entry.authDomain,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: entry.storageBucket,
    NEXT_PUBLIC_FIREBASE_APP_ID: entry.appId,
    NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID: entry.measurementId ?? '',
    NEXT_PUBLIC_APP_CHECK_SITE_KEY: entry.appCheckSiteKey,
    NEXT_PUBLIC_APP_URL: entry.appUrl ?? '',
    NEXT_PUBLIC_SUPPORT_EMAIL: entry.supportEmail ?? '',
  };
  for (const name of Object.keys(values)) {
    if (!names.includes(name)) throw new Error(`apps/web/env.d.ts does not declare ${name}`);
  }
  return Object.fromEntries(names.map((name) => [name, values[name] ?? '']));
}

/** The sdkConfig from `firebase apps:sdkconfig WEB <appId> --json` output. */
export function parseSdkConfig(stdout) {
  const start = stdout.indexOf('{');
  if (start === -1) throw new Error('firebase apps:sdkconfig printed no JSON');
  const output = JSON.parse(stdout.slice(start));
  if (output.status !== 'success') {
    throw new Error(`firebase apps:sdkconfig failed: ${String(output.error ?? 'no detail')}`);
  }
  return output.result.sdkConfig;
}

/** Why Firebase's own config for the entry's app does not match the entry, or []. */
export function sdkConfigProblems(sdkConfig, projectId, entry) {
  const problems = [];
  if (sdkConfig.projectId !== projectId) {
    problems.push(`Firebase says projectId is ${String(sdkConfig.projectId)}, not ${projectId}`);
  }
  if (sdkConfig.appId !== entry.appId) {
    problems.push(
      `Firebase says appId is ${String(sdkConfig.appId)}, not the entry's ${entry.appId}`,
    );
  }
  if (sdkConfig.messagingSenderId !== entry.projectNumber) {
    problems.push(
      `Firebase says the project number is ${String(sdkConfig.messagingSenderId)}, not the entry's ${entry.projectNumber}`,
    );
  }
  if (sdkConfig.storageBucket !== entry.storageBucket) {
    problems.push(
      `Firebase says storageBucket is ${String(sdkConfig.storageBucket)}, not the entry's ${entry.storageBucket}`,
    );
  }
  // Analytics (D-209): optional, but when the entry names an ID it must be this web app's own.
  if (entry.measurementId !== undefined && sdkConfig.measurementId !== entry.measurementId) {
    problems.push(
      `Firebase says measurementId is ${String(sdkConfig.measurementId ?? '(none)')}, not the entry's ${entry.measurementId}`,
    );
  }
  const key = fingerprint(String(sdkConfig.apiKey));
  if (key !== entry.apiKeySha256) {
    problems.push(
      `Firebase's API key has sha256 ${key.slice(0, 12)}…, not the entry's ${entry.apiKeySha256.slice(0, 12)}…`,
    );
  }
  return problems;
}

/** Firebase's values next to the entry's (`--print-entry`); the API key only as its fingerprint. */
export function entryRows(projectId, sdkConfig, entry) {
  const firebase = {
    projectNumber: sdkConfig.messagingSenderId,
    appId: sdkConfig.appId,
    apiKeySha256: fingerprint(String(sdkConfig.apiKey)),
    authDomain: sdkConfig.authDomain,
    storageBucket: sdkConfig.storageBucket,
    projectId: sdkConfig.projectId,
  };
  const recorded = { ...entry, projectId: entry === undefined ? undefined : projectId };
  return Object.entries(firebase).map(([name, value]) => ({
    name,
    firebase: String(value ?? ''),
    entry: String(recorded[name] ?? ''),
    same: value === recorded[name],
  }));
}

/** Refuses a build from uncommitted files: `git status --porcelain` of the site's folders. */
export function dirtyProblems(porcelain) {
  const paths = porcelain
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.slice(3));
  return paths.length === 0
    ? []
    : [`uncommitted changes under apps/web, packages/shared or firebase/: ${paths.join(', ')}`];
}
