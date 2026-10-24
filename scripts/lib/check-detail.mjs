// FAIL details for the cloud checks (members, D-067; trials, D-069; items, D-081): a closed
// allowlist. A detail is a callable error code, a named count, or a fixed label; anything else
// (message text, tokens, IDs, emails, links) becomes `unlisted`. The script builds details only
// with these functions, and failLine() checks again at print time.
// tests/integration/cloud-check-guards.test.ts keeps ERROR_CODES equal to
// packages/shared/src/errors/codes.ts.

/** The callables' machine codes (the `message` of a callable error). */
export const ERROR_CODES = Object.freeze([
  'UNAUTHENTICATED',
  'INVALID_INPUT',
  'PERMISSION_DENIED',
  'EMAIL_REQUIRED',
  'EMAIL_NOT_VERIFIED',
  'COMPANY_LIMIT_REACHED',
  'RATE_LIMITED',
  'ENTITLEMENT_READ_ONLY',
  'ENTITLEMENT_BLOCKED',
  'PLAN_LIMIT_EXCEEDED',
  'INVITE_INVALID',
  'INVITE_EMAIL_MISMATCH',
  'MEMBER_EXISTS',
  'MEMBER_NOT_FOUND',
  'LAST_MANAGER',
  'RECENT_SIGN_IN_REQUIRED',
  'STALE_VERSION',
  'NAME_TAKEN',
  'NAME_TAKEN_ARCHIVED',
  'SKU_TAKEN',
  'SKU_TAKEN_ARCHIVED',
  'ENTRY_NOT_FOUND',
  'ENTRY_LIMIT_REACHED',
  'FIELD_LIMIT_REACHED',
  'ENTRY_ARCHIVED',
  'UNIT_LIMIT_REACHED',
  'UNIT_CHANGE_NEEDS_CONFIRMATION',
  'ITEM_ARCHIVED',
  'STOCK_LEVELS_MANAGERS_ONLY',
  'NEGATIVE_STOCK_NOT_ALLOWED',
  'QUANTITY_CHANGED',
  'MOVEMENT_NOT_CORRECTABLE',
  'ALREADY_CORRECTED',
  'PHOTO_INVALID',
  'UPLOAD_EXPIRED',
  'INTERNAL',
]);

/** What a count may describe. Values are integers 0–9999. */
export const COUNT_NAMES = Object.freeze([
  'httpStatus',
  'managers',
  'wins',
  'round',
  'auditEntries',
  'documents',
  'logEntries',
  'events',
  'operatorEntries',
  // Items check (D-081).
  'items',
  'itemCount',
  'movements',
  // Stock race (D-083).
  'quantity',
  // The integrity run (D-092).
  'failed',
]);

/** Fixed labels for failures that are neither a code nor a count. */
export const FIXED_LABELS = Object.freeze([
  'exception',
  'not-run',
  'unexpected-result',
  'no-company-id',
  'usage-mismatch',
  'joined-not-true',
  'joined-not-false',
  'wrong-role',
  'wrong-actions',
  'metadata-keys',
  'loser-code',
  'member-not-active',
  'hash-mismatch',
  'token-in-firestore',
  'token-in-logs',
  // Trials check (D-069).
  'writes-allowed',
  'scheduler-run',
  'not-expired',
  'hint-mismatch',
  'wrong-audit',
  'wrong-event',
  'no-ending-run-log',
  'no-quiet-run-log',
  'logs-throttled',
  'changed-on-second-run',
  'operator-refused',
  'not-extended',
  'writes-refused',
  'not-noop',
  'not-suspended',
  'not-blocked',
  'not-restored',
  'operator-entry',
  'reason-leaked',
  // Items check (D-081).
  'no-item-id',
  'wrong-item',
  'wrong-results',
  'index-building',
  'index-missing',
  'no-movement',
  'movement-changed',
  'reads-allowed',
  // Stock race (D-083).
  'chain-broken',
  // The movement note (D-086).
  'note-missing',
  'note-leaked',
  // Corrections (D-091).
  'wrong-correction',
  // Photos (D-094).
  'appcheck-not-enforced',
  'control-refused',
  'photo-not-set',
  'exif-kept',
  'old-url-served',
  'orphan-files',
  'staging-left',
  'second-photo',
  'race-state',
  'version-changed',
  'storage-left',
  // The integrity run (D-092).
  'false-mismatch',
  'drift-not-reported',
  'no-integrity-run-log',
]);

/** What a value outside the allowlist turns into. */
export const UNLISTED = Object.freeze(['unlisted-code', 'unlisted-count', 'unlisted']);

const MAX_COUNT = 9999;

export function codeDetail(code) {
  return typeof code === 'string' && ERROR_CODES.includes(code) ? code : 'unlisted-code';
}

export function countDetail(name, value) {
  return COUNT_NAMES.includes(name) && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT
    ? `${name}=${String(value)}`
    : 'unlisted-count';
}

export function fixedDetail(label) {
  return FIXED_LABELS.includes(label) ? label : 'unlisted';
}

/** The detail of a failed callable response: its error code, else its HTTP status. */
export function responseDetail(res) {
  const code = res?.body?.error?.message;
  if (typeof code === 'string' && ERROR_CODES.includes(code)) return code;
  return countDetail('httpStatus', res?.status);
}

/** True only for a detail these functions can produce. */
export function isAllowedDetail(detail) {
  if (typeof detail !== 'string') return false;
  if (ERROR_CODES.includes(detail) || FIXED_LABELS.includes(detail) || UNLISTED.includes(detail)) {
    return true;
  }
  const count = /^([A-Za-z]+)=(0|[1-9][0-9]{0,3})$/.exec(detail);
  return count !== null && COUNT_NAMES.includes(count[1]);
}

/** `FAIL <check> (<detail>)`; a detail outside the allowlist prints as `unlisted`. */
export function failLine(check, detail) {
  return `FAIL ${check} (${isAllowedDetail(detail) ? detail : 'unlisted'})`;
}
