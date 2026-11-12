/**
 * The free trial's length (owner, D-178 follow-up: one month, 30 days). The one number in code;
 * each project carries it as `platformConfig.trialDays`, seeded from scripts/seed/config.json,
 * which a test pins to it, and `createCompany` reads it there (D-036). Only new companies get it:
 * a company's `trialEndsAt` is fixed when it is created and never rewritten.
 */
export const TRIAL_DAYS = 30;

/** Whole days left until `trialEndsAtMs` (rounded up, never below 0): "12 days left". */
export function trialDaysLeft(trialEndsAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((trialEndsAtMs - nowMs) / 86_400_000));
}
