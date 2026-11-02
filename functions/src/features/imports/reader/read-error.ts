import type { ImportRefusalCode } from '@pilotbin/shared';

/**
 * Why a file can't be read (Phase 7 slice 2, D-133 §3, §13): a refusal code the screens explain,
 * and a reason for the logs and tests (never shown). Slice 3's callables turn it into their
 * error; the codes join the thrown list then (D-140).
 */
export class ImportReadError extends Error {
  readonly code: ImportRefusalCode;
  readonly reason: string;

  constructor(code: ImportRefusalCode, reason: string) {
    super(`${code} (${reason})`);
    this.name = 'ImportReadError';
    this.code = code;
    this.reason = reason;
  }
}

/** The file can't be read safely: damaged or unusually built (§3). */
export const unsafe = (reason: string) => new ImportReadError('IMPORT_FILE_UNSAFE', reason);
