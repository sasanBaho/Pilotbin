import type { AccessMode, SubscriptionStatus } from '../schemas/documents';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The trial banner (D-065): shown from `bannerDays` before `trialEndsAt` while trialing, and
 * always while the company is read-only. Never in a blocked company (it shows its own screen).
 */
export function showTrialBanner(
  state: { accessMode: AccessMode; status: SubscriptionStatus; trialEndsAtMs: number },
  nowMs: number,
  bannerDays: number,
): boolean {
  if (state.accessMode === 'read_only') return true;
  if (state.accessMode !== 'full' || state.status !== 'trialing') return false;
  return state.trialEndsAtMs - nowMs <= bannerDays * DAY_MS;
}
