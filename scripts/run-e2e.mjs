#!/usr/bin/env node
// E2E journeys (TEST_STRATEGY §9) against the TEST emulators only — never a cloud project.
//
//   pnpm test:e2e
//
// 1. Guards: the test project (`.firebaserc` alias `emulator-tests`) must be demo-*, and the
//    emulator isolation check must pass (D-051).
// 2. Builds the functions, the probe codebase, the web static export and the marketing site for
//    the test emulators.
//    Every NEXT_PUBLIC_* variable the app reads is set explicitly (unused ones to ''), so nothing
//    from apps/web/.env.local or the shell can point the build at a cloud project.
// 3. Refuses to run if the built site mentions any project other than the demo one.
// 4. Runs the journeys inside `firebase emulators:exec` with firebase.test.json.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const REPO = new URL('../', import.meta.url).pathname;
const read = (file) => readFileSync(join(REPO, file), 'utf8');

const TEST_CONFIG = 'firebase.test.json';
const TEST_ALIAS = 'emulator-tests';
const { emulators } = JSON.parse(read(TEST_CONFIG));
const projects = JSON.parse(read('.firebaserc')).projects;
const PROJECT = projects[TEST_ALIAS];
if (typeof PROJECT !== 'string' || !PROJECT.startsWith('demo-') || PROJECT === projects.default) {
  throw new Error(
    `E2E refuses to run: the "${TEST_ALIAS}" project must be a demo- project that is not the dev project.`,
  );
}

// Every public variable the web app reads (apps/web/env.d.ts), set explicitly.
const names = [...read('apps/web/env.d.ts').matchAll(/readonly (NEXT_PUBLIC_[A-Z0-9_]+)\?:/g)].map(
  (m) => m[1],
);
/** A fake debug token (UUID-shaped), only ever used to prove builds drop it (D-095). */
const DEBUG_TOKEN_SENTINEL = '00000000-0000-4000-8000-00000000d095';

const values = {
  NEXT_PUBLIC_APP_ENV: 'local',
  NEXT_PUBLIC_USE_EMULATORS: 'true',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: PROJECT,
  NEXT_PUBLIC_FIREBASE_API_KEY: 'demo-key',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: `${PROJECT}.firebaseapp.com`,
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: `${PROJECT}.appspot.com`,
  NEXT_PUBLIC_FIREBASE_APP_ID: 'demo-app',
  NEXT_PUBLIC_EMULATOR_HOST: emulators.auth.host,
  NEXT_PUBLIC_EMULATOR_AUTH_PORT: String(emulators.auth.port),
  NEXT_PUBLIC_EMULATOR_FIRESTORE_PORT: String(emulators.firestore.port),
  NEXT_PUBLIC_EMULATOR_FUNCTIONS_PORT: String(emulators.functions.port),
  NEXT_PUBLIC_EMULATOR_STORAGE_PORT: String(emulators.storage.port),
  // D-095: the build is made WITH an App Check debug token set. A production build must drop the
  // development-only code that reads it; the checks after the build fail if anything is left.
  NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN: DEBUG_TOKEN_SENTINEL,
};
for (const name of Object.keys(values)) {
  if (!names.includes(name))
    throw new Error(`run-e2e: ${name} is not declared in apps/web/env.d.ts`);
}
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('NEXT_PUBLIC_')),
);
const webEnv = { ...inherited, ...Object.fromEntries(names.map((n) => [n, values[n] ?? ''])) };

/** Minutes and seconds, for the timing lines CI logs show. */
const took = (ms) =>
  `${String(Math.floor(ms / 60_000))}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
const runStart = Date.now();

const step = (label, command, args, options = {}) => {
  console.log(`run-e2e: ${label}`);
  const start = Date.now();
  execFileSync(command, args, { cwd: REPO, stdio: 'inherit', env: inherited, ...options });
  console.log(`run-e2e: ${label} took ${took(Date.now() - start)}`);
};

step('emulator isolation check', process.execPath, ['scripts/check-emulator-isolation.mjs']);
step('emulator secrets', process.execPath, ['scripts/write-emulator-secrets.mjs']);
step('build functions', 'pnpm', ['build:functions']);
step('build probe codebase', 'pnpm', ['--filter', '@pilotbin/functions', 'build:probe']);
step('build web for the test emulators', 'pnpm', ['--filter', '@pilotbin/web', 'build'], {
  env: webEnv,
});

step('build the marketing site for the test emulators', process.execPath, [
  'apps/site/scripts/build.mjs',
  '--emulator',
  PROJECT,
  '--functions-port',
  String(emulators.functions.port),
]);

// The built site must point at the demo project only.
const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(js|html)$/.test(entry)) files.push(path);
  }
};
walk(join(REPO, 'apps/web/out'));
walk(join(REPO, 'apps/site/dist'));
const site = files.map((f) => readFileSync(f, 'utf8')).join('\n');
// D-095: no development-only App Check debug path in a production build. Firebase's own App
// Check SDK reads self.FIREBASE_APPCHECK_DEBUG_TOKEN in every build; nothing may assign it, and
// neither the token nor our guard's messages may be there.
for (const [label, found] of [
  ['the debug token value', site.includes(DEBUG_TOKEN_SENTINEL)],
  [
    'an assignment to FIREBASE_APPCHECK_DEBUG_TOKEN',
    /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=(?!=)/.test(site),
  ],
  [
    'the debug-token guard',
    /only for cloud-dev mode|only allowed for pilotbin-dev|debug token is malformed/.test(site),
  ],
]) {
  if (found) throw new Error(`E2E refuses to run: the production build contains ${label} (D-095).`);
}
console.log('run-e2e: the production build holds no App Check debug path or token (D-095)');

const otherProjects = Object.values(projects).filter(
  (p) => p !== PROJECT && !p.startsWith('demo-'),
);
for (const project of otherProjects) {
  if (site.includes(project)) {
    throw new Error(
      `E2E refuses to run: the built site mentions "${project}", not only ${PROJECT}.`,
    );
  }
}
if (!site.includes(PROJECT))
  throw new Error(`E2E refuses to run: the built site has no ${PROJECT} config.`);

console.log('run-e2e: journeys (emulators:exec, test config)');
const journeysStart = Date.now();
const result = spawnSync(
  'pnpm',
  [
    'exec',
    'firebase',
    'emulators:exec',
    '--config',
    TEST_CONFIG,
    '--project',
    TEST_ALIAS,
    '--only',
    'auth,firestore,functions,storage',
    'pnpm --filter @pilotbin/tests test:e2e',
  ],
  { cwd: REPO, stdio: 'inherit', env: inherited },
);
console.log(
  `run-e2e: journeys took ${took(Date.now() - journeysStart)}; builds and journeys ${took(Date.now() - runStart)}`,
);
process.exit(result.status ?? 1);
