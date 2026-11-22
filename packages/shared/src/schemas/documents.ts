import { z } from 'zod';

import { BILLING_CURRENCIES, BILLING_INTERVALS, PAID_PLAN_IDS } from '../billing/catalog';
import { checkoutPendingSchema } from './billing';
import { notificationsConfigSchema } from './notifications';
import { companySmsAlertsSchema, smsConfigSchema } from './sms';
import { MEMBER_ROLES, MEMBER_STATUSES } from '../constants/members';
import {
  boundedMetadataSchema,
  companyNameSchema,
  requestIdSchema,
  timestampSchema,
  timeZoneSchema,
  uidSchema,
  unitListSchema,
} from './common';
import { currencySchema } from '../money/money';
import { ALL_EMPLOYEE_SWITCH_KEYS, type AnyEmployeeSwitchKey } from '../permissions/switches';
import { companyIdSchema } from './ids';
import { displayNameSchema } from './profile';

/**
 * Phase 1 document shapes (DATABASE_SCHEMA §3). Strict: unknown keys are rejected, so a write
 * validated against these cannot carry fields the schema does not define. The server validates
 * documents it writes; readers may parse what they read.
 */

const memberRoleSchema = z.enum(MEMBER_ROLES);
const memberStatusSchema = z.enum(MEMBER_STATUSES);
const emailSchema = z.email().max(254);

/** users/{uid} — §3.1 (D-033, D-034). */
export const userDocSchema = z.strictObject({
  displayName: displayNameSchema,
  email: emailSchema,
  emailVerified: z.boolean(),
  lastCompanyId: companyIdSchema.optional(),
  locale: z.string().max(35).optional(),
  companiesCreatedCount: z.number().int().min(0),
  /** The Terms and Privacy version agreed to, and when; written together, by the server only (D-171). */
  termsVersion: z.string().min(1).max(32).optional(),
  termsAcceptedAt: timestampSchema.optional(),
  /** How they agreed to that version (D-190); absent if the app that recorded it didn't say. */
  termsAcceptedVia: z.enum(['signup', 'screen']).optional(),
  /** Set by the Resend webhook (D-180): emails to this address bounced, or were marked spam. */
  emailStatus: z.enum(['bounced', 'complained']).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type UserDoc = z.infer<typeof userDocSchema>;

/**
 * A company's lifecycle (D-120): `deactivated` by a manager (read-only for everyone, hidden from
 * the company list, reactivated by a manager); `deletion_pending` is Phase 8's.
 */
export const COMPANY_STATUSES = ['active', 'deactivated', 'deletion_pending'] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

/** What the company list shows of a company (D-120): the mirror's `companyStatus`. */
export const MIRRORED_COMPANY_STATUSES = ['active', 'deactivated'] as const;

/** users/{uid}/memberships/{companyId} — §3.2 (mirror of members/{uid}). */
export const membershipMirrorDocSchema = z.strictObject({
  companyId: companyIdSchema,
  companyName: companyNameSchema,
  role: memberRoleSchema,
  status: memberStatusSchema,
  joinedAt: timestampSchema,
  /** The company's lifecycle, for the company list (D-120); missing means `active`. */
  companyStatus: z.enum(MIRRORED_COMPANY_STATUSES).optional(),
});
export type MembershipMirrorDoc = z.infer<typeof membershipMirrorDocSchema>;

/** companies/{cid}/members/{uid} — §3.4. */
export const memberDocSchema = z.strictObject({
  uid: uidSchema,
  email: emailSchema,
  displayName: displayNameSchema,
  role: memberRoleSchema,
  status: memberStatusSchema,
  joinedAt: timestampSchema,
  /** null for the founding manager (created by createCompany). */
  invitedBy: uidSchema.nullable(),
  removedAt: timestampSchema.optional(),
  removedBy: uidSchema.optional(),
});
export type MemberDoc = z.infer<typeof memberDocSchema>;

export const ACCESS_MODES = ['full', 'read_only', 'blocked'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

/** Follow-up timing bounds, in whole days (D-070); the settings page states them in its hints. */
export const FOLLOW_UP_MAX_DAYS = 30;
export const FOLLOW_UP_MAX_PER_REQUEST = 20;

/** Follow-up timing limits (FR-LOW-03), whole days; editable through updateCompanySettings. */
export const followUpSettingsSchema = z.strictObject({
  minDaysBeforeFirst: z.number().int().min(1).max(FOLLOW_UP_MAX_DAYS),
  minDaysBetween: z.number().int().min(1).max(FOLLOW_UP_MAX_DAYS),
  maxPerRequest: z.number().int().min(0).max(FOLLOW_UP_MAX_PER_REQUEST),
});
export type FollowUpSettings = z.infer<typeof followUpSettingsSchema>;

/**
 * What employees may do (D-135): optional and partial, read over `EMPLOYEE_SWITCH_DEFAULTS` by
 * `employeeSwitches()`. Only `updateCompanySettings` writes it (managers), from slice 2.
 */
export const employeeSwitchesSchema = z.strictObject(
  Object.fromEntries(
    ALL_EMPLOYEE_SWITCH_KEYS.map((key) => [key, z.boolean().optional()]),
  ) as Record<AnyEmployeeSwitchKey, z.ZodOptional<z.ZodBoolean>>,
);

const companySettingsSchema = z.strictObject({
  units: unitListSchema,
  allowNegativeStock: z.boolean(),
  followUp: followUpSettingsSchema,
  lowStock: z.strictObject({ digest: z.boolean() }),
  notificationDefaults: z.record(
    z.string().regex(/^[a-z_.]{1,60}$/),
    z.array(z.enum(['in_app', 'email', 'push', 'sms'])).max(4),
  ),
  employees: employeeSwitchesSchema.optional(),
  /** The company's currency (D-136): missing means USD. Nothing writes it before slice A3. */
  currency: currencySchema.optional(),
  /** Low-stock texts for the company (D-202): missing means off. */
  smsAlerts: companySmsAlertsSchema.optional(),
});

/** companies/{cid} — §3.3. `accessMode` is a UI hint only (D-006). */
export const companyDocSchema = z.strictObject({
  name: companyNameSchema,
  timezone: timeZoneSchema,
  status: z.enum(COMPANY_STATUSES),
  planId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  accessMode: z.enum(ACCESS_MODES),
  accessModeUpdatedAt: timestampSchema,
  settings: companySettingsSchema,
  deletion: z
    .strictObject({
      requestedBy: uidSchema,
      requestedAt: timestampSchema,
      scheduledFor: timestampSchema,
    })
    .optional(),
  /** Who deactivated it and when (D-120); present only while `status` is `deactivated`. */
  deactivation: z
    .strictObject({
      by: uidSchema,
      byName: z.string().min(1).max(80).optional(),
      at: timestampSchema,
    })
    .optional(),
  createdAt: timestampSchema,
  createdBy: uidSchema,
  updatedAt: timestampSchema,
  version: z.number().int().min(1),
});
export type CompanyDoc = z.infer<typeof companyDocSchema>;

export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'trial_expired',
  'active',
  'past_due',
  'canceled',
  'suspended',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** companies/{cid}/billing/subscription — §3.7. Server-written only. */
export const subscriptionDocSchema = z.strictObject({
  status: z.enum(SUBSCRIPTION_STATUSES),
  trialStartedAt: timestampSchema,
  trialEndsAt: timestampSchema,
  trialExtendedBy: z.string().max(128).optional(),
  trialExtensionReason: z.string().max(500).optional(),
  planId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  currentPeriodStart: timestampSchema.optional(),
  currentPeriodEnd: timestampSchema.optional(),
  cancelAtPeriodEnd: z.boolean(),
  canceledAt: timestampSchema.optional(),
  graceEndsAt: timestampSchema.optional(),
  lastPaymentFailureAt: timestampSchema.optional(),
  provider: z.enum(['none', 'stripe']),
  providerCustomerId: z.string().max(255).optional(),
  providerSubscriptionId: z.string().max(255).optional(),
  lastProviderEventId: z.string().max(255).optional(),
  lastProviderEventAt: timestampSchema.optional(),
  /** D-178: the paid plan's interval and currency, from the Stripe subscription. */
  planInterval: z.enum(BILLING_INTERVALS).optional(),
  currency: z.enum(BILLING_CURRENCIES).optional(),
  providerPriceId: z.string().max(255).optional(),
  /** Stripe's own status, for support (ours is `status`). */
  providerStatus: z.string().max(40).optional(),
  /**
   * A plan change Stripe has scheduled for later (D-196): a downgrade or a shorter interval at the
   * end of the period. The webhook writes it from the subscription schedule and removes it when
   * the schedule is released or has run. The Billing page says "Changes to … on …".
   */
  scheduledChange: z
    .strictObject({
      planId: z.enum(PAID_PLAN_IDS),
      planInterval: z.enum(BILLING_INTERVALS),
      at: timestampSchema,
    })
    .optional(),
  /**
   * D-200: on a Premium company, the companies its subscription includes (at most 2). The names
   * are as they were when last written, for its Billing page.
   */
  covers: z
    .array(z.strictObject({ companyId: companyIdSchema, companyName: companyNameSchema }))
    .max(2)
    .optional(),
  /**
   * D-200: this company is included in another company's Premium; the billing fields above are a
   * copy of that company's, kept by the server. The name is for this company's Billing page.
   */
  coveredBy: z
    .strictObject({ companyId: companyIdSchema, companyName: companyNameSchema })
    .optional(),
  /** When the webhook fetched what it last wrote: the ordering guard (D-178 §8.4). */
  providerSyncedAt: timestampSchema.optional(),
  /** A manager's Checkout in progress (D-178 §7.1). */
  checkoutPending: checkoutPendingSchema.optional(),
  limitOverrides: z.record(z.string(), z.number().int().min(0)).optional(),
  /** Set by suspend-company, removed by unsuspend-company (D-069). */
  suspendedAt: timestampSchema.optional(),
  /** The status to restore on unsuspend; never `suspended` itself. */
  suspendedFromStatus: z.enum(SUBSCRIPTION_STATUSES).exclude(['suspended']).optional(),
  updatedAt: timestampSchema,
  version: z.number().int().min(1),
});
export type SubscriptionDoc = z.infer<typeof subscriptionDocSchema>;

export const INVITE_STATUSES = ['pending', 'accepted', 'revoked', 'expired'] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

/** Invite document IDs are Firestore auto-IDs (20 alphanumerics), never derived from the token. */
export const INVITE_ID_PATTERN = /^[A-Za-z0-9]{20}$/;

/**
 * companies/{cid}/invites/{inviteId} — §3.5 (D-063, D-067). Only the SHA-256 of the token is
 * stored (hex); the token itself exists only in the link. `email` is the invited address,
 * trimmed and lower-cased (no other normalisation).
 */
export const inviteDocSchema = z.strictObject({
  email: emailSchema,
  role: memberRoleSchema,
  status: z.enum(INVITE_STATUSES),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: timestampSchema,
  createdBy: uidSchema,
  createdByName: z.string().min(1).max(80).optional(),
  createdAt: timestampSchema,
  acceptedBy: uidSchema.optional(),
  acceptedAt: timestampSchema.optional(),
  revokedBy: uidSchema.optional(),
  revokedAt: timestampSchema.optional(),
});
export type InviteDoc = z.infer<typeof inviteDocSchema>;

const countSchema = z.number().int().min(0);

/**
 * companies/{cid}/meta/usage — §3.6 (D-067). Server-owned counters, written in the same
 * transaction as the operation they gate. createCompany creates it; a missing or malformed one
 * fails closed (INTERNAL).
 */
export const usageDocSchema = z.strictObject({
  activeMemberCount: countSchema,
  pendingInviteCount: countSchema,
  itemCount: countSchema,
  storageBytes: countSchema,
});
export type UsageDoc = z.infer<typeof usageDocSchema>;

/** companies/{cid}/auditLog/{id} — §3.24. Immutable; server create-only. */
export const auditEntryDocSchema = z.strictObject({
  action: z.string().regex(/^[a-z][a-z_]*\.[a-z][a-z_]*$/),
  actorType: z.enum(['user', 'operator', 'system']),
  actorUid: uidSchema.optional(),
  actorName: z.string().max(80).optional(),
  targetType: z
    .string()
    .regex(/^[a-z][a-z_]{0,39}$/)
    .optional(),
  targetId: z.string().max(128).optional(),
  summary: z.string().min(1).max(300),
  metadata: boundedMetadataSchema,
  requestId: requestIdSchema,
  createdAt: timestampSchema,
});
export type AuditEntryDoc = z.infer<typeof auditEntryDocSchema>;

const limitSchema = z.number().int().min(0);

/** plans/{planId} — §3.26. Written only by the seed/operator scripts (D-016). */
export const planDocSchema = z.strictObject({
  name: z.string().min(1).max(60),
  active: z.boolean(),
  sortOrder: z.number().int(),
  limits: z.strictObject({
    maxItems: limitSchema,
    maxMembers: limitSchema,
    maxImportRows: limitSchema,
    maxImportFileMb: limitSchema,
    maxStorageMb: limitSchema,
    maxCustomFields: limitSchema,
  }),
  features: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/), z.boolean()),
  stripe: z
    .strictObject({
      productId: z.string().max(255),
      priceIds: z.strictObject({ monthly: z.string().max(255), yearly: z.string().max(255) }),
    })
    .optional(),
  updatedAt: timestampSchema,
  updatedBy: z.string().min(1).max(128),
});
export type PlanDoc = z.infer<typeof planDocSchema>;

/**
 * platformConfig/global — §3.26, server-only (D-040). The Phase 1 fields are required so a
 * missing value fails closed instead of falling back to a constant (D-031). Later fields are
 * optional until the phase that reads them makes them required.
 */
const FEATURE_FLAG_KEY = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;

const platformConfigObject = z.strictObject({
  trialDays: z.number().int().min(1).max(365),
  /**
   * Trial length for a company whose creator (email or uid) already used a trial (D-057).
   * 0 means no trial: the company starts as `trial_expired` (read-only, export allowed).
   */
  repeatTrialDays: z.number().int().min(0).max(365),
  maxCompaniesPerUser: z.number().int().min(1).max(100),
  defaultUnits: unitListSchema,
  defaultTimezone: timeZoneSchema,
  graceDays: z.number().int().min(0).max(90).optional(),
  webhookToleranceHours: z
    .number()
    .int()
    .min(0)
    .max(24 * 14)
    .optional(),
  exportLinkMinutes: z.number().int().min(1).max(60).optional(),
  exportRetentionDays: z.number().int().min(1).max(365).optional(),
  importRowLimitDefault: z.number().int().min(1).optional(),
  featureFlags: z.record(z.string().regex(FEATURE_FLAG_KEY), z.boolean()).optional(),
  /** Email alerts (D-180): optional; without it, or not enabled, nothing is sent. */
  notifications: notificationsConfigSchema.optional(),
  /** Texts (D-180 §12): the sending number; with `featureFlags.smsAlerts` off, unused. */
  sms: smsConfigSchema.optional(),
  /** Rate limits (D-062, D-066): required; a config without them refuses limited operations. */
  rateLimits: z.strictObject({
    writesPerMinutePerUser: z.number().int().min(1).max(10_000),
    companyCreationsPerHourPerUser: z.number().int().min(1).max(100),
    invitesPerDayPerCompany: z.number().int().min(1).max(1_000),
    /**
     * D-094. Optional until every project's config has it (seed --add-missing), so older
     * configs keep working; createUploadIntent alone refuses without it.
     */
    photoUploadsPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /**
     * Restock (D-125), one per callable. Optional like D-094's, so older configs keep working;
     * each callable alone refuses (INTERNAL) until its key is set (seed --set rateLimits).
     */
    reportLowStockPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    sendFollowUpPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    cancelPurchaseRequestPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    rejectPurchaseRequestPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    markOrderedPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    updateExpectedArrivalPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    receiveItemPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /**
     * Import (D-133 §10, D-143), one per callable. Optional like D-125's: each callable alone
     * refuses (INTERNAL) until its key is set (seed --set rateLimits).
     */
    createImportJobPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    runPreviewPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    commitImportPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    downloadImportReportPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /** Export (D-173); exportData refuses (INTERNAL) until it is set (seed --set rateLimits). */
    exportsPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /** Billing (D-178): Checkout and portal sessions; both refuse (INTERNAL) without it. */
    billingSessionsPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /**
     * Email alerts (D-180 §3): per recipient, per company and project-wide per UTC day; the
     * dispatcher sends nothing until all three are set. The unsubscribe link, per person per hour.
     */
    alertEmailsPerDayPerUser: z.number().int().min(1).max(1_000).optional(),
    alertEmailsPerDayPerCompany: z.number().int().min(1).max(10_000).optional(),
    alertEmailsPerDayGlobal: z.number().int().min(1).max(100_000).optional(),
    unsubscribesPerHourPerUser: z.number().int().min(1).max(1_000).optional(),
    /** Texts (D-180 §12): nothing is texted until all five are set. */
    smsAlertsPerDayPerUser: z.number().int().min(1).max(100).optional(),
    smsAlertsPer30DaysPerCompany: z.number().int().min(1).max(10_000).optional(),
    smsAlertsPerDayGlobal: z.number().int().min(1).max(100_000).optional(),
    smsVerificationsPerHourPerUser: z.number().int().min(1).max(100).optional(),
    smsVerificationsPerDayPerPhone: z.number().int().min(1).max(100).optional(),
    /** The marketing site's forms (marketing-site.md §4); each refuses without its key. */
    siteFormsPerHourPerIp: z.number().int().min(1).max(1_000).optional(),
    siteFormsPerDayGlobal: z.number().int().min(1).max(100_000).optional(),
  }),
  /** Invitation link lifetime (D-063); required from slice 3 (D-067). */
  inviteExpiryDays: z.number().int().min(1).max(30),
  /** Window for "recent sign-in" on sensitive member actions (D-064); required (D-067). */
  recentSignInMinutes: z.number().int().min(1).max(60),
  /** Days before trialEndsAt from which the trial banner shows (D-065); required (D-067). */
  trialBannerDays: z.number().int().min(0).max(30),
  updatedAt: timestampSchema,
  updatedBy: z.string().min(1).max(128),
});

export const platformConfigDocSchema = platformConfigObject.refine(
  (config) => config.repeatTrialDays <= config.trialDays,
  { error: 'repeatTrialDays cannot be longer than trialDays.', path: ['repeatTrialDays'] },
);
export type PlatformConfigDoc = z.infer<typeof platformConfigDocSchema>;

const PLATFORM_CONFIG_KEYS: ReadonlySet<string> = new Set(Object.keys(platformConfigObject.shape));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * platformConfig/global as the server reads it (D-169). A field the schema doesn't know is
 * dropped, and so is a feature flag that isn't a boolean (or a `featureFlags` that isn't a map),
 * so a stray or mistyped value set by hand can't take every function down: the flag it was meant
 * to be just stays off. Everything else is checked as strictly as before, and a missing or
 * malformed required value still fails closed (D-031). The schema itself stays strict, for the
 * seed and the registry.
 */
export function parsePlatformConfigData(data: unknown) {
  if (!isRecord(data)) return platformConfigDocSchema.safeParse(data);
  const known = Object.fromEntries(
    Object.entries(data).filter(([key]) => PLATFORM_CONFIG_KEYS.has(key)),
  );
  // D-180: a malformed email-alerts block is dropped (nothing is sent), never fatal.
  if (
    'notifications' in known &&
    !notificationsConfigSchema.safeParse(known['notifications']).success
  ) {
    Reflect.deleteProperty(known, 'notifications');
  }
  // Texts: a malformed block is dropped too (no texts), never fatal.
  if ('sms' in known && !smsConfigSchema.safeParse(known['sms']).success) {
    Reflect.deleteProperty(known, 'sms');
  }
  if ('featureFlags' in known) {
    const flags = known['featureFlags'];
    known['featureFlags'] = isRecord(flags)
      ? Object.fromEntries(
          Object.entries(flags).filter(
            ([key, value]) => FEATURE_FLAG_KEY.test(key) && typeof value === 'boolean',
          ),
        )
      : {};
  }
  return platformConfigDocSchema.safeParse(known);
}

/** A feature flag is on only when it is exactly `true`; missing or anything else is off. */
export function featureFlagOn(
  config: Pick<PlatformConfigDoc, 'featureFlags'>,
  name: string,
): boolean {
  return config.featureFlags?.[name] === true;
}

/**
 * trialClaims/{claimId} — server-only record that a trial was used (D-057). The ID is
 * `v1_e_<HMAC(normalized email)>` or `v1_u_<HMAC(uid)>`; the document never holds the email,
 * the uid, or a company ID. Kept after company and account deletion, until `expiresAt`: 3 years
 * after `lastClaimedAt` (D-188), when the TTL policy deletes it. Optional for reads: claims
 * written before D-188 get it from `scripts/operator/backfill-trial-claims.mjs`.
 */
export const TRIAL_CLAIM_ID_PATTERN = /^v1_[eu]_[0-9a-f]{64}$/;
export const trialClaimDocSchema = z.strictObject({
  kind: z.enum(['email', 'uid']),
  keyVersion: z.literal(1),
  firstClaimedAt: timestampSchema,
  lastClaimedAt: timestampSchema,
  claimCount: z.number().int().min(1),
  expiresAt: timestampSchema.optional(),
});
export type TrialClaimDoc = z.infer<typeof trialClaimDocSchema>;

/** createCompany input (D-034, D-035): the user types only the name; nothing server-owned. */
export const createCompanyInputSchema = z.strictObject({
  name: companyNameSchema,
  timezone: timeZoneSchema,
  requestId: requestIdSchema,
});
export type CreateCompanyInput = z.input<typeof createCompanyInputSchema>;

/** `created: false` means a retry with the same requestId found the original company (D-034). */
export const createCompanyResultSchema = z.strictObject({
  companyId: companyIdSchema,
  created: z.boolean(),
});
export type CreateCompanyResult = z.infer<typeof createCompanyResultSchema>;

/** The plan every new company starts on (DATABASE_SCHEMA §3.3); its limits live in plans/trial. */
export const TRIAL_PLAN_ID = 'trial';

/**
 * Product defaults for a new company's settings (DATABASE_SCHEMA §3.3), editable by managers in
 * settings (US-CO-04). Units are not here: they come from platformConfig.defaultUnits (D-031).
 */
export const DEFAULT_COMPANY_SETTINGS = {
  allowNegativeStock: false,
  followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
  lowStock: { digest: false },
  notificationDefaults: {},
} as const;
