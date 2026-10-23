/**
 * The scheduled functions src/index.ts exports besides the callables (D-069). Each runs as a
 * trusted job with no caller; the schedule is fixed here so a test can pin it.
 */
export const SCHEDULED_JOBS = {
  sweepTrials: { schedule: '5 * * * *', timeZone: 'UTC', retryCount: 0 },
  /** Daily at 03:15 UTC (D-092); report-only. */
  integrityCheck: { schedule: '15 3 * * *', timeZone: 'UTC', retryCount: 0 },
} as const;
