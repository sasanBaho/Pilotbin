import {
  chooseSponsor,
  companyDocSchema,
  coveredCopy,
  PREMIUM_PLAN_ID,
  resolveCompanyAccess,
  COMPANY_CREATION_FLAG,
  DEFAULT_COMPANY_SETTINGS,
  featureFlagOn,
  displayNameSchema,
  mayCreateCompany,
  initialDisplayName,
  memberDocSchema,
  membershipMirrorDocSchema,
  subscriptionDocSchema,
  systemClock,
  TRIAL_PLAN_ID,
  userDocSchema,
  type Clock,
  type createCompanyInputSchema,
  type CreateCompanyResult,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { accountExists } from '../../../core/accounts';
import { db } from '../../../core/admin';
import { writeAudit, writeJobAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { contextForNewCompany } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { consumeCounter, rateLimited, readCounter } from '../../../core/rate-limit';
import { trialClaimKey } from '../../../core/secrets';
import { subscriptionRefFor } from '../../billing/repo/billing-refs';
import {
  accessInputOf,
  billingStateOf,
  coveredCopyFields,
} from '../../billing/service/covered-copy';
import {
  createCompanyDocs,
  readActiveMembershipRoles,
  readManagedCompanies,
  type ManagedCompany,
  readForCreation,
  recordCompanyCreated,
  recordTrialClaims,
} from '../repo/company-repo';
import { betaAllowlistDocId } from './beta-allowlist-id';
import { deriveCompanyId } from './company-id';
import { trialClaimIds } from './trial-claims';

const HOUR_MS = 60 * 60 * 1000;

export interface CreateCompanyDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
  /** The trial-claim HMAC key (Secret Manager, D-057). */
  trialClaimKey: () => string;
  /** Whether the sign-in account still exists (D-177 slice 5); asked only with no profile. */
  accountExists: (uid: string) => Promise<boolean>;
}

const defaultDeps: CreateCompanyDeps = {
  clock: systemClock,
  writeAudit,
  trialClaimKey,
  accountExists,
};

/**
 * Creates a company and its trial in ONE transaction (FR-AUTH-03, D-034–D-036): the company,
 * the founding manager's member doc, the membership mirror, billing/subscription, the caller's
 * profile (created if missing) with its companiesCreatedCount, and the audit entry. Either all
 * of them are committed or none.
 *
 * The trial (D-057): the caller's keyed trial claims (normalized email, uid) are read and
 * written in the same transaction. A caller who already used a trial gets
 * platformConfig.repeatTrialDays (0 = no trial: `trial_expired`, read-only) instead of trialDays.
 *
 * Who (D-106): no active membership yet, or a manager of at least one company; a caller who is
 * only an employee gets PERMISSION_DENIED and nothing is written.
 *
 * The closed beta (D-169): unless `featureFlags.companyCreation` is exactly true, only a caller
 * whose verified email is on betaAllowlist may create one; anyone else gets SIGN_UP_CLOSED and
 * nothing is written. Joining by invite never comes here, so invited people are unaffected.
 *
 * Idempotent: the ID is derived from uid|requestId, so a retry (or a concurrent duplicate) finds
 * the existing company and returns `created: false` without writing — the claims included. The per-user cap and the
 * trial length come from platformConfig/global, read inside the transaction. Every document is
 * validated against its shared schema before it is queued.
 */
export async function createCompany(
  auth: AuthContext,
  input: z.output<typeof createCompanyInputSchema>,
  deps: CreateCompanyDeps = defaultDeps,
): Promise<CreateCompanyResult> {
  const email = auth.email;
  if (email === null) throw new AppError('EMAIL_REQUIRED');
  // FR-AUTH-02 / SECURITY §2: from the verified ID token, never from the profile mirror.
  if (!auth.emailVerified) throw new AppError('EMAIL_NOT_VERIFIED');
  const companyId = deriveCompanyId(auth.uid, input.requestId);
  const claimIds = trialClaimIds(deps.trialClaimKey(), email, auth.uid);

  return db().runTransaction(async (tx) => {
    const snapshot = await readForCreation(
      tx,
      contextForNewCompany(auth.uid, companyId, ''),
      claimIds,
      betaAllowlistDocId(email),
    );
    if (snapshot.companyExists) {
      // Unreachable unless SHA-256 collides; never hand someone else's company to the caller.
      if (snapshot.companyCreatedBy !== auth.uid) throw new AppError('INTERNAL', 'id_collision');
      return { companyId, created: false };
    }

    // D-106: only someone with no company yet, or a manager somewhere, may create one. Read
    // here, after the retry check (a retry of a company already made always succeeds) and
    // before anything else, so an employee-only caller learns nothing about limits or trials.
    if (!mayCreateCompany(await readActiveMembershipRoles(tx, auth.uid))) {
      throw new AppError('PERMISSION_DENIED', 'create_company_employee_only');
    }

    // D-169: the closed beta, before any limit or trial is looked at. A flag that is missing or
    // not exactly true is off.
    if (!featureFlagOn(snapshot.config, COMPANY_CREATION_FLAG) && !snapshot.allowlisted) {
      throw new AppError('SIGN_UP_CLOSED', 'sign_up_closed');
    }

    const count = snapshot.user === undefined ? 0 : snapshot.user.companiesCreatedCount;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new AppError('INTERNAL', 'invalid_company_counter');
    }
    const nowDate = deps.clock.now();
    // D-200: past the per-person cap (1), a company can only be created inside a Premium
    // subscription the caller manages, which includes up to 2 more. Its subscription and its
    // free place are read here, so two creations at once can't both take the last place.
    let sponsor: ManagedCompany | null = null;
    if (count >= snapshot.config.maxCompaniesPerUser) {
      const managed = await readManagedCompanies(tx, auth.uid);
      const chosen = chooseSponsor(
        managed.map((m) => ({
          companyId: m.companyId,
          companyStatus: m.company.status,
          createdAtMs: m.company.createdAt.toMillis(),
          billing: billingStateOf(m.subscription),
          coversCount: m.subscription.covers?.length ?? 0,
          covered: m.subscription.coveredBy !== undefined,
        })),
        nowDate.getTime(),
      );
      sponsor = managed.find((m) => m.companyId === chosen?.companyId) ?? null;
      if (sponsor === null) throw new AppError('COMPANY_LIMIT_REACHED', 'no_premium_place');
    }

    // D-066: companies actually created by this user this hour (a same-requestId retry returned
    // above and never counts). Read here, written with the company: one transaction, so a counter
    // failure fails closed.
    const creations = await readCounter(
      tx,
      'companyCreationsPerHourPerUser',
      auth.uid,
      nowDate.getTime(),
    );
    const maxCreations = snapshot.config.rateLimits.companyCreationsPerHourPerUser;
    if (creations.count >= maxCreations) {
      throw rateLimited('companyCreationsPerHourPerUser', nowDate.getTime());
    }

    const storedName = displayNameSchema.safeParse(snapshot.user?.displayName);
    const displayName = storedName.success ? storedName.data : initialDisplayName(auth.name, email);
    const now = Timestamp.fromDate(nowDate);
    // D-057: one trial per person. A trial counts as used if either keyed claim exists, or the
    // user created a company before claims were recorded (companiesCreatedCount > 0).
    const repeat = snapshot.claims.email.exists || snapshot.claims.uid.exists || count > 0;
    // D-200: a company included in Premium has no trial of its own and uses no trial claim.
    const trialDays =
      sponsor !== null ? 0 : repeat ? snapshot.config.repeatTrialDays : snapshot.config.trialDays;
    // D-036: exactly trialDays × 24 h after creation, from config. 0 days = no trial.
    const trialEndsAt = Timestamp.fromMillis(now.toMillis() + trialDays * 24 * HOUR_MS);
    const trialActive = trialDays > 0;
    const copy =
      sponsor === null ? null : coveredCopy(billingStateOf(sponsor.subscription), now.toMillis());
    const accessMode =
      copy === null
        ? trialActive
          ? 'full'
          : 'read_only'
        : resolveCompanyAccess(
            'active',
            accessInputOf(copy, { status: copy.status, trialEndsAtMs: now.toMillis() }),
            now.toMillis(),
            snapshot.config.webhookToleranceHours,
          ).mode;

    const company = companyDocSchema.parse({
      name: input.name,
      timezone: input.timezone,
      status: 'active',
      planId: copy === null ? TRIAL_PLAN_ID : PREMIUM_PLAN_ID,
      accessMode,
      accessModeUpdatedAt: now,
      settings: { units: snapshot.config.defaultUnits, ...DEFAULT_COMPANY_SETTINGS },
      createdAt: now,
      createdBy: auth.uid,
      updatedAt: now,
      version: 1,
    });
    const docs = {
      company,
      member: memberDocSchema.parse({
        uid: auth.uid,
        email,
        displayName,
        role: 'manager',
        status: 'active',
        joinedAt: now,
        invitedBy: null,
      }),
      mirror: membershipMirrorDocSchema.parse({
        companyId,
        companyName: company.name,
        role: 'manager',
        status: 'active',
        joinedAt: now,
      }),
      subscription: subscriptionDocSchema.parse(
        sponsor === null || copy === null
          ? {
              status: trialActive ? 'trialing' : 'trial_expired',
              trialStartedAt: now,
              trialEndsAt,
              planId: TRIAL_PLAN_ID,
              cancelAtPeriodEnd: false,
              provider: 'none',
              updatedAt: now,
              version: 1,
            }
          : {
              ...coveredCopyFields(copy),
              trialStartedAt: now,
              trialEndsAt: now,
              provider: 'none',
              coveredBy: { companyId: sponsor.companyId, companyName: sponsor.company.name },
              updatedAt: now,
              version: 1,
            },
      ),
    };

    // D-177 slice 5: a deleted account's token stays valid for up to an hour. With no profile
    // this call would create one: check the account still exists first (one Auth read, only
    // here; reads before writes, so nothing is written on a refusal).
    if (snapshot.user === undefined && !(await deps.accountExists(auth.uid))) {
      throw new AppError('UNAUTHENTICATED', 'account_deleted');
    }

    const context = contextForNewCompany(auth.uid, companyId, displayName);
    createCompanyDocs(tx, context, docs);
    const mirrors = { email, emailVerified: true };
    if (snapshot.user === undefined) {
      recordCompanyCreated(tx, auth.uid, {
        kind: 'create',
        profile: userDocSchema.parse({
          ...mirrors,
          displayName,
          companiesCreatedCount: 1,
          createdAt: now,
          updatedAt: now,
        }),
      });
    } else {
      recordCompanyCreated(tx, auth.uid, {
        kind: 'update',
        fields: userDocSchema
          .pick({ email: true, emailVerified: true, companiesCreatedCount: true, updatedAt: true })
          .parse({ ...mirrors, companiesCreatedCount: count + 1, updatedAt: now }),
      });
    }
    if (sponsor === null) {
      recordTrialClaims(tx, claimIds, snapshot.claims, now);
    } else {
      // D-200: the sponsor's free place is taken in the same transaction.
      tx.update(subscriptionRefFor(sponsor.companyId), {
        covers: [...(sponsor.subscription.covers ?? []), { companyId, companyName: company.name }],
        updatedAt: now,
        version: sponsor.subscription.version + 1,
      });
      writeJobAudit(tx, sponsor.companyId, 'system', {
        action: 'billing.company_included',
        summary: 'A company was included in Premium',
        targetType: 'company',
        targetId: companyId,
        metadata: { companyName: company.name, byName: displayName },
        requestId: input.requestId,
      });
    }
    consumeCounter(tx, creations, maxCreations);
    deps.writeAudit(tx, context, {
      action: 'company.created',
      summary: 'Created the company',
      targetType: 'company',
      targetId: companyId,
      metadata:
        sponsor === null
          ? { planId: TRIAL_PLAN_ID, trialDays, trial: repeat ? 'repeat' : 'first' }
          : {
              planId: PREMIUM_PLAN_ID,
              trialDays: 0,
              trial: 'included',
              includedIn: sponsor.company.name,
            },
      requestId: input.requestId,
    });
    return { companyId, created: true };
  });
}
