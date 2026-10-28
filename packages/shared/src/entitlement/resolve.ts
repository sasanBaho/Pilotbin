import type { OperationClass } from '../constants/operations';
import type { AccessMode, CompanyStatus, SubscriptionStatus } from '../schemas/documents';

/** ARCHITECTURE §7.2: how long an `active` subscription stays full after its period end. */
export const DEFAULT_WEBHOOK_TOLERANCE_HOURS = 72;

const HOUR_MS = 60 * 60 * 1000;

/** The subscription fields the resolver needs, as epoch milliseconds. */
export interface EntitlementInput {
  status: SubscriptionStatus;
  trialEndsAtMs: number;
  currentPeriodEndMs?: number | undefined;
  graceEndsAtMs?: number | undefined;
}

/**
 * The access mode of a company (ARCHITECTURE §7.2, D-059). A pure function of the stored
 * subscription and the current time; the `accessMode` field on the company is a display hint
 * only and is never read here. Anything missing that a rule needs resolves to `read_only`
 * (fail closed for writes, data stays readable).
 */
export function resolveAccessMode(
  sub: EntitlementInput,
  nowMs: number,
  webhookToleranceHours: number = DEFAULT_WEBHOOK_TOLERANCE_HOURS,
): AccessMode {
  switch (sub.status) {
    case 'trialing':
      return nowMs < sub.trialEndsAtMs ? 'full' : 'read_only';
    case 'trial_expired':
      return 'read_only';
    case 'active':
      return sub.currentPeriodEndMs !== undefined &&
        nowMs < sub.currentPeriodEndMs + webhookToleranceHours * HOUR_MS
        ? 'full'
        : 'read_only';
    case 'past_due':
      return sub.graceEndsAtMs !== undefined && nowMs < sub.graceEndsAtMs ? 'full' : 'read_only';
    case 'canceled':
      return sub.currentPeriodEndMs !== undefined && nowMs < sub.currentPeriodEndMs
        ? 'full'
        : 'read_only';
    case 'suspended':
      return 'blocked';
  }
}

/** Why a company is read-only (D-120), so the UI says the right cause. */
export const READ_ONLY_REASONS = ['deactivated', 'trial', 'billing'] as const;
export type ReadOnlyReason = (typeof READ_ONLY_REASONS)[number];

export interface CompanyAccess {
  mode: AccessMode;
  /** Set exactly when `mode` is `read_only`. */
  readOnlyReason: ReadOnlyReason | null;
}

/**
 * The access mode of a company from its lifecycle status and its subscription (D-120), still a
 * pure function of stored state and the time. An operator suspension wins (`blocked`); a
 * deactivated company is read-only whatever its subscription says, for the reason
 * `deactivated`; otherwise the subscription decides, and a read-only company says whether the
 * trial or billing is why. Reactivating returns whatever the subscription now gives: a trial that
 * ended meanwhile is read-only for `trial`. `deletion_pending` (Phase 8) is blocked until Phase 8
 * decides otherwise.
 */
export function resolveCompanyAccess(
  companyStatus: CompanyStatus,
  sub: EntitlementInput,
  nowMs: number,
  webhookToleranceHours: number = DEFAULT_WEBHOOK_TOLERANCE_HOURS,
): CompanyAccess {
  const mode = resolveAccessMode(sub, nowMs, webhookToleranceHours);
  if (mode === 'blocked' || companyStatus === 'deletion_pending') {
    return { mode: 'blocked', readOnlyReason: null };
  }
  if (companyStatus === 'deactivated') return { mode: 'read_only', readOnlyReason: 'deactivated' };
  if (mode === 'full') return { mode, readOnlyReason: null };
  const trial = sub.status === 'trialing' || sub.status === 'trial_expired';
  return { mode, readOnlyReason: trial ? 'trial' : 'billing' };
}

/**
 * Which access modes each operation class may run in (ARCHITECTURE §7.3). `export` in `blocked`
 * is additionally manager-only (U-006); that is a role check in the export callable.
 */
export const CLASS_ACCESS: Record<OperationClass, readonly AccessMode[]> = {
  read: ['full', 'read_only'],
  export: ['full', 'read_only', 'blocked'],
  billing: ['full', 'read_only'],
  write: ['full'],
  account: ['full', 'read_only', 'blocked'],
  /** Deactivate, reactivate (D-120): refused while an operator has suspended the company. */
  lifecycle: ['full', 'read_only'],
};

export function classAllowed(operationClass: OperationClass, mode: AccessMode): boolean {
  return CLASS_ACCESS[operationClass].includes(mode);
}
