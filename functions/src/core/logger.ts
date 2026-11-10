import * as logger from 'firebase-functions/logger';

/**
 * Structured log fields. Deliberately narrow: no payloads, emails, tokens, or file contents
 * ever reach logs (SECURITY §13).
 */
export interface LogContext {
  requestId: string;
  operation: string;
  uid: string | null;
  companyId?: string;
  outcome?: string;
  errorCode?: string;
  /** Internal rejection reason (AppError.reason); never sent to the caller. */
  reason?: string;
  /** RATE_LIMITED only: which limit (a fixed name from RATE_LIMITS). */
  limit?: string;
}

export function logInfo(message: string, context: LogContext): void {
  logger.info(message, context);
}

/** Longest scrubbed message we log. */
export const MAX_ERROR_MESSAGE = 200;
/** Raw message prefix we scrub; bounds the regex work on huge messages. */
const MAX_RAW_MESSAGE = 1000;

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_$.]{0,63}$/;
const STRING_CODE = /^[A-Za-z0-9_./-]{1,64}$/;

// Order matters: tokens before paths (base64 may contain '/'), emails before paths.
const SCRUB_RULES: ReadonlyArray<[RegExp, string]> = [
  // JWTs: Firebase ID tokens, App Check tokens.
  [/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*)?/g, '<token>'],
  [/\b(Bearer|Basic)\s+\S+/gi, '$1 <token>'],
  // Anything shaped like an email (a token containing '@').
  [/[^\s@<>()[\]"'`,;]*@[^\s@<>()[\]"'`,;]+/g, '<email>'],
  // Long base64/base64url runs: opaque tokens, keys.
  [/[A-Za-z0-9+/_=.-]{40,}/g, '<token>'],
  // Any slash-separated token: document paths, resource names, URLs.
  [/[^\s"'`,;[\]]*\/[^\s"'`,;[\]]*/g, '<path>'],
];

/** Long ID-like words: Firebase uids, company IDs, auto IDs, UUIDs, hex. */
const ID_LIKE = /[A-Za-z0-9_-]{16,}/g;
function looksLikeId(word: string): boolean {
  return /[0-9]/.test(word) || (/[a-z]/.test(word) && /[A-Z]/.test(word));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces `known` values (the caller's uid, company ID) wherever they appear as a whole word. */
function redactKnown(text: string, known: ReadonlyArray<string | null | undefined>): string {
  let out = text;
  for (const value of known) {
    if (value === null || value === undefined || value === '') continue;
    out = out.replace(
      new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(value)}(?![A-Za-z0-9_-])`, 'g'),
      '<id>',
    );
  }
  return out;
}

function redactIds(text: string): string {
  return text.replace(ID_LIKE, (word) => (looksLikeId(word) ? '<id>' : word));
}

/**
 * Replaces uids, emails, document paths, tokens and long ID-like strings with placeholders and
 * truncates to MAX_ERROR_MESSAGE. `known` values are replaced whatever their shape.
 */
export function scrubMessage(
  raw: string,
  known: ReadonlyArray<string | null | undefined> = [],
): string {
  let text = redactKnown(raw.slice(0, MAX_RAW_MESSAGE).replace(/\p{Cc}+/gu, ' '), known);
  for (const [pattern, placeholder] of SCRUB_RULES) text = text.replace(pattern, placeholder);
  text = redactIds(text).trim();
  return text.length > MAX_ERROR_MESSAGE ? `${text.slice(0, MAX_ERROR_MESSAGE - 1)}…` : text;
}

export interface ErrorFields {
  errorName: string;
  errorCode?: number | string;
  errorMessage?: string;
}

/** The allowlisted, scrubbed fields of a thrown value. Nothing else from it is read. */
export function errorFields(
  error: unknown,
  known: ReadonlyArray<string | null | undefined> = [],
): ErrorFields {
  if (typeof error === 'string')
    return { errorName: 'string', errorMessage: scrubMessage(error, known) };
  if (typeof error !== 'object' || error === null) return { errorName: typeof error };

  const { name, code, message } = error as { name?: unknown; code?: unknown; message?: unknown };
  const fields: ErrorFields = {
    errorName: typeof name === 'string' && ERROR_NAME.test(name) ? name : 'object',
  };
  // gRPC/Firestore status codes are numbers (5 NOT_FOUND, 7 PERMISSION_DENIED); Firebase Admin
  // codes are short strings (auth/user-not-found); one carrying an ID is dropped.
  if (typeof code === 'number' && Number.isInteger(code)) fields.errorCode = code;
  else if (
    typeof code === 'string' &&
    STRING_CODE.test(code) &&
    redactIds(redactKnown(code, known)) === code
  ) {
    fields.errorCode = code;
  }
  if (typeof message === 'string' && message !== '') {
    fields.errorMessage = scrubMessage(message, known);
  }
  return fields;
}

/**
 * Logs an unexpected error: operation, requestId and the allowlisted, scrubbed error fields.
 * Never the request data, the caller's uid or email, tokens or full document paths.
 */
export function logUnexpected(context: LogContext, error: unknown): void {
  logger.error('Unexpected callable error', {
    requestId: context.requestId,
    operation: context.operation,
    ...errorFields(error, [context.uid, context.companyId]),
  });
}

/** What a scheduled job may log: its name and counts, never document contents (D-069). */
export interface JobRunFields {
  expired: number;
  skipped: number;
  malformed: number;
  failed: number;
  moreRemaining: boolean;
}

/** One line per run; the trials cloud check waits for it (runbook §11). */
export function logJobRun(job: string, fields: JobRunFields): void {
  logger.info(job, { job, ...fields });
}

/** A job's failure for one company: the company ID and the scrubbed error fields only. */
export function logJobFailure(job: string, companyId: string | null, error: unknown): void {
  logger.warn(`${job} failed for one company`, {
    job,
    ...(companyId === null ? {} : { companyId }),
    ...errorFields(error),
  });
}

/** The heartbeat's message (D-175): fixed, so a log-based metric can count it. */
export const INTEGRITY_COMPLETED = 'integrityCheck completed';
/** What a mismatch line says drifted: the item's quantity against the sum of its movements. */
export const INTEGRITY_DRIFT_KIND = 'quantity_vs_movements';

/**
 * integrityCheck's heartbeat (D-092, D-175): exactly one INFO line per completed run, counts only.
 * The missed-run alert counts the ones with `failed` = 0.
 */
export function logIntegrityRun(fields: {
  companies: number;
  itemsChecked: number;
  mismatchesFound: number;
  mismatchesConfirmed: number;
  mismatchesNotLogged: number;
  rotation: number;
  failed: number;
}): void {
  logger.info(INTEGRITY_COMPLETED, { job: 'integrityCheck', ...fields });
}

/**
 * A quantity that still doesn't match its movements after the second look (D-092): ERROR, the
 * company and item IDs and what drifted, never a name, a quantity or a note. The log-based alert
 * fires on it. At most MISMATCH_LOG_CAP a run (D-175).
 */
export function logIntegrityMismatch(companyId: string, itemId: string): void {
  logger.error('integrityCheck mismatch', {
    job: 'integrityCheck',
    companyId,
    itemId,
    drift: INTEGRITY_DRIFT_KIND,
  });
}

/** The confirmed mismatches a run found past the cap (D-175): one ERROR line, a count only. */
export function logIntegrityMismatchesOverCap(notLogged: number): void {
  logger.error('integrityCheck mismatches over the cap', {
    job: 'integrityCheck',
    drift: INTEGRITY_DRIFT_KIND,
    notLogged,
  });
}
