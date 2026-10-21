/**
 * Valid, synthetic Phase 1 documents for schema tests (TEST_STRATEGY §12: synthetic only).
 * Test-only: not exported from the package index.
 */
import type { TimestampLike } from './common';

export function ts(millis = Date.UTC(2026, 9, 18)): TimestampLike {
  return {
    seconds: Math.floor(millis / 1000),
    nanoseconds: (millis % 1000) * 1e6,
    toMillis: () => millis,
  };
}

export const COMPANY_ID = '0123456789abcdef0123456789abcdef';
export const UID = 'aliceUid01';
export const REQUEST_ID = '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a';

export const validDocs = {
  'users/{uid}': {
    displayName: 'Alice',
    email: 'alice@example.com',
    emailVerified: true,
    companiesCreatedCount: 1,
    createdAt: ts(),
    updatedAt: ts(),
  },
  'users/{uid}/memberships/{cid}': {
    companyId: COMPANY_ID,
    companyName: 'Acme Signs',
    role: 'manager',
    status: 'active',
    joinedAt: ts(),
  },
  'companies/{cid}': {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(),
    settings: {
      units: [
        { label: 'piece', precision: 0 },
        { label: 'roll', precision: 0 },
        { label: 'm', precision: 2 },
      ],
      allowNegativeStock: false,
      followUp: { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: { 'item.low_stock': ['in_app'] },
    },
    createdAt: ts(),
    createdBy: UID,
    updatedAt: ts(),
    version: 1,
  },
  'companies/{cid}/members/{uid}': {
    uid: UID,
    email: 'alice@example.com',
    displayName: 'Alice',
    role: 'manager',
    status: 'active',
    joinedAt: ts(),
    invitedBy: null,
  },
  'companies/{cid}/billing/{docId}': {
    status: 'trialing',
    trialStartedAt: ts(),
    trialEndsAt: ts(Date.UTC(2026, 10, 17)),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(),
    version: 1,
  },
  'companies/{cid}/auditLog/{auditId}': {
    action: 'company.created',
    actorType: 'user',
    actorUid: UID,
    actorName: 'Alice',
    targetType: 'company',
    targetId: COMPANY_ID,
    summary: 'Company created',
    metadata: { trialDays: 30 },
    requestId: REQUEST_ID,
    createdAt: ts(),
  },
  'plans/{planId}': {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems: 5000,
      maxMembers: 25,
      maxImportRows: 5000,
      maxImportFileMb: 5,
      maxStorageMb: 1024,
      maxCustomFields: 25,
    },
    features: { importTemplates: true },
    updatedAt: ts(),
    updatedBy: 'seed-config',
  },
  'platformConfig/{docId}': {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits: {
      writesPerMinutePerUser: 60,
      companyCreationsPerHourPerUser: 5,
      invitesPerDayPerCompany: 20,
    },
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [
      { label: 'each', precision: 0 },
      { label: 'box', precision: 0 },
      { label: 'kg', precision: 3 },
    ],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(),
    updatedBy: 'seed-config',
  },
  'companies/{cid}/invites/{inviteId}': {
    email: 'new.hire@example.com',
    role: 'employee',
    status: 'pending',
    tokenHash: 'ab'.repeat(32),
    expiresAt: ts(Date.UTC(2026, 9, 25)),
    createdBy: UID,
    createdByName: 'Alice',
    createdAt: ts(),
  },
  'companies/{cid}/meta/{docId}': {
    activeMemberCount: 2,
    pendingInviteCount: 1,
    itemCount: 0,
    storageBytes: 0,
  },
  'rateLimits/{counterId}': {
    limit: 'writesPerMinutePerUser',
    subject: `u:${UID}`,
    windowStart: ts(),
    count: 1,
    expiresAt: ts(Date.UTC(2026, 9, 19)),
  },
  'trialClaims/{claimId}': {
    kind: 'email',
    keyVersion: 1,
    firstClaimedAt: ts(),
    lastClaimedAt: ts(),
    claimCount: 1,
  },
  'companies/{cid}/events/{eventId}': {
    type: 'trial.expired',
    dedupeKey: 'trial_expired_1792540800000',
    payload: { companyId: COMPANY_ID, trialEndsAt: 1792540800000 },
    createdAt: ts(),
    processing: 'pending',
  },
  'operatorAuditLog/{auditId}': {
    action: 'operator.trial_extended',
    companyId: COMPANY_ID,
    operatorEmail: 'owner@example.com',
    reason: 'Beta extension',
    before: { status: 'trial_expired', trialEndsAt: ts() },
    after: { status: 'trialing', trialEndsAt: ts(Date.UTC(2026, 10, 30)) },
    requestId: REQUEST_ID,
    companyAuditId: 'auditEntry0000000001',
    createdAt: ts(),
  },
} as const;
