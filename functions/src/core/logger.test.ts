import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), error: vi.fn() }));

import * as logger from 'firebase-functions/logger';

import {
  errorFields,
  logIntegrityMismatch,
  logIntegrityMismatchesOverCap,
  logIntegrityRun,
  logUnexpected,
  MAX_ERROR_MESSAGE,
  scrubMessage,
} from './logger';

// Realistic shapes: a 28-char Firebase uid, a 32-hex company ID, a signed-looking ID token.
const UID = 'Xq3vR9pLmT2wKs8NcY4bHd7FjA1e';
const SHORT_UID = 'alice';
const COMPANY = '0f3a9c2e7b1d4f6a8c0e2b4d6f8a0c1e';
const EMAIL = 'Alice.Smith+ops@example.co.uk';
const JWT =
  'eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9.eyJzdWIiOiJYcTN2UjlwTG1UMndLczhOY1k0YkhkN0ZqQTFlIn0.c2lnbmF0dXJlLWJ5dGVzLWhlcmUtMTIzNDU2Nzg5MA';
const OPAQUE = 'ya29.a0AfB_byC1dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY2zA3bC4dE5fG6hI7jK8';
const DOC_PATH = `projects/pilotbin-dev/databases/(default)/documents/companies/${COMPANY}/members/${UID}`;
const REQUEST_ID = '6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b';

const context = { requestId: REQUEST_ID, operation: 'ensureProfile', uid: UID, companyId: COMPANY };

/** Everything logUnexpected sent to Cloud Logging, as one string. */
function logged(): string {
  return JSON.stringify(vi.mocked(logger.error).mock.calls);
}

function expectNoSecrets(text: string, uid = UID): void {
  for (const secret of [uid, EMAIL, EMAIL.toLowerCase(), JWT, OPAQUE, COMPANY, 'members/']) {
    expect(text).not.toContain(secret);
  }
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
  expect(text).not.toMatch(/[^\s"]@[^\s"]/);
}

/** A Firestore/gRPC-shaped error, as @google-cloud/firestore throws it. */
function grpcError(code: number, message: string): Error {
  return Object.assign(new Error(message), {
    code,
    details: message,
    metadata: { authorization: `Bearer ${JWT}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('logUnexpected', () => {
  it('records the operation, requestId and the error name, code and scrubbed message', () => {
    logUnexpected(
      { ...context, uid: UID },
      grpcError(5, `5 NOT_FOUND: No document to update: ${DOC_PATH}`),
    );
    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error).mock.calls[0]).toEqual([
      'Unexpected callable error',
      {
        requestId: REQUEST_ID,
        operation: 'ensureProfile',
        errorName: 'Error',
        errorCode: 5,
        errorMessage: '5 NOT_FOUND: No document to update: <path>',
      },
    ]);
  });

  it.each([
    ['a uid', `user ${UID} has no profile`],
    ['a short uid', `user ${SHORT_UID} has no profile`],
    ['an email', `duplicate email ${EMAIL}`],
    ['an email in angle brackets', `cannot send to <${EMAIL}>`],
    ['an ID token', `token rejected: ${JWT}`],
    ['a bearer token', `Authorization: Bearer ${OPAQUE}`],
    ['an opaque token', `refresh failed for ${OPAQUE}`],
    ['a document path', `7 PERMISSION_DENIED: ${DOC_PATH}`],
    ['a relative document path', `missing companies/${COMPANY}/members/${UID}`],
    ['everything at once', `${UID} ${EMAIL} ${JWT} ${DOC_PATH} ${OPAQUE}`],
    ['secrets after a newline', `first line\n${UID}\r\n${EMAIL}\t${JWT}`],
  ])('never logs the uid, email or token when the message contains %s', (_label, message) => {
    for (const uid of [UID, SHORT_UID]) {
      vi.clearAllMocks();
      logUnexpected({ ...context, uid }, new Error(message));
      expectNoSecrets(logged(), uid);
      expect(vi.mocked(logger.error).mock.calls[0]?.[1]).toHaveProperty(
        'errorMessage',
        expect.not.stringMatching(/[\n\r\t]/) as string,
      );
    }
  });

  it('never logs the request data or the token fields of the error object itself', () => {
    const error = Object.assign(new TypeError(`bad value from ${EMAIL}`), {
      code: 3,
      details: `${UID} ${EMAIL}`,
      metadata: { authorization: `Bearer ${JWT}` },
      request: { data: { email: EMAIL, idToken: JWT } },
      customData: { uid: UID },
    });
    logUnexpected(context, error);
    expectNoSecrets(logged());
    expect(Object.keys(vi.mocked(logger.error).mock.calls[0]?.[1] as object).sort()).toEqual(
      ['errorCode', 'errorMessage', 'errorName', 'operation', 'requestId'].sort(),
    );
  });

  it('scrubs a thrown string, and logs only the type of other thrown values', () => {
    logUnexpected(context, `failed for ${EMAIL} with ${JWT}`);
    logUnexpected(context, { uid: UID, email: EMAIL, token: JWT });
    logUnexpected(context, 42);
    expectNoSecrets(logged());
    const fields = vi.mocked(logger.error).mock.calls.map((call): unknown => call[1]);
    expect(fields[0]).toMatchObject({
      errorName: 'string',
      errorMessage: 'failed for <email> with <token>',
    });
    expect(fields[1]).toMatchObject({ errorName: 'object' });
    expect(fields[1]).not.toHaveProperty('errorMessage');
    expect(fields[2]).toMatchObject({ errorName: 'number' });
  });

  it('drops an error name or string code that could carry user data', () => {
    const error = Object.assign(new Error('boom'), { code: `user/${UID}` });
    error.name = `Error for ${EMAIL}`;
    logUnexpected(context, error);
    expectNoSecrets(logged());
    expect(vi.mocked(logger.error).mock.calls[0]?.[1]).toMatchObject({ errorName: 'object' });
    expect(vi.mocked(logger.error).mock.calls[0]?.[1]).not.toHaveProperty('errorCode');
  });
});

describe('errorFields', () => {
  it('keeps numeric gRPC codes and short Firebase Admin string codes', () => {
    expect(errorFields(grpcError(7, 'denied'))).toEqual({
      errorName: 'Error',
      errorCode: 7,
      errorMessage: 'denied',
    });
    const auth = Object.assign(new Error('There is no user record.'), {
      code: 'auth/user-not-found',
    });
    expect(errorFields(auth).errorCode).toBe('auth/user-not-found');
    expect(errorFields(Object.assign(new Error('x'), { code: 1.5 }))).not.toHaveProperty(
      'errorCode',
    );
  });
});

describe('scrubMessage', () => {
  it('keeps the useful words and replaces only the sensitive parts', () => {
    expect(scrubMessage(`9 FAILED_PRECONDITION: The query requires an index for ${COMPANY}`)).toBe(
      '9 FAILED_PRECONDITION: The query requires an index for <id>',
    );
    expect(scrubMessage(`Cannot read properties of undefined (reading 'units')`)).toBe(
      `Cannot read properties of undefined (reading 'units')`,
    );
    expect(scrubMessage(`request ${REQUEST_ID} for ${UID}`)).toBe('request <id> for <id>');
  });

  it('truncates to the limit after scrubbing', () => {
    const scrubbed = scrubMessage(`${'word '.repeat(100)}${EMAIL}`);
    expect(scrubbed.length).toBe(MAX_ERROR_MESSAGE);
    expect(scrubbed.endsWith('…')).toBe(true);
    expect(scrubMessage(`${EMAIL} `.repeat(500))).not.toContain('@');
  });

  it('replaces a known uid even when it does not look like an ID', () => {
    expect(scrubMessage('profile for alice not found', ['alice'])).toBe(
      'profile for <id> not found',
    );
    expect(scrubMessage('malice aforethought', ['alice'])).toBe('malice aforethought');
  });
});

describe('integrityCheck lines (D-092, D-175)', () => {
  it('a mismatch: ERROR with the job, company ID, item ID and what drifted, and nothing else', () => {
    vi.mocked(logger.error).mockClear();
    logIntegrityMismatch(COMPANY, 'itemAAAAAAAAAAAAAAA1');
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [
        'integrityCheck mismatch',
        {
          job: 'integrityCheck',
          companyId: COMPANY,
          itemId: 'itemAAAAAAAAAAAAAAA1',
          drift: 'quantity_vs_movements',
        },
      ],
    ]);
  });

  it('past the cap: one ERROR line with the count, no IDs', () => {
    vi.mocked(logger.error).mockClear();
    logIntegrityMismatchesOverCap(12);
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [
        'integrityCheck mismatches over the cap',
        { job: 'integrityCheck', drift: 'quantity_vs_movements', notLogged: 12 },
      ],
    ]);
  });

  it('the heartbeat: INFO "integrityCheck completed" with counts only, what the missed-run metric counts', () => {
    vi.mocked(logger.info).mockClear();
    const counts = {
      companies: 3,
      itemsChecked: 120,
      mismatchesFound: 1,
      mismatchesConfirmed: 0,
      mismatchesNotLogged: 0,
      rotation: 4,
      failed: 0,
    };
    logIntegrityRun(counts);
    expect(vi.mocked(logger.info).mock.calls).toEqual([
      ['integrityCheck completed', { job: 'integrityCheck', ...counts }],
    ]);
  });
});
