import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';

import { asAdmin } from './actors';
import { readRepoFile } from './emulators';

type SeedFile = Record<string, Record<string, unknown>>;

/** The same fixture scripts/seed-config.mjs writes (D-031). */
export const SEED = JSON.parse(readRepoFile('scripts/seed/config.json')) as SeedFile;

export const seededConfig = SEED['platformConfig/global'] as {
  trialDays: number;
  repeatTrialDays: number;
  maxCompaniesPerUser: number;
  defaultUnits: Array<{ label: string; precision: number }>;
  defaultTimezone: string;
};

/** Seeds platformConfig/global and plans/trial, with optional overrides for one test. */
export async function seedConfig(
  env: RulesTestEnvironment,
  overrides: { config?: Record<string, unknown>; plan?: Record<string, unknown> } = {},
): Promise<void> {
  const stamp = { updatedAt: Timestamp.now(), updatedBy: 'test' };
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, 'platformConfig/global'), {
      ...SEED['platformConfig/global'],
      ...overrides.config,
      ...stamp,
    });
    await setDoc(doc(db, 'plans/trial'), { ...SEED['plans/trial'], ...overrides.plan, ...stamp });
  });
}
