import { addDays, addMonths, zonedDayKey, zonedDayStart } from '../time/zoned';

/** The most stock changes one file holds (D-173); a longer period is refused, never cut. */
export const EXPORT_HISTORY_MAX_ROWS = 70_000;
/** The largest file exportData returns in its answer (D-173): base64 makes it about 13.4 MB. */
export const EXPORT_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Reading and building must finish within this, inside the function's 300 s (D-173). */
export const EXPORT_BUILD_BUDGET_MS = 240_000;
/** How long the web app waits for the answer: the function's own timeout. */
export const EXPORT_CALL_TIMEOUT_MS = 300_000;

/** What the dialog offers (D-173): current items only, or with the stock history of a period. */
export const EXPORT_HISTORY_CHOICES = ['none', '30d', '3m', '12m', 'all'] as const;
export type ExportHistoryChoice = (typeof EXPORT_HISTORY_CHOICES)[number];
export type ExportHistoryPeriod = Exclude<ExportHistoryChoice, 'none'>;
/** The period the dialog starts with when history is chosen (owner, D-173). */
export const EXPORT_DEFAULT_PERIOD: ExportHistoryPeriod = '12m';

export const EXPORT_PERIOD_LABELS: Readonly<Record<ExportHistoryPeriod, string>> = Object.freeze({
  '30d': 'Last 30 days',
  '3m': 'Last 3 months',
  '12m': 'Last 12 months',
  all: 'All time',
});

/**
 * The instant a period begins, in the company's zone: the start of the same calendar day 30 days,
 * 3 months or 12 months before today; `null` for all time. The history runs from there to now.
 */
export function historyStartMs(
  period: ExportHistoryPeriod,
  nowMs: number,
  timeZone: string,
): number | null {
  const today = zonedDayKey(nowMs, timeZone);
  switch (period) {
    case '30d':
      return zonedDayStart(addDays(today, -30), timeZone);
    case '3m':
      return zonedDayStart(addMonths(today, -3), timeZone);
    case '12m':
      return zonedDayStart(addMonths(today, -12), timeZone);
    case 'all':
      return null;
  }
}
