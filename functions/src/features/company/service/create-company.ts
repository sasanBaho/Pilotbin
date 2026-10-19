import {
  companyDocSchema,
  DEFAULT_COMPANY_SETTINGS,
  displayNameSchema,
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

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { AuthContext } from '../../../core/callable';
import { contextForNewCompany } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { createCompanyDocs, readForCreation, recordCompanyCreated } from '../repo/company-repo';
import { deriveCompanyId } from './company-id';

const HOUR_MS = 60 * 60 * 1000;

export interface CreateCompanyDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: CreateCompanyDeps = { clock: systemClock, writeAudit };

/**
 * Creates a company and its trial in ONE transaction (FR-AUTH-03, D-034–D-036): the company,
 * the founding manager's member doc, the membership mirror, billing/subscription, the caller's
 * profile (created if missing) with its companiesCreatedCount, and the audit entry. Either all
 * of them are committed or none.
 *
 * Idempotent: the ID is derived from uid|requestId, so a retry (or a concurrent duplicate) finds
 * the existing company and returns `created: false` without writing. The per-user cap and the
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

  return db().runTransaction(async (tx) => {
    const snapshot = await readForCreation(tx, contextForNewCompany(auth.uid, companyId, ''));
    if (snapshot.companyExists) {
      // Unreachable unless SHA-256 collides; never hand someone else's company to the caller.
      if (snapshot.companyCreatedBy !== auth.uid) throw new AppError('INTERNAL', 'id_collision');
      return { companyId, created: false };
    }

    const count = snapshot.user === undefined ? 0 : snapshot.user.companiesCreatedCount;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new AppError('INTERNAL', 'invalid_company_counter');
    }
    if (count >= snapshot.config.maxCompaniesPerUser) throw new AppError('COMPANY_LIMIT_REACHED');

    const storedName = displayNameSchema.safeParse(snapshot.user?.displayName);
    const displayName = storedName.success ? storedName.data : initialDisplayName(auth.name, email);
    const now = Timestamp.fromDate(deps.clock.now());
    // D-036: exactly trialDays × 24 h after creation, from config.
    const trialEndsAt = Timestamp.fromMillis(
      now.toMillis() + snapshot.config.trialDays * 24 * HOUR_MS,
    );

    const company = companyDocSchema.parse({
      name: input.name,
      timezone: input.timezone,
      status: 'active',
      planId: TRIAL_PLAN_ID,
      accessMode: 'full',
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
      subscription: subscriptionDocSchema.parse({
        status: 'trialing',
        trialStartedAt: now,
        trialEndsAt,
        planId: TRIAL_PLAN_ID,
        cancelAtPeriodEnd: false,
        provider: 'none',
        updatedAt: now,
        version: 1,
      }),
    };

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
    deps.writeAudit(tx, context, {
      action: 'company.created',
      summary: 'Created the company',
      targetType: 'company',
      targetId: companyId,
      metadata: { planId: TRIAL_PLAN_ID, trialDays: snapshot.config.trialDays },
      requestId: input.requestId,
    });
    return { companyId, created: true };
  });
}
