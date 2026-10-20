import type { Capability, OperationClass } from '@pilotbin/shared';

export interface OperationSpec {
  operationClass: OperationClass;
  auth: 'public' | 'required';
  /**
   * Company-scoped operations: the wrapper runs `withCompanyContext` for the input's `companyId`
   * and requires this capability from the caller's role in that company (D-047).
   */
  company?: { capability: Capability };
}

export type OperationManifest = Record<string, OperationSpec>;

/**
 * Every callable, its entitlement class (ARCHITECTURE §7.3), whether it needs a signed-in
 * caller, and whether it is company-scoped (D-032, D-047). `defineCallable` reads from here, and
 * a test fails if `src/index.ts` exports a callable that is missing (or lists one that is not
 * exported).
 */
export const OPERATION_MANIFEST = {
  /** Health check proving packages/shared is bundled (Spike A); touches no data. */
  ping: { operationClass: 'account', auth: 'public' },
  /** Creates/refreshes the caller's own users/{uid} (D-033). */
  ensureProfile: { operationClass: 'account', auth: 'required' },
  /** Creates a company with its trial; verified email required (D-034–D-036, D-048). */
  createCompany: { operationClass: 'account', auth: 'required' },
  /** Edits the company profile (name, time zone, phone, address); managers only (D-058). */
  updateCompany: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_settings' },
  },
} as const satisfies OperationManifest;

export type OperationName = keyof typeof OPERATION_MANIFEST;
