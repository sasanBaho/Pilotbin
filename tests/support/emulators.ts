import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function readRepoFile(relativePath: string): string {
  return readFileSync(`${REPO_ROOT}${relativePath}`, 'utf8');
}

interface EmulatorEndpoint {
  host: string;
  port: number;
}

interface FirebaseJson {
  emulators: Record<'auth' | 'firestore' | 'functions' | 'storage', EmulatorEndpoint>;
}

interface FirebaseRc {
  projects: Record<string, string | undefined>;
}

/**
 * The test emulators (D-051). Their ports are defined only in firebase.test.json and the test
 * project only as the `emulator-tests` alias in .firebaserc; everything here reads those files,
 * so the suite can run while `pnpm dev:emulators` (firebase.json, demo-pilotbin) is up.
 */
export const TEST_CONFIG = 'firebase.test.json';
export const TEST_PROJECT_ALIAS = 'emulator-tests';

export const emulators = (JSON.parse(readRepoFile(TEST_CONFIG)) as FirebaseJson).emulators;

const projects = (JSON.parse(readRepoFile('.firebaserc')) as FirebaseRc).projects;
const testProject = projects[TEST_PROJECT_ALIAS];
if (testProject === undefined) throw new Error(`.firebaserc has no "${TEST_PROJECT_ALIAS}" alias`);

/** `demo-` project of the test emulators; never the dev project (`default`). */
export const PROJECT_ID: string = testProject;

const address = ({ host, port }: EmulatorEndpoint) => `${host}:${String(port)}`;

/**
 * Refuses to run unless this process was started by `emulators:exec` with the TEST config and
 * project: GCLOUD_PROJECT is the test project, and every emulator host the CLI exported is the
 * one in firebase.test.json. So a suite can never clear or seed the dev emulators.
 */
export function assertProjectIsDemo(): void {
  const problems: string[] = [];
  if (!PROJECT_ID.startsWith('demo-')) problems.push(`test project "${PROJECT_ID}" is not demo-*`);
  if (PROJECT_ID === projects['default']) problems.push('test project equals the dev project');
  const active = process.env['GCLOUD_PROJECT'];
  if (active !== PROJECT_ID)
    problems.push(`GCLOUD_PROJECT is "${String(active)}", not "${PROJECT_ID}"`);
  const expected: Record<string, string> = {
    FIRESTORE_EMULATOR_HOST: address(emulators.firestore),
    FIREBASE_AUTH_EMULATOR_HOST: address(emulators.auth),
    FIREBASE_STORAGE_EMULATOR_HOST: address(emulators.storage),
  };
  // Every emulator the CLI started must be the test one; Firestore is used by every suite.
  if (process.env['FIRESTORE_EMULATOR_HOST'] === undefined) {
    problems.push('FIRESTORE_EMULATOR_HOST is not set (run through pnpm test:emulators)');
  }
  for (const [name, value] of Object.entries(expected)) {
    const actual = process.env[name];
    if (actual !== undefined && actual !== value) {
      problems.push(`${name} is "${actual}", expected "${value}" (${TEST_CONFIG})`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Refusing to run emulator tests (D-051):\n  - ${problems.join('\n  - ')}`);
  }
}
