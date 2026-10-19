import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Same `demo-` project the emulators:exec scripts use; demo projects cannot reach the cloud. */
export const PROJECT_ID = 'demo-pilotbin';

interface EmulatorEndpoint {
  host: string;
  port: number;
}

interface FirebaseJson {
  emulators: Record<'auth' | 'firestore' | 'functions' | 'storage', EmulatorEndpoint>;
}

const firebaseJson = JSON.parse(readFileSync(`${REPO_ROOT}firebase.json`, 'utf8')) as FirebaseJson;

export const emulators = firebaseJson.emulators;

export function readRepoFile(relativePath: string): string {
  return readFileSync(`${REPO_ROOT}${relativePath}`, 'utf8');
}

export function assertProjectIsDemo(): void {
  const active = process.env['GCLOUD_PROJECT'];
  if (active !== undefined && active !== PROJECT_ID) {
    throw new Error(`Refusing to run emulator tests against project "${active}"`);
  }
}
