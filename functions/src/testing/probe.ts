import {
  referenceNameSchema,
  nameKey,
  categoryDocSchema,
  autoIdSchema,
  companyIdSchema,
  createCompanyInputSchema,
  MEMBER_ROLES,
  PLAN_LIMIT_KEYS,
  systemClock,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';

import { db } from '../core/admin';
import { writeAudit } from '../core/audit';
import { createCallableDefiner } from '../core/callable';
import { reverifyInTransaction } from '../core/company-context';
import { AppError } from '../core/errors';
import { assertWithinLimit, readPlanLimitsInTransaction } from '../core/plan-limits';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../core/rate-limit';
import { companyCollection } from '../core/repo';
import { TRIAL_CLAIM_HMAC_KEY, trialClaimKey } from '../core/secrets';
import { reserveUnique } from '../core/uniqueness';
import { createCompany } from '../features/company/service/create-company';
import { findOverdue, sweepTrials } from '../features/trials/service/sweep-trials';
import { PROBE_MANIFEST, PROBE_MARKER } from './probe-manifest';

/**
 * Second line of defence behind the bundle exclusion (D-032): even if this code were somehow
 * deployed, it refuses to load anywhere but the emulator with a demo- project.
 */
export function assertProbeRuntime(env: NodeJS.ProcessEnv = process.env): void {
  const project = env['GCLOUD_PROJECT'] ?? '';
  if (env['FUNCTIONS_EMULATOR'] !== 'true' || !project.startsWith('demo-')) {
    throw new Error('The test probe only runs in the Functions emulator with a demo- project');
  }
}

assertProbeRuntime();

/**
 * Probe operations carry real classes (read, write) but their tenant fixtures have no
 * subscription, so the entitlement step is a no-op here. Entitlement is NOT exercised by the
 * probe; the resolver (D-059) is tested through updateCompany and its own unit tests.
 */
const defineProbe = createCallableDefiner(PROBE_MANIFEST, { check: () => Promise.resolve() });

export const probeMemberRead = defineProbe({
  name: 'probeMemberRead',
  input: z.strictObject({ companyId: companyIdSchema }),
  handler: ({ company }) => ({
    probe: PROBE_MARKER,
    companyId: company.companyId,
    role: company.role,
  }),
});

export const probeManagerWrite = defineProbe({
  name: 'probeManagerWrite',
  input: z.strictObject({ companyId: companyIdSchema, role: z.enum(MEMBER_ROLES) }),
  handler: async ({ input, company, requestId }) => {
    const auditId = await db().runTransaction(async (tx) => {
      await reverifyInTransaction(tx, company);
      return writeAudit(tx, company, {
        action: 'probe.write',
        summary: 'Test probe write',
        targetType: 'member',
        metadata: { targetRole: input.role },
        requestId,
      }).id;
    });
    return { probe: PROBE_MARKER, companyId: company.companyId, role: company.role, auditId };
  },
});

export const probeCreateCompanyFault = defineProbe({
  name: 'probeCreateCompanyFault',
  input: createCompanyInputSchema,
  handler: ({ auth, input }) =>
    createCompany(auth, input, {
      clock: systemClock,
      writeAudit: () => {
        throw new Error('Injected failure after the company documents were queued');
      },
      trialClaimKey,
    }),
  secrets: [TRIAL_CLAIM_HMAC_KEY],
});

export const probePlanLimit = defineProbe({
  name: 'probePlanLimit',
  input: z.strictObject({
    companyId: companyIdSchema,
    key: z.enum(PLAN_LIMIT_KEYS),
    current: z.number().int().min(0),
  }),
  handler: async ({ input, company, requestId }) => {
    const limit = await db().runTransaction(async (tx) => {
      await reverifyInTransaction(tx, company);
      const limits = await readPlanLimitsInTransaction(tx, company);
      assertWithinLimit(limits, input.key, input.current);
      writeAudit(tx, company, {
        action: 'probe.limit_checked',
        summary: 'Test probe limit check',
        metadata: { key: input.key, limit: limits[input.key] },
        requestId,
      });
      return limits[input.key];
    });
    return { probe: PROBE_MARKER, companyId: company.companyId, role: company.role, limit };
  },
});

export const probeCompanyQuota = defineProbe({
  name: 'probeCompanyQuota',
  input: z.strictObject({ companyId: companyIdSchema }),
  handler: async ({ company, requestId }) => {
    const count = await db().runTransaction(async (tx) => {
      await reverifyInTransaction(tx, company);
      const limits = await readRateLimitsInTransaction(tx);
      // Keyed on the verified company from the context, never on the input.
      const quota = await readCounter(
        tx,
        'invitesPerDayPerCompany',
        company.companyId,
        systemClock.now().getTime(),
      );
      consumeCounter(tx, quota, limits.invitesPerDayPerCompany);
      writeAudit(tx, company, {
        action: 'probe.quota_used',
        summary: 'Test probe quota use',
        metadata: { count: quota.count + 1 },
        requestId,
      });
      return quota.count + 1;
    });
    return { probe: PROBE_MARKER, companyId: company.companyId, role: company.role, count };
  },
});

export const probeSweepTrials = defineProbe({
  name: 'probeSweepTrials',
  input: z.strictObject({
    pageSize: z.number().int().min(1).max(500).optional(),
    maxPerRun: z.number().int().min(1).max(5000).optional(),
  }),
  handler: async ({ input }) => ({
    probe: PROBE_MARKER,
    ...(await sweepTrials(
      {
        ...(input.pageSize === undefined ? {} : { pageSize: input.pageSize }),
        ...(input.maxPerRun === undefined ? {} : { maxPerRun: input.maxPerRun }),
      },
      { clock: systemClock, firestore: db, findOverdue, onFailure: () => undefined },
    )),
  }),
});

export const probeNameClaim = defineProbe({
  name: 'probeNameClaim',
  input: z.strictObject({
    companyId: companyIdSchema,
    name: referenceNameSchema,
    /** An existing category of the company to rename; omitted to create one. */
    categoryId: autoIdSchema.optional(),
  }),
  handler: async ({ input, company }) => {
    const categoryId = await db().runTransaction(async (tx) => {
      await reverifyInTransaction(tx, company);
      const categories = companyCollection(company, 'categories');
      const ref =
        input.categoryId === undefined ? categories.doc() : categories.doc(input.categoryId);
      const snapshot = input.categoryId === undefined ? null : await tx.get(ref);
      if (snapshot !== null && !snapshot.exists) throw new AppError('INVALID_INPUT');
      const current = snapshot === null ? null : categoryDocSchema.parse(snapshot.data());
      const commit = await reserveUnique(tx, company, {
        kind: 'category',
        refId: ref.id,
        previous: current?.name ?? null,
        next: input.name,
      });
      commit();
      const now = Timestamp.now();
      const doc = categoryDocSchema.parse({
        name: input.name,
        nameLower: nameKey(input.name),
        status: current?.status ?? 'active',
        createdAt: current?.createdAt ?? now,
        createdBy: current?.createdBy ?? company.uid,
        updatedAt: now,
        version: (current?.version ?? 0) + 1,
      });
      tx.set(ref, doc);
      return ref.id;
    });
    return { probe: PROBE_MARKER, companyId: company.companyId, role: company.role, categoryId };
  },
});
