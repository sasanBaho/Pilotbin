import { z } from 'zod';

import { timestampSchema, uidSchema } from '../schemas/common';
import { COMPANY_ID_PATTERN } from '../schemas/ids';

/**
 * Rate limits (D-062, D-066): fixed windows aligned to UTC epoch time. The limit values live in
 * platformConfig.rateLimits; the window sizes and whom each limit counts are fixed here.
 */
export const RATE_LIMITS = {
  /** Every authenticated call by a user, all callables together (reads included). */
  writesPerMinutePerUser: { windowMs: 60_000, subject: 'user' },
  /** Companies actually created by a user (retries of the same requestId don't count). */
  companyCreationsPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /** Invitations actually created for a company (counted after the membership check). */
  invitesPerDayPerCompany: { windowMs: 86_400_000, subject: 'company' },
  /** Photo uploads a user starts (createUploadIntent; retries of the same requestId don't count, D-094). */
  photoUploadsPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /**
   * Restock (D-125): one per callable, each per user per hour. Each call that writes writes an
   * event (Phase 9's notifications), so these bound what one person can make managers receive.
   * Retries of the same requestId and refused calls don't count.
   */
  reportLowStockPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  sendFollowUpPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  cancelPurchaseRequestPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  rejectPurchaseRequestPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  markOrderedPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  updateExpectedArrivalPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  receiveItemPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /**
   * Import (D-133 §10, D-143): one per callable, each per user per hour. Retries of the same
   * requestId and refused calls don't count.
   */
  createImportJobPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  runPreviewPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  commitImportPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  downloadImportReportPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /**
   * Export (D-173): files built per user per hour. Counted once the export passes its access
   * check, before anything is read; a history period over the cap is refused before that.
   */
  exportsPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /** Billing (D-178): Checkout and portal sessions a manager opens, per hour. */
  billingSessionsPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /**
   * Email alerts (D-180): sends per recipient, per company and project-wide per UTC day. Their
   * maximums are platformConfig.notifications' caps, not rateLimits values.
   */
  alertEmailsPerDayPerUser: { windowMs: 86_400_000, subject: 'user' },
  alertEmailsPerDayPerCompany: { windowMs: 86_400_000, subject: 'company' },
  alertEmailsPerDayGlobal: { windowMs: 86_400_000, subject: 'global' },
  /**
   * Texts (D-180 §12): alerts per recipient per UTC day, per company per 30-day window (about a
   * month; the cost guard), and project-wide per day. The sends stop, not the alerts' emails.
   */
  smsAlertsPerDayPerUser: { windowMs: 86_400_000, subject: 'user' },
  smsAlertsPer30DaysPerCompany: { windowMs: 2_592_000_000, subject: 'company' },
  smsAlertsPerDayGlobal: { windowMs: 86_400_000, subject: 'global' },
  /** Verification codes: per person per hour, and per number per day (a keyed hash of it). */
  smsVerificationsPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  smsVerificationsPerDayPerPhone: { windowMs: 86_400_000, subject: 'phone' },
  /** The unsubscribe link (D-180 §8): per person in the token, after it checks out. */
  unsubscribesPerHourPerUser: { windowMs: 3_600_000, subject: 'user' },
  /**
   * The marketing site's forms (docs/design/marketing-site.md §4): per IP address, kept only as a
   * salted hash, and a ceiling for the whole project; both forms share them.
   */
  siteFormsPerHourPerIp: { windowMs: 3_600_000, subject: 'ip' },
  siteFormsPerDayGlobal: { windowMs: 86_400_000, subject: 'global' },
} as const satisfies Record<
  string,
  { windowMs: number; subject: 'user' | 'company' | 'ip' | 'phone' | 'global' }
>;

export type RateLimitName = keyof typeof RATE_LIMITS;
export const RATE_LIMIT_NAMES = Object.keys(RATE_LIMITS) as RateLimitName[];

/** Counter documents expire (Firestore TTL) this long after their window ends. */
export const RATE_LIMIT_TTL_GRACE_MS = 86_400_000;

/** Index of the window containing `nowMs` (windows start at multiples of windowMs since epoch). */
export function windowIndex(nowMs: number, windowMs: number): number {
  return Math.floor(nowMs / windowMs);
}

/** Whole seconds until the current window ends; at least 1. */
export function retryAfterSeconds(nowMs: number, windowMs: number): number {
  const end = (windowIndex(nowMs, windowMs) + 1) * windowMs;
  return Math.max(1, Math.ceil((end - nowMs) / 1000));
}

/**
 * The subject a counter is kept for: only a verified uid (`u:`), a verified company ID (`c:`), a
 * salted SHA-256 of an IP address (`i:`, 64 hex: never the address itself), a keyed hash of a
 * phone number (`p:`, 64 hex, D-180 §12), or the whole project (`g:all`); never anything the
 * caller sent. Every format is validated, so none can change the shape of the document ID.
 */
export function rateLimitSubject(
  kind: 'user' | 'company' | 'ip' | 'phone' | 'global',
  id: string,
): string {
  if (kind === 'user' && uidSchema.safeParse(id).success) return `u:${id}`;
  if (kind === 'company' && COMPANY_ID_PATTERN.test(id)) return `c:${id}`;
  if (kind === 'ip' && /^[0-9a-f]{64}$/.test(id)) return `i:${id}`;
  if (kind === 'phone' && /^[0-9a-f]{64}$/.test(id)) return `p:${id}`;
  if (kind === 'global' && id === 'all') return 'g:all';
  throw new Error('Invalid rate-limit subject');
}

/** rateLimits/{counterId}: `{limit}:{subject}:{windowIndex}`. */
export function rateLimitCounterId(limit: RateLimitName, subject: string, index: number): string {
  return `${limit}:${subject}:${String(index)}`;
}

export const RATE_LIMIT_COUNTER_ID_PATTERN =
  /^[a-zA-Z0-9]+:(u:[A-Za-z0-9_-]{1,128}|c:[0-9a-f]{32}|[ip]:[0-9a-f]{64}|g:all):[0-9]{1,15}$/;

/** rateLimits/{counterId} — server-only (D-066). */
export const rateLimitCounterDocSchema = z.strictObject({
  limit: z.enum(RATE_LIMIT_NAMES as [RateLimitName, ...RateLimitName[]]),
  subject: z.string().regex(/^(u:[A-Za-z0-9_-]{1,128}|c:[0-9a-f]{32}|[ip]:[0-9a-f]{64}|g:all)$/),
  windowStart: timestampSchema,
  count: z.number().int().min(0),
  expiresAt: timestampSchema,
});
export type RateLimitCounterDoc = z.infer<typeof rateLimitCounterDocSchema>;
