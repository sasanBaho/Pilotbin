import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';

import type { Target } from './guards';

/**
 * Points the Admin SDK's default app (which core/admin's db() uses) at the target: the
 * emulator by its host variable, the cloud with Application Default Credentials. Never a key
 * file. Idempotent, so the tests can run several commands in one process.
 */
export function connectAdmin(target: Target): void {
  if (getApps().some((app) => app.name === '[DEFAULT]')) return;
  initializeApp(
    target.mode === 'emulator'
      ? { projectId: target.project }
      : { projectId: target.project, credential: applicationDefault() },
  );
}
