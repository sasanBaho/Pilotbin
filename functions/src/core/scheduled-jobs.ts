/**
 * The scheduled functions src/index.ts exports besides the callables (D-069). Each runs as a
 * trusted job with no caller; the schedule is fixed here so a test can pin it.
 */
export const SCHEDULED_JOBS = {
  sweepTrials: { schedule: '5 * * * *', timeZone: 'UTC', retryCount: 0 },
  /**
   * Twice a day, 12 hours apart, at 03:15 and 15:15 in Toronto (D-175, replacing D-092's daily
   * 03:15 UTC); report-only. Both times are clear of the 02:00–03:00 daylight-saving change, so
   * neither is skipped or run twice when the clocks change.
   */
  integrityCheck: { schedule: '15 3,15 * * *', timeZone: 'America/Toronto', retryCount: 0 },
  /** The email dispatcher (D-180 §5): every 5 minutes, no retries (the next run is the retry). */
  dispatchNotifications: { schedule: '*/5 * * * *', timeZone: 'UTC', retryCount: 0 },
} as const;
