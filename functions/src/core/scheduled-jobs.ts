/**
 * The scheduled functions src/index.ts exports besides the callables (D-069). Each runs as a
 * trusted job with no caller; the schedule is fixed here so a test can pin it.
 */
export const SCHEDULED_JOBS = {
  sweepTrials: { schedule: '5 * * * *', timeZone: 'UTC', retryCount: 0 },
} as const;
