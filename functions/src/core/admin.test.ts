import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { afterEach, describe, expect, it } from 'vitest';

import { db } from './admin';

afterEach(async () => {
  await Promise.all(getApps().map((app) => deleteApp(app)));
});

describe('db()', () => {
  it('initializes the default app when firebase-functions already created its own named app', () => {
    // What firebase-functions does in the cloud before the handler runs (token verification).
    initializeApp({ projectId: 'demo-pilotbin-test' }, '__FIREBASE_FUNCTIONS_SDK__');
    expect(() => db()).not.toThrow();
    expect(
      getApps()
        .map((app) => app.name)
        .sort(),
    ).toEqual(['[DEFAULT]', '__FIREBASE_FUNCTIONS_SDK__']);
  });

  it('initializes the default app once and reuses it', () => {
    expect(db()).toBe(db());
    expect(getApps().map((app) => app.name)).toEqual(['[DEFAULT]']);
  });
});
