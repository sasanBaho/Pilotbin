import { IMPORT_REFUSAL_CODES, importRefusalMessage } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { MEMBER_MESSAGES } from '../members/member-errors';
import { IMPORT_MESSAGES, importMessage, openImportJobId } from './import-messages';

/** Every import refusal in plain words (D-133 §13, D-143); anything else is "try again". */
const callable = (code: string, details?: object) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

describe('importMessage', () => {
  it.each(IMPORT_REFUSAL_CODES)('%s says its own words, never the code', (code) => {
    const text = importMessage(callable(code));
    expect(text).toBe(importRefusalMessage(code));
    expect(text).not.toContain(code);
    expect(text).not.toMatch(/conflict|error/i);
  });

  it('a stored failure code reads the same as a thrown one', () => {
    expect(importMessage('IMPORT_FILE_UNSAFE')).toBe(importRefusalMessage('IMPORT_FILE_UNSAFE'));
    expect(importMessage('UPLOAD_EXPIRED')).toBe(IMPORT_MESSAGES.expired);
  });

  it('the size message names the plan’s cap', () => {
    expect(importMessage(callable('IMPORT_FILE_TOO_LARGE'), { fileMb: 2 })).toBe(
      'Files can be up to 2 MB.',
    );
  });

  it.each([
    [callable('UPLOAD_EXPIRED'), IMPORT_MESSAGES.expired],
    [callable('NAME_TAKEN'), IMPORT_MESSAGES.nameTaken],
    [callable('ENTRY_NOT_FOUND'), IMPORT_MESSAGES.gone],
    [
      callable('RATE_LIMITED', { retryAfterSeconds: 120 }),
      'Too many attempts. Try again in 2 minutes.',
    ],
    [callable('PERMISSION_DENIED'), IMPORT_MESSAGES.managersOnly],
    [callable('ENTITLEMENT_READ_ONLY'), MEMBER_MESSAGES.readOnly],
    [callable('ENTITLEMENT_BLOCKED'), MEMBER_MESSAGES.blocked],
    [callable('INVALID_INPUT'), MEMBER_MESSAGES.invalid],
    [callable('UNAUTHENTICATED'), MEMBER_MESSAGES.signIn],
    [callable('INTERNAL'), MEMBER_MESSAGES.retry],
    [new Error('network'), MEMBER_MESSAGES.retry],
  ])('%s', (error, message) => {
    expect(importMessage(error)).toBe(message);
  });

  it('a read-only company says why, with the import effect', () => {
    expect(IMPORT_MESSAGES.readOnly('deactivated')).toBe(
      'This company is deactivated, so importing is turned off.',
    );
  });
});

describe('openImportJobId', () => {
  it('reads the open import from IMPORT_IN_PROGRESS only', () => {
    const id = 'AbCdEfGhIjKlMnOpQrSt';
    expect(openImportJobId(callable('IMPORT_IN_PROGRESS', { jobId: id }))).toBe(id);
    expect(openImportJobId(callable('IMPORT_IN_PROGRESS', { jobId: '../x' }))).toBeNull();
    expect(openImportJobId(callable('IMPORT_IN_PROGRESS'))).toBeNull();
    expect(openImportJobId(callable('RATE_LIMITED', { jobId: id }))).toBeNull();
  });
});
