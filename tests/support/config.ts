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

/**
 * Generous limits for suites that are not about rate limiting (the production seed's 60 calls per
 * user per minute is easy to reach in a fast test). rate-limit.test.ts sets its own low values.
 */
export const TEST_RATE_LIMITS = {
  writesPerMinutePerUser: 10_000,
  companyCreationsPerHourPerUser: 100,
  invitesPerDayPerCompany: 1_000,
  photoUploadsPerHourPerUser: 1_000,
  reportLowStockPerHourPerUser: 1_000,
  sendFollowUpPerHourPerUser: 1_000,
  cancelPurchaseRequestPerHourPerUser: 1_000,
  rejectPurchaseRequestPerHourPerUser: 1_000,
  markOrderedPerHourPerUser: 1_000,
  updateExpectedArrivalPerHourPerUser: 1_000,
  receiveItemPerHourPerUser: 1_000,
  createImportJobPerHourPerUser: 1_000,
  runPreviewPerHourPerUser: 1_000,
  commitImportPerHourPerUser: 1_000,
  downloadImportReportPerHourPerUser: 1_000,
  exportsPerHourPerUser: 1_000,
  billingSessionsPerHourPerUser: 1_000,
  alertEmailsPerDayPerUser: 1_000,
  alertEmailsPerDayPerCompany: 10_000,
  alertEmailsPerDayGlobal: 100_000,
  unsubscribesPerHourPerUser: 1_000,
  smsAlertsPerDayPerUser: 100,
  smsAlertsPer30DaysPerCompany: 10_000,
  smsAlertsPerDayGlobal: 100_000,
  smsVerificationsPerHourPerUser: 100,
  smsVerificationsPerDayPerPhone: 100,
  // The marketing site's forms: every test call comes from one address (127.0.0.1).
  siteFormsPerHourPerIp: 1_000,
  siteFormsPerDayGlobal: 100_000,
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
      // Suites make many calls per user per minute; the rate-limit suite lowers these itself.
      rateLimits: TEST_RATE_LIMITS,
      ...overrides.config,
      ...stamp,
    });
    await setDoc(doc(db, 'plans/trial'), { ...SEED['plans/trial'], ...overrides.plan, ...stamp });
  });
}
