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
  'FIELD_IN_USE',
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
  'CONFIRM_LIMIT_REACHED',
  'CONFIRM_TOO_MANY_ITEMS',
  'REQUEST_ALREADY_OPEN',
  'REQUEST_NOT_PENDING',
  'REQUEST_NOT_ORDERED',
  'FOLLOW_UP_TOO_SOON',
  'FOLLOW_UP_LIMIT_REACHED',
  'FOLLOW_UPS_OFF',
  'ITEM_ON_ORDER',
  'ARRIVAL_DATE_INVALID',
  'ARRIVAL_CHANGE_LIMIT_REACHED',
  'RECEIPT_LIMIT_REACHED',
  'DELIVERY_NOT_CORRECTABLE',
  'COST_HISTORY_FULL',
  'IMPORT_FILE_TYPE',
  'IMPORT_FILE_PROTECTED',
  'IMPORT_FILE_UNSAFE',
  'IMPORT_FILE_UNREADABLE',
  'IMPORT_FILE_TOO_LARGE',
  'IMPORT_TOO_MANY_ROWS',
  'IMPORT_TOO_MANY_COLUMNS',
  'IMPORT_IN_PROGRESS',
  'IMPORT_NOT_READY',
  'IMPORT_EXPIRED',
  'IMPORT_MAPPING_INVALID',
  'TEMPLATE_LIMIT_REACHED',
  'SITE_FORMS_OFF',
  'SIGN_UP_CLOSED',
  'EXPORT_HISTORY_TOO_LARGE',
  'EXPORT_TOO_LARGE',
  'EXPORT_TIMEOUT',
  // Billing (D-178) and deactivated companies.
  'BILLING_UNAVAILABLE',
  'ALREADY_SUBSCRIBED',
  'CHECKOUT_IN_PROGRESS',
  'NO_BILLING_ACCOUNT',
  'COMPANY_DEACTIVATED',
  // Texts (D-180 §12).
  'SMS_UNAVAILABLE',
  'SMS_NOT_ON_PLAN',
  'SMS_OPTED_OUT',
  'SMS_CODE_INVALID',
  'SMS_NO_PHONE',
  'SMS_SEND_FAILED',
  'SMS_NOT_CHOSEN',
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
  // Usage (D-101).
  'used',
  'received',
  'counted',
  // Confirm requests (D-093, D-109).
  'remaining',
  // Restock (D-125).
  'followUps',
  // The marketing site's forms (marketing-site.md §8).
  'submissions',
  'messages',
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
  // The order link (D-097).
  'link-not-normalised',
  'link-in-audit',
  // Unit costs (D-136).
  'cost-read-refused',
  'wrong-cost',
  'cost-in-audit',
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
  // Confirm requests (D-093, D-109).
  'items-touched',
  'not-answered',
  'not-cancelled',
  // Who is asked (D-111).
  'wrong-audience',
  // A field only some items have (D-115).
  'field-not-shown',
  'field-shown',
  // Deactivating a company (D-120).
  'not-deactivated',
  'not-reactivated',
  'mirror-mismatch',
  'reason-mismatch',
  'reads-refused',
  // Restock (D-125).
  'not-reported',
  'wrong-pointer',
  'no-available-time',
  'not-counted',
  'not-rejected',
  'not-archived',
  'out-of-order',
  // Restock, slice 2 (D-125).
  'not-ordered',
  'not-received',
  'date-not-changed',
  // Imports (D-143).
  'sheet-not-listed',
  'intent-not-used',
  'source-left',
  'lock-not-freed',
  'wrong-job',
  'not-failed',
  // Import preview and mappings (D-144).
  'not-previewed',
  'template-not-listed',
  // Import commit (D-153).
  'not-committed',
  'row-not-applied',
  'not-changed-meanwhile',
  'history-missing',
  'event-missing',
  // The import's result and the final report (D-159).
  'result-missing',
  'report-not-downloaded',
  // The marketing site's forms (marketing-site.md §8).
  'forms-off',
  'not-stored',
  'stored',
  'wrong-consent',
  'wrong-submissions',
  'wrong-delete-at',
  'new-counter',
  'counter-not-counted',
  'readable',
]);

/** What a value outside the allowlist turns into. */
export const UNLISTED = Object.freeze(['unlisted-code', 'unlisted-count', 'unlisted']);

// Exceptions -------------------------------------------------------------------------------------
//
// An exception in a check prints `exception:<step>:<kind>`: where it happened and what type of
// error it was, both from the closed lists below. Never its message, which can hold a token, an
// ID, an email or a URL; anything not listed prints as `unlisted`.

/**
 * Where an exception happened: each check line (its CHECKS key, in kebab case), the setup
 * sub-steps, the cleanup, and `main` (outside any check).
 */
export const EXCEPTION_STEPS = Object.freeze([
  'main',
  'cleanup',
  // Setup sub-steps (all checks).
  'token-exchange',
  'create-accounts',
  'sign-in',
  'create-company',
  'invite',
  'accept-invite',
  'create-item',
  'create-category',
  'end-trial',
  // Check lines: trials (D-069).
  'setup',
  'read-only',
  'sweep',
  'again',
  'extend',
  'extend-again',
  'suspend',
  'audit',
  // Members (D-067).
  'usage',
  'accept',
  'repeat',
  'demotions',
  'recent',
  'token',
  // Items (D-081).
  'create',
  'sku',
  'lists',
  'shapes',
  'movement',
  'race',
  'count',
  'outsider',
  'forged',
  'members',
  'order-link-create',
  'order-link-unsafe',
  'order-link-employee',
  'stock',
  'correct',
  'history',
  // 'usage' (D-101) is listed above, with the members check's line of the same name.
  'leave',
  'employee-create',
  'confirm-flow',
  'confirm-audience',
  'counted-usage',
  'some-field',
  // Employee switches (D-135).
  'employee-switches',
  // Unit costs and "Reorder up to" (D-136).
  'unit-cost',
  'reorder-target',
  'see-item-costs',
  'leftovers',
  'integrity',
  // Photos (D-094).
  'upload-app-check',
  'read-app-check',
  'token-url',
  'manager',
  'employee',
  'refusals',
  'archived',
  // Deactivating a company (D-120); 'read-only', 'repeat' and 'employee' are listed above.
  'deactivate',
  'writes',
  'reactivate',
  // Restock (D-125); 'history' is listed above.
  'report',
  'duplicate',
  'too-soon',
  'follow-up',
  'untouched',
  'reject',
  'archive',
  'queries',
  // Restock, slice 2 (D-125); 'again' is listed above.
  'employee-order',
  'order',
  'arrival',
  'on-order',
  'partial',
  'no-correct',
  'complete',
  'overdue',
  'cancel-order',
  // Imports (D-143); 'setup' and 'employee' are listed above.
  'parse',
  'second',
  'cancel',
  'bomb',
  // Import preview and mappings (D-144).
  'preview',
  'templates',
  // Import commit (D-153).
  'commit',
  'commit-items',
  'commit-preview',
  'commit-wait',
  'commit-result',
  // Import commit, new items under add and ignore (D-166).
  'commit-add',
  'commit-ignore',
  'save-template',
  'list-templates',
  'delete-template',
  // The marketing site's forms (marketing-site.md §8); 'setup' and 'again' are listed above.
  'waitlist',
  'honeypot',
  'malformed',
  'contact',
  'no-app-check',
  'token-reuse',
  'forged-forwarded',
  'rules',
  // The Excel export (D-173); 'setup' and 'employee' are listed above.
  'export-items',
  'export-history',
  'export-largest',
]);

const HTTP_STATUSES = [400, 401, 403, 404, 408, 409, 412, 429, 500, 502, 503, 504];

/**
 * Firebase Auth's own reason codes (Identity Toolkit), for the case the Admin SDK has no name for
 * and reports as `auth/internal-error`: the reason is then read from the error's text, but only a
 * code from this list is ever printed (owner, 2026-10-24).
 */
export const AUTH_SERVER_REASONS = Object.freeze([
  'PASSWORD_DOES_NOT_MEET_REQUIREMENTS',
  'WEAK_PASSWORD',
  'MISSING_PASSWORD',
  'EMAIL_EXISTS',
  'INVALID_EMAIL',
  'QUOTA_EXCEEDED',
  'TOO_MANY_ATTEMPTS_TRY_LATER',
  'CONFIGURATION_NOT_FOUND',
  'OPERATION_NOT_ALLOWED',
  'ADMIN_ONLY_OPERATION',
  'BLOCKING_FUNCTION_ERROR_RESPONSE',
  'PROJECT_NOT_FOUND',
  'INVALID_PROJECT_ID',
  'INSUFFICIENT_PERMISSION',
  'PERMISSION_DENIED',
  'USER_DISABLED',
  'INTERNAL_ERROR',
]);

/** What type of error it was: a code from these libraries, or an error class name. */
export const EXCEPTION_KINDS = Object.freeze([
  // Firebase Admin (auth/…, app/…).
  'auth/email-already-exists',
  'auth/uid-already-exists',
  'auth/invalid-password',
  'auth/invalid-email',
  'auth/invalid-credential',
  'auth/insufficient-permission',
  'auth/internal-error',
  'auth/project-not-found',
  'auth/configuration-not-found',
  'auth/operation-not-allowed',
  'auth/too-many-requests',
  'auth/user-not-found',
  'app/invalid-credential',
  'app/network-error',
  'app/network-timeout',
  'app/no-app',
  'app/duplicate-app',
  // Google credentials (Application Default Credentials).
  'invalid_grant',
  'invalid_rapt',
  'invalid_scope',
  // Node networking and TLS.
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_INVALID_URL',
  'ERR_INVALID_ARG_TYPE',
  'ABORT_ERR',
  // gRPC status codes (Firestore), 1–16, and HTTP statuses (Storage, Google APIs).
  ...Array.from({ length: 16 }, (_, i) => `grpc-${String(i + 1)}`),
  ...HTTP_STATUSES.map((status) => `http-${String(status)}`),
  // Firebase Auth's reasons behind `auth/internal-error`.
  ...AUTH_SERVER_REASONS,
  // Local credentials without a quota project (see QUOTA_PROJECT_MISSING).
  'adc-quota-project-missing',
  // Error classes.
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AbortError',
  'TimeoutError',
  'FirebaseAuthError',
  'FirebaseAppError',
  'FirebaseError',
  'FirebaseFirestoreError',
  'GaxiosError',
  'ApiError',
  'ZodError',
]);

/**
 * Google's answer when the owner's Application Default Credentials have no quota project, which
 * the Identity Toolkit API (Auth) requires: HTTP 403, reported by the Admin SDK only as
 * `auth/internal-error`. Seen on pilotbin-dev, 2026-10-24. Either marker is enough.
 */
const QUOTA_PROJECT_MISSING = [
  'requires a quota project',
  'docs/authentication/adc-troubleshooting/user-creds',
];

/**
 * The fix, printed on the line after a FAIL whose exception kind has one: fixed text only.
 * Runbook §11 step 1.
 */
export const EXCEPTION_FIXES = Object.freeze({
  'adc-quota-project-missing':
    'fix: your local credentials have no quota project. Run: gcloud auth application-default set-quota-project pilotbin-dev',
});

/** A CHECKS key (`uploadAppCheck`) as a step (`upload-app-check`). */
export function stepOf(key) {
  return typeof key === 'string' ? key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`) : '';
}

const listedKind = (value) => (EXCEPTION_KINDS.includes(value) ? value : undefined);

/**
 * The error's type, from the allowlist only: its own code, its cause's code (fetch wraps network
 * errors), a gRPC or HTTP status, then its class name. The message is read in one case only,
 * `auth/internal-error`, and then only a listed Firebase Auth reason code can come out of it.
 */
export function errorKind(error) {
  const e = error !== null && typeof error === 'object' ? error : {};
  // The Admin SDK's catch-all: a missing quota project, or Firebase Auth's reason if listed.
  if (e.code === 'auth/internal-error' && typeof e.message === 'string') {
    if (QUOTA_PROJECT_MISSING.some((marker) => e.message.includes(marker))) {
      return 'adc-quota-project-missing';
    }
    const reason = (e.message.match(/[A-Z][A-Z_]{3,}/g) ?? []).find((token) =>
      AUTH_SERVER_REASONS.includes(token),
    );
    if (reason !== undefined) return reason;
  }
  for (const code of [e.code, e.cause?.code]) {
    if (typeof code === 'string' && listedKind(code)) return code;
  }
  for (const value of [e.code, e.status, e.response?.status]) {
    if (!Number.isInteger(value)) continue;
    const kind =
      value >= 1 && value <= 16
        ? listedKind(`grpc-${String(value)}`)
        : listedKind(`http-${String(value)}`);
    if (kind) return kind;
  }
  // The class: its constructor's name first, since a subclass inherits `name = 'Error'`. An
  // unlisted subclass stays unlisted rather than passing as a plain Error.
  const ctor = e.constructor?.name;
  if (typeof ctor === 'string' && listedKind(ctor)) return ctor;
  const inherited = typeof ctor === 'string' && ctor !== 'Object' && ctor !== 'Error';
  if (typeof e.name === 'string' && listedKind(e.name) && !(inherited && e.name === 'Error')) {
    return e.name;
  }
  return 'unlisted';
}

/** `exception:<step>:<kind>`, each part from its allowlist or `unlisted`. */
export function exceptionDetail(step, error) {
  const where = typeof step === 'string' && EXCEPTION_STEPS.includes(step) ? step : 'unlisted';
  return `exception:${where}:${errorKind(error)}`;
}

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
  if (count !== null) return COUNT_NAMES.includes(count[1]);
  const exception = /^exception:([a-z-]+):([A-Za-z0-9_/-]+)$/.exec(detail);
  return (
    exception !== null &&
    (EXCEPTION_STEPS.includes(exception[1]) || exception[1] === 'unlisted') &&
    (EXCEPTION_KINDS.includes(exception[2]) || exception[2] === 'unlisted')
  );
}

/**
 * `FAIL <check> (<detail>)`; a detail outside the allowlist prints as `unlisted`. An exception
 * whose kind has a known fix gets it on the next line (EXCEPTION_FIXES, fixed text), as does a detail
 * in the check's own `fixes` (fixed text, keyed by the allowlisted detail).
 */
export function failLine(check, detail, fixes = {}) {
  const shown = isAllowedDetail(detail) ? detail : 'unlisted';
  const kind = /^exception:[a-z-]+:([A-Za-z0-9_/-]+)$/.exec(shown)?.[1];
  const fix =
    kind !== undefined && Object.hasOwn(EXCEPTION_FIXES, kind)
      ? EXCEPTION_FIXES[kind]
      : Object.hasOwn(fixes, shown)
        ? fixes[shown]
        : undefined;
  return `FAIL ${check} (${shown})${fix === undefined ? '' : `\n  ${fix}`}`;
}
