import {
  companyIdSchema,
  createCompanyInputSchema,
  MEMBER_ROLES,
  systemClock,
} from '@pilotbin/shared';
import { z } from 'zod';

import { db } from '../core/admin';
import { writeAudit } from '../core/audit';
import { createCallableDefiner } from '../core/callable';
import { reverifyInTransaction } from '../core/company-context';
import { createCompany } from '../features/company/service/create-company';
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
 * Probe operations carry the classes real ones will (read, write), so the Phase 1 entitlement
 * step, which only serves `account`, is replaced by one that allows all classes. Entitlement is
 * therefore NOT exercised by the probe; the Phase 2 resolver brings its own tests.
 */
const defineProbe = createCallableDefiner(PROBE_MANIFEST, { supportsClass: () => true });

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
    }),
});
