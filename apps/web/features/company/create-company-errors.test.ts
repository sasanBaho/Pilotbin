import { ERROR_CODES } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  CREATE_COMPANY_MESSAGES,
  createCompanyFailure,
  rateLimitedMessage,
} from './create-company-errors';

/**
 * What the Firebase client (firebase 13) throws for a callable error: the server's stable code
 * as the message, with the HTTP status appended ("CODE [400]").
 */
const callableError = (code: string, status = 400) =>
  Object.assign(new Error(`${code} [${String(status)}]`), {
    code: 'functions/failed-precondition',
  });

describe('createCompanyFailure', () => {
  it.each([
    ['COMPANY_LIMIT_REACHED', { kind: 'limit' }],
    ['SIGN_UP_CLOSED', { kind: 'closed' }],
    ['EMAIL_NOT_VERIFIED', { kind: 'verify_email' }],
    ['UNAUTHENTICATED', { kind: 'sign_in' }],
    ['INVALID_INPUT', { kind: 'message', text: CREATE_COMPANY_MESSAGES.invalid }],
    ['EMAIL_REQUIRED', { kind: 'message', text: CREATE_COMPANY_MESSAGES.noEmail }],
    ['RATE_LIMITED', { kind: 'message', text: CREATE_COMPANY_MESSAGES.rateLimited }],
    ['PERMISSION_DENIED', { kind: 'message', text: CREATE_COMPANY_MESSAGES.managersOnly }],
    ['INTERNAL', { kind: 'message', text: CREATE_COMPANY_MESSAGES.retry }],
  ])('maps %s', (code, expected) => {
    expect(createCompanyFailure(callableError(code))).toEqual(expected);
  });

  it('also accepts the bare code (no status suffix)', () => {
    expect(createCompanyFailure(new Error('COMPANY_LIMIT_REACHED'))).toEqual({ kind: 'limit' });
  });

  it.each([
    'COMPANY_LIMIT_REACHED [abc]',
    'COMPANY_LIMIT_REACHED [400] extra',
    'x COMPANY_LIMIT_REACHED',
  ])('does not accept a code inside other text (%s)', (message) => {
    expect(createCompanyFailure(new Error(message)).kind).toBe('message');
  });

  it('covers every server error code', () => {
    for (const code of ERROR_CODES) {
      expect(createCompanyFailure(callableError(code)).kind).toBeDefined();
    }
  });

  it.each([
    ['network', Object.assign(new Error('internal'), { code: 'functions/internal' })],
    [
      'timeout',
      Object.assign(new Error('deadline-exceeded'), { code: 'functions/deadline-exceeded' }),
    ],
    ['unavailable', Object.assign(new Error('unavailable'), { code: 'functions/unavailable' })],
    [
      'App Check failure',
      Object.assign(new Error('Unauthenticated'), { code: 'functions/unauthenticated' }),
    ],
    ['a server message that is not a code', new Error('db password is hunter2')],
    ['a string', 'boom'],
    ['null', null],
  ])('treats %s as the generic retry message', (_label, error) => {
    expect(createCompanyFailure(error)).toEqual({
      kind: 'message',
      text: CREATE_COMPANY_MESSAGES.retry,
    });
  });

  it('never shows an error code or server wording to the user', () => {
    for (const text of Object.values(CREATE_COMPANY_MESSAGES)) {
      for (const code of ERROR_CODES) expect(text).not.toContain(code);
      expect(text).not.toMatch(/functions\/|internal|hunter2/i);
    }
  });
});

describe('RATE_LIMITED: when to retry (D-066)', () => {
  const limited = (details?: unknown) =>
    Object.assign(new Error('RATE_LIMITED [429]'), {
      code: 'functions/resource-exhausted',
      details,
    });

  it.each([
    [{ retryAfterSeconds: 1 }, 'Too many attempts. Try again in 1 second.'],
    [{ retryAfterSeconds: 48 }, 'Too many attempts. Try again in 48 seconds.'],
    [{ retryAfterSeconds: 60 }, 'Too many attempts. Try again in 1 minute.'],
    [{ retryAfterSeconds: 61 }, 'Too many attempts. Try again in 2 minutes.'],
    [{ retryAfterSeconds: 3600 }, 'Too many attempts. Try again in 60 minutes.'],
  ])('%j → %s', (details, text) => {
    expect(createCompanyFailure(limited(details))).toEqual({ kind: 'message', text });
  });

  it.each([
    undefined,
    {},
    { retryAfterSeconds: 0 },
    { retryAfterSeconds: 1.5 },
    { retryAfterSeconds: '9' },
  ])('falls back to the plain message for %j', (details) => {
    expect(rateLimitedMessage(limited(details))).toBe(CREATE_COMPANY_MESSAGES.rateLimited);
  });
});
