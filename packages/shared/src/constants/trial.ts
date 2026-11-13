/**
 * The free trial's length (owner, D-178 follow-up: one month, 30 days). The one number in code;
 * each project carries it as `platformConfig.trialDays`, seeded from scripts/seed/config.json,
 * which a test pins to it, and `createCompany` reads it there (D-036). Only new companies get it:
 * a company's `trialEndsAt` is fixed when it is created and never rewritten.
 */
export const TRIAL_DAYS = 30;

/**
 * How long a trial claim (D-057) is kept after the person's last trial (D-188): 3 calendar years,
 * then Firestore's TTL policy on `trialClaims.expiresAt` deletes it. The Privacy policy says so.
 */
export const TRIAL_CLAIM_RETENTION_YEARS = 3;

/**
 * When a claim last used at `lastClaimedAtMs` expires: the same UTC date and time, 3 years on
 * (29 February moves to 1 March). `scripts/operator/backfill-trial-claims.mjs` does the same
 * arithmetic for claims written before D-188.
 */
export function trialClaimExpiresAtMs(lastClaimedAtMs: number): number {
  const at = new Date(lastClaimedAtMs);
  at.setUTCFullYear(at.getUTCFullYear() + TRIAL_CLAIM_RETENTION_YEARS);
  return at.getTime();
}

/** Whole days left until `trialEndsAtMs` (rounded up, never below 0): "12 days left". */
export function trialDaysLeft(trialEndsAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((trialEndsAtMs - nowMs) / 86_400_000));
}
