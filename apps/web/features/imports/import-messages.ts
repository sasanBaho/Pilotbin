import {
  AUTO_ID_PATTERN,
  IMPORT_REFUSAL_CODES,
  importRefusalMessage,
  type ErrorCode,
  type ImportRefusalCode,
} from '@pilotbin/shared';

import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { readOnlyText } from '../company/read-only-text';
import { MEMBER_MESSAGES } from '../members/member-errors';

/** What the import steps say (D-133 §13, D-143), in plain words; never the code. */
export const IMPORT_MESSAGES = {
  managersOnly: 'Only managers can import.',
  expired: 'The upload took too long. Choose the file again.',
  /** saveImportTemplate (D-144): another saved mapping has the name, ignoring case. */
  nameTaken: 'You already have a mapping with that name. Choose another name.',
  /** A step on an import, or a mapping, that no longer exists. */
  gone: 'That import or mapping no longer exists. Reload the page.',
  /** The company can't write (D-120); the cause comes from the entitlement. */
  readOnly: (reason: Parameters<typeof readOnlyText>[0]) => readOnlyText(reason, 'import'),
} as const;

const isRefusal = (code: ErrorCode | null): code is ImportRefusalCode =>
  code !== null && (IMPORT_REFUSAL_CODES as readonly string[]).includes(code);

/**
 * Why an import step was refused, or why a job failed (its stored `errorCode`). `caps` names the
 * caps that apply, so the size and row messages say the right numbers.
 */
export function importMessage(
  error: unknown,
  caps: { fileMb?: number; rows?: number } = {},
): string {
  const code = typeof error === 'string' ? (error as ErrorCode) : callableErrorCode(error);
  if (isRefusal(code)) return importRefusalMessage(code, caps);
  switch (code) {
    case 'UPLOAD_EXPIRED':
      return IMPORT_MESSAGES.expired;
    case 'NAME_TAKEN':
      return IMPORT_MESSAGES.nameTaken;
    case 'ENTRY_NOT_FOUND':
      return IMPORT_MESSAGES.gone;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'PERMISSION_DENIED':
      return IMPORT_MESSAGES.managersOnly;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'INVALID_INPUT':
      return MEMBER_MESSAGES.invalid;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}

/** IMPORT_IN_PROGRESS names the open import (`details.jobId`), so the screen can offer it. */
export function openImportJobId(error: unknown): string | null {
  if (callableErrorCode(error) !== 'IMPORT_IN_PROGRESS') return null;
  const id = (error as { details?: { jobId?: unknown } } | null)?.details?.jobId;
  return typeof id === 'string' && AUTO_ID_PATTERN.test(id) ? id : null;
}
