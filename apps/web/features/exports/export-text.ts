import { EXPORT_HISTORY_MAX_ROWS } from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';

const count = (n: number) => n.toLocaleString('en-US');

/** What the export says (D-173): items and stock history only, in plain words. */
export const EXPORT_TEXT = {
  /** The Items header's button. */
  link: 'Export',
  /** The blocked screen's button, and the dialog's title. */
  title: 'Export to Excel',
  legend: 'What to include',
  itemsOnly: 'Current items',
  withHistory: 'Current items and stock history',
  period: 'Period',
  historyNote:
    'Stock history goes in a second sheet. To bring items back in with Import, export current items only.',
  archived: 'Include archived items',
  costs: 'Unit costs are included.',
  cancel: 'Cancel',
  confirm: 'Export',
  busy: 'Preparing your file… A long history can take up to a minute.',
  saved: (fileName: string) => `Saved ${fileName}.`,
} as const;

export const EXPORT_MESSAGES = {
  tooManyChanges: (changes: number) =>
    `That period has ${count(changes)} stock changes. A file holds up to ${count(EXPORT_HISTORY_MAX_ROWS)}. Choose a shorter period.`,
  tooManyFallback: `That period has more than ${count(EXPORT_HISTORY_MAX_ROWS)} stock changes. Choose a shorter period.`,
  tooLarge: 'That file would be over 10 MB. Choose a shorter period, or export current items only.',
  timeout: 'That took too long. Choose a shorter period and try again.',
  managersOnly: 'Only managers can export.',
} as const;

/** Why an export failed, in words; never the code. */
export function exportMessage(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'EXPORT_HISTORY_TOO_LARGE': {
      const rows = (error as { details?: { historyRows?: unknown } } | null)?.details?.historyRows;
      return typeof rows === 'number' &&
        Number.isSafeInteger(rows) &&
        rows > EXPORT_HISTORY_MAX_ROWS
        ? EXPORT_MESSAGES.tooManyChanges(rows)
        : EXPORT_MESSAGES.tooManyFallback;
    }
    case 'EXPORT_TOO_LARGE':
      return EXPORT_MESSAGES.tooLarge;
    case 'EXPORT_TIMEOUT':
      return EXPORT_MESSAGES.timeout;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'PERMISSION_DENIED':
      return EXPORT_MESSAGES.managersOnly;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
