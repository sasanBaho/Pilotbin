export interface RateLimitKey {
  operation: string;
  uid: string | null;
  /** The company ID the caller claims, before membership is checked (SECURITY §3.1 step 3). */
  companyId?: string;
}

/** Throws AppError('RATE_LIMITED') when the caller is over the limit. */
export interface RateLimiter {
  check(key: RateLimitKey): Promise<void>;
}

/**
 * Phase 1 stub (D-037): allows everything. Real per-uid/per-company limits replace it in
 * Phase 2; the pre-launch checklist requires that.
 */
export const allowAllRateLimiter: RateLimiter = {
  check: () => Promise.resolve(),
};
