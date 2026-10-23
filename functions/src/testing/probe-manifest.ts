import type { OperationManifest } from '../core/operation-manifest';

/**
 * TEST-ONLY operations (D-032, D-047). They exist so the emulator suite can drive
 * `withCompanyContext` and the audit writer over the real callable protocol before any product
 * operation is company-scoped. They are built from `probe-entry.ts` into tests/probe-functions,
 * never from src/index.ts, and a test proves the production bundle does not contain them.
 */
export const PROBE_MANIFEST = {
  /** Any active member (employee or manager). Echoes the verified context. */
  probeMemberRead: {
    operationClass: 'read',
    auth: 'required',
    company: { capability: 'view_inventory' },
  },
  /**
   * Manager only. Its payload carries a `role` field (the *target* role, as a future
   * updateMemberRole will), which must never be mistaken for the caller's role. Writes one
   * audit entry.
   */
  probeManagerWrite: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /**
   * Runs the real createCompany service with an audit writer that throws after every other
   * document of the transaction has been queued, to prove a failure midway leaves nothing.
   */
  probeCreateCompanyFault: { operationClass: 'account', auth: 'required' },
  /**
   * Manager only. Reads the company's effective plan limits in a transaction and writes one audit
   * entry only if `current + 1` is within the requested limit (D-061), until a product operation
   * (inviteMember, slice 3) uses plan limits.
   */
  probePlanLimit: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /**
   * Manager only. Consumes one unit of the company's daily invite quota (D-066) in a transaction,
   * keyed on the verified company, and writes one audit entry — a stand-in for inviteMember.
   */
  probeCompanyQuota: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /**
   * Runs the real sweepTrials service once (D-069) with the real collection-group query, so the
   * emulator suite can drive it on demand: the Functions emulator does not fire schedules. Any
   * signed-in user; the probe never exists outside the emulator.
   */
  probeSweepTrials: { operationClass: 'account', auth: 'required' },
  /**
   * Runs the real integrityCheck service once (D-092) with the real Firestore reads and no wait
   * before the second look, and returns the confirmed mismatches, so the emulator suite can test
   * the queries (the Functions emulator does not fire schedules). Any signed-in user.
   */
  probeIntegrityCheck: { operationClass: 'account', auth: 'required' },
} as const satisfies OperationManifest;

/** Appears in every probe response and so in the probe bundle; the exclusion test looks for it. */
export const PROBE_MARKER = 'pilotbin-test-probe:do-not-deploy';
