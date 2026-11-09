import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ ensureProfile: vi.fn() }));
vi.mock('../features/profile/service/ensure-profile', () => service);
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), error: vi.fn() }));
const companyContext = vi.hoisted(() => ({ withCompanyContext: vi.fn() }));
vi.mock('./company-context', () => companyContext);
// The production per-user limiter (D-066) is a spy here; its own behaviour is rate-limit.test.ts.
const limiter = vi.hoisted(() => ({ check: vi.fn(() => Promise.resolve()) }));
vi.mock('./rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof RateLimitModule>()),
  firestoreUserRateLimiter: limiter,
}));

import { TERMS_VERSION } from '@pilotbin/shared';
import { z } from 'zod';
import * as logger from 'firebase-functions/logger';

import { ensureProfile } from '../features/profile/handlers/ensure-profile';
import { ping } from '../features/health/handlers/ping';
import {
  assertSafeRuntime,
  callableOptions,
  clientIpOf,
  createCallableDefiner,
  EMULATOR_CLIENT_IP,
  resolverEntitlement,
  shouldEnforceAppCheck,
} from './callable';
import { FUNCTIONS_REGION } from './config';
import { AppError, RateLimitedError } from './errors';
import type * as RateLimitModule from './rate-limit';
import type { OperationManifest } from './operation-manifest';

function request(data: unknown, auth?: { uid: string; token: Record<string, unknown> }) {
  return { data, auth, rawRequest: {}, acceptsStreaming: false } as unknown as CallableRequest;
}

const alice = { uid: 'alice', token: { email: 'Alice@Example.com', email_verified: true } };

async function rejection(promise: unknown): Promise<HttpsError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpsError) return error;
    throw error;
  }
  throw new Error('expected the callable to reject');
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('defineCallable pipeline', () => {
  it('rejects an unauthenticated call to an auth-required callable before the handler runs', async () => {
    const error = await rejection(ensureProfile.run(request({})));
    expect([error.code, error.message]).toEqual(['unauthenticated', 'UNAUTHENTICATED']);
    expect(service.ensureProfile).not.toHaveBeenCalled();
  });

  it('treats an auth context without a uid as unauthenticated', async () => {
    const error = await rejection(
      ensureProfile.run(request({}, { uid: '', token: { email: 'x@example.com' } })),
    );
    expect(error.message).toBe('UNAUTHENTICATED');
    expect(service.ensureProfile).not.toHaveBeenCalled();
  });

  it('rejects unknown input keys with INVALID_INPUT before the handler runs', async () => {
    const error = await rejection(ensureProfile.run(request({ uid: 'mallory' }, alice)));
    expect([error.code, error.message]).toEqual(['invalid-argument', 'INVALID_INPUT']);
    expect(service.ensureProfile).not.toHaveBeenCalled();
  });

  it('passes identity only from the verified token (email lowercased)', async () => {
    service.ensureProfile.mockResolvedValue({ status: 'created', emailVerified: true });
    await ensureProfile.run(request({}, alice));
    expect(service.ensureProfile).toHaveBeenCalledWith(
      {
        uid: 'alice',
        email: 'alice@example.com',
        emailVerified: true,
        name: undefined,
        authTime: null,
      },
      {},
    );
  });

  it('passes the parsed input on: the Terms version in force, and nothing else (D-171)', async () => {
    service.ensureProfile.mockResolvedValue({ status: 'updated', emailVerified: true });
    await ensureProfile.run(request({ acceptTermsVersion: TERMS_VERSION }, alice));
    expect(service.ensureProfile).toHaveBeenCalledWith(expect.objectContaining({ uid: 'alice' }), {
      acceptTermsVersion: TERMS_VERSION,
    });
  });

  it.each([
    [1_760_000_000, 1_760_000_000],
    ['1760000000', null],
    [Number.NaN, null],
    [undefined, null],
  ])('takes auth_time %j from the verified token as %j (D-064)', async (authTime, expected) => {
    service.ensureProfile.mockResolvedValue({ status: 'unchanged', emailVerified: true });
    await ensureProfile.run(
      request({}, { uid: 'alice', token: { ...alice.token, auth_time: authTime } }),
    );
    expect(service.ensureProfile).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'alice', authTime: expected }),
      {},
    );
  });

  it('treats a missing data payload as {}', async () => {
    service.ensureProfile.mockResolvedValue({ status: 'unchanged', emailVerified: false });
    await expect(ensureProfile.run(request(null, alice))).resolves.toEqual({
      status: 'unchanged',
      emailVerified: false,
    });
  });

  it('maps AppError codes to stable HttpsErrors', async () => {
    service.ensureProfile.mockRejectedValue(new AppError('EMAIL_REQUIRED'));
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect([error.code, error.message]).toEqual(['failed-precondition', 'EMAIL_REQUIRED']);
  });

  it('turns unexpected errors into INTERNAL; only a scrubbed message is logged, never sent', async () => {
    service.ensureProfile.mockRejectedValue(
      Object.assign(new Error('5 NOT_FOUND: users/alice for Alice@Example.com'), { code: 5 }),
    );
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect([error.code, error.message, error.details]).toEqual(['internal', 'INTERNAL', undefined]);
    expect(JSON.stringify(error.toJSON())).not.toContain('NOT_FOUND');
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith('Unexpected callable error', {
      requestId: expect.any(String) as string,
      operation: 'ensureProfile',
      errorName: 'Error',
      errorCode: 5,
      errorMessage: '5 NOT_FOUND: <path> for <email>',
    });
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
    for (const secret of ['alice', 'Alice@Example.com']) {
      expect(logged).not.toContain(secret);
    }
  });

  it('allows anonymous calls only where the manifest says public', async () => {
    await expect(ping.run(request({ echo: 'hi' }))).resolves.toMatchObject({ message: 'pong' });
  });
});

describe('runtime guard against unverified tokens (D-044)', () => {
  it('allows production (no emulator, no debug mode)', () => {
    expect(() => {
      assertSafeRuntime({ GCLOUD_PROJECT: 'pilotbin-prod' });
    }).not.toThrow();
  });

  // Dev emulators run as demo-pilotbin, test emulators as demo-pilotbin-test (D-051).
  it.each(['demo-pilotbin', 'demo-pilotbin-test'])('allows the emulator with %s', (project) => {
    expect(() => {
      assertSafeRuntime({
        FUNCTIONS_EMULATOR: 'true',
        FIREBASE_DEBUG_MODE: 'true',
        GCLOUD_PROJECT: project,
      });
    }).not.toThrow();
  });

  it.each([
    ['debug mode in the cloud', { FIREBASE_DEBUG_MODE: 'true', GCLOUD_PROJECT: 'pilotbin-prod' }],
    [
      'debug mode without emulator, demo project',
      { FIREBASE_DEBUG_MODE: 'true', GCLOUD_PROJECT: 'demo-pilotbin' },
    ],
    [
      'emulator against a real project',
      { FUNCTIONS_EMULATOR: 'true', GCLOUD_PROJECT: 'pilotbin-dev' },
    ],
    ['emulator without a project', { FUNCTIONS_EMULATOR: 'true' }],
  ])('refuses %s', (_label, env) => {
    expect(() => {
      assertSafeRuntime(env);
    }).toThrow(/only allowed in the emulator/);
  });
});

describe('App Check flag (D-039)', () => {
  it('is enforced unless running in the Functions emulator', () => {
    expect(shouldEnforceAppCheck({})).toBe(true);
    expect(shouldEnforceAppCheck({ FUNCTIONS_EMULATOR: 'false' })).toBe(true);
    expect(shouldEnforceAppCheck({ FUNCTIONS_EMULATOR: 'true' })).toBe(false);
  });

  it('is passed to every callable through callableOptions', () => {
    expect(callableOptions({})).toMatchObject({
      enforceAppCheck: true,
      region: FUNCTIONS_REGION,
    });
    expect(callableOptions({ FUNCTIONS_EMULATOR: 'true' })).toMatchObject({
      enforceAppCheck: false,
    });
  });

  it('limited-use tokens are consumed only where App Check is enforced (marketing-site.md §4)', () => {
    expect(callableOptions({}, 'limited-use')).toMatchObject({
      enforceAppCheck: true,
      consumeAppCheckToken: true,
    });
    expect(callableOptions({})).not.toHaveProperty('consumeAppCheckToken');
    expect(callableOptions({ FUNCTIONS_EMULATOR: 'true' }, 'limited-use')).not.toHaveProperty(
      'consumeAppCheckToken',
    );
  });
});

describe('public callables: limited-use App Check and the caller address', () => {
  const manifest = {
    form: { operationClass: 'account', auth: 'public' },
    signedIn: { operationClass: 'account', auth: 'required' },
  } as const satisfies OperationManifest;
  const define = createCallableDefiner(manifest, resolverEntitlement);
  const handler = vi.fn((context: { clientIp?: string }) => ({ ip: context.clientIp ?? null }));
  const form = define({
    name: 'form',
    input: z.strictObject({}),
    handler,
    appCheck: 'limited-use',
  });
  const signedIn = define({ name: 'signedIn', input: z.strictObject({}), handler });
  const withApp = (app: object | undefined, ip?: string) =>
    ({ data: {}, app, rawRequest: { ip }, acceptsStreaming: false }) as unknown as CallableRequest;

  it('refuses a limited-use token seen before; the handler never runs', async () => {
    const error = await rejection(
      form.run(withApp({ appId: 'a', alreadyConsumed: true }, '1.2.3.4')),
    );
    expect(error.message).toBe('UNAUTHENTICATED');
    expect(handler).not.toHaveBeenCalled();
  });

  it('accepts a fresh token and hands the handler the caller address', async () => {
    expect(await form.run(withApp({ appId: 'a', alreadyConsumed: false }, '203.0.113.7'))).toEqual({
      ip: '203.0.113.7',
    });
    // The emulator sends no token at all.
    expect(await form.run(withApp(undefined, '203.0.113.7'))).toEqual({ ip: '203.0.113.7' });
  });

  it('trusts only the last X-Forwarded-For entry: the one Google’s front end appends', () => {
    const req = (headers: Record<string, string>, ip?: string) => ({
      rawRequest: { headers, ip } as unknown as CallableRequest['rawRequest'],
    });
    expect(clientIpOf(req({ 'x-forwarded-for': '203.0.113.7' }, '10.0.0.1'), {})).toEqual({
      clientIp: '203.0.113.7',
    });
    // A forged first entry changes nothing.
    expect(clientIpOf(req({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 203.0.113.7' }), {})).toEqual({
      clientIp: '203.0.113.7',
    });
    expect(clientIpOf(req({}, '2001:db8::1'), {})).toEqual({ clientIp: '2001:db8::1' });
    expect(clientIpOf(req({ 'x-forwarded-for': 'not an address' }), {})).toEqual({});
    expect(clientIpOf(req({}), {})).toEqual({});
    expect(clientIpOf(req({}), { FUNCTIONS_EMULATOR: 'true' })).toEqual({
      clientIp: EMULATOR_CLIENT_IP,
    });
  });

  it('gives no address to a signed-in callable, and none when the request has none', async () => {
    const signedInRequest = { ...withApp(undefined, '203.0.113.7'), auth: alice };
    expect(await signedIn.run(signedInRequest as unknown as CallableRequest)).toEqual({ ip: null });
    expect(await form.run(withApp(undefined))).toEqual({ ip: null });
  });
});

describe('company-scoped pipeline (D-047)', () => {
  const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const manifest = {
    teamWrite: {
      operationClass: 'write',
      auth: 'required',
      company: { capability: 'manage_members' },
    },
  } as const satisfies OperationManifest;
  const order: string[] = [];
  const entitlement = {
    check: vi.fn((_context: unknown, operationClass: unknown) => {
      order.push(`entitlement:${String(operationClass)}`);
      return Promise.resolve();
    }),
  };
  const define = createCallableDefiner(manifest, entitlement);
  const rateLimiter = {
    check: vi.fn((key: unknown) => {
      order.push(`rate:${JSON.stringify(key)}`);
      return Promise.resolve();
    }),
  };
  const handler = vi.fn((context: unknown) => {
    order.push('handler');
    return context;
  });
  const teamWrite = define({
    name: 'teamWrite',
    input: z.strictObject({ companyId: z.string(), role: z.enum(['employee', 'manager']) }),
    handler,
    rateLimiter,
  });
  const verified = { companyId: A, uid: 'alice', role: 'employee', capability: 'manage_members' };

  beforeEach(() => {
    order.length = 0;
    companyContext.withCompanyContext.mockImplementation(() => {
      order.push('company');
      return Promise.resolve(verified);
    });
  });

  it('runs auth → per-user rate limit (verified uid only) → input → company → entitlement → handler', async () => {
    await teamWrite.run(request({ companyId: A, role: 'manager' }, alice));
    expect(order).toEqual([
      `rate:${JSON.stringify({ operation: 'teamWrite', uid: 'alice', requestId: '<id>' })}`.replace(
        '"<id>"',
        JSON.stringify((rateLimiter.check.mock.calls[0]?.[0] as { requestId: string }).requestId),
      ),
      'company',
      'entitlement:write',
      'handler',
    ]);
    // Keyed only on the verified uid: nothing from the payload (no companyId) reaches the limiter.
    expect(Object.keys(rateLimiter.check.mock.calls[0]?.[0] as object).sort()).toEqual([
      'operation',
      'requestId',
      'uid',
    ]);
    expect(entitlement.check).toHaveBeenCalledWith(verified, 'write');
    expect(companyContext.withCompanyContext).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'alice' }),
      A,
      'manage_members',
    );
  });

  it('hands the handler the verified context, not anything from the payload', async () => {
    await teamWrite.run(request({ companyId: A, role: 'manager' }, alice));
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ company: verified, input: { companyId: A, role: 'manager' } }),
    );
  });

  it('ignores forged role/admin claims in the token: the manifest capability is always checked', async () => {
    const forged = {
      uid: 'bob',
      token: { email: 'bob@example.com', role: 'manager', platformAdmin: true, admin: true },
    };
    companyContext.withCompanyContext.mockRejectedValue(new AppError('PERMISSION_DENIED', 'role'));
    const error = await rejection(
      teamWrite.run(request({ companyId: A, role: 'manager' }, forged)),
    );
    expect(error.message).toBe('PERMISSION_DENIED');
    expect(companyContext.withCompanyContext).toHaveBeenCalledWith(
      {
        uid: 'bob',
        email: 'bob@example.com',
        emailVerified: false,
        name: undefined,
        authTime: null,
      },
      A,
      'manage_members',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects anonymous callers and bad input before any membership lookup', async () => {
    expect(
      (await rejection(teamWrite.run(request({ companyId: A, role: 'manager' })))).message,
    ).toBe('UNAUTHENTICATED');
    expect(
      (await rejection(teamWrite.run(request({ companyId: A, role: 'admin' }, alice)))).message,
    ).toBe('INVALID_INPUT');
    expect(companyContext.withCompanyContext).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('maps a denial to a bare PERMISSION_DENIED; the internal reason is only logged', async () => {
    companyContext.withCompanyContext.mockRejectedValue(
      new AppError('PERMISSION_DENIED', 'not_active'),
    );
    const error = await rejection(teamWrite.run(request({ companyId: A, role: 'manager' }, alice)));
    expect([error.code, error.message, error.details]).toEqual([
      'permission-denied',
      'PERMISSION_DENIED',
      undefined,
    ]);
    expect(JSON.stringify(error.toJSON())).not.toContain('not_active');
    expect(handler).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      'callable rejected',
      expect.objectContaining({ errorCode: 'PERMISSION_DENIED', reason: 'not_active' }),
    );
  });

  it.each(['ENTITLEMENT_READ_ONLY', 'ENTITLEMENT_BLOCKED'] as const)(
    'stops at the entitlement step with a bare %s; the handler never runs',
    async (code) => {
      entitlement.check.mockRejectedValueOnce(new AppError(code, 'access_read_only'));
      const error = await rejection(
        teamWrite.run(request({ companyId: A, role: 'manager' }, alice)),
      );
      expect([error.code, error.message, error.details]).toEqual([
        'failed-precondition',
        code,
        undefined,
      ]);
      expect(handler).not.toHaveBeenCalled();
    },
  );
});

describe('per-user rate limit in the pipeline (D-066)', () => {
  beforeEach(() => {
    limiter.check.mockReset();
    limiter.check.mockResolvedValue(undefined);
  });

  it('production callables use the Firestore limiter with the verified uid, before input validation', async () => {
    const error = await rejection(ensureProfile.run(request({ unexpected: true }, alice)));
    expect(error.message).toBe('INVALID_INPUT');
    expect(limiter.check).toHaveBeenCalledTimes(1);
    expect(limiter.check).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'ensureProfile', uid: 'alice' }),
    );
  });

  it('passes a null uid for public callables (the limiter skips them)', async () => {
    await ping.run(request({ echo: 'hi' }));
    expect(limiter.check).toHaveBeenCalledWith(expect.objectContaining({ uid: null }));
  });

  it('RATE_LIMITED reaches the client with only retryAfterSeconds; the handler never runs', async () => {
    limiter.check.mockRejectedValue(new RateLimitedError('writesPerMinutePerUser', 'count', 42));
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect([error.code, error.message, error.details]).toEqual([
      'resource-exhausted',
      'RATE_LIMITED',
      { retryAfterSeconds: 42 },
    ]);
    expect(service.ensureProfile).not.toHaveBeenCalled();
  });

  it.each(['count', 'contention'] as const)(
    'logs RATE_LIMITED with reason "%s", the limit name and the uid, never an email',
    async (reason) => {
      limiter.check.mockRejectedValue(new RateLimitedError('writesPerMinutePerUser', reason, 42));
      await rejection(ensureProfile.run(request({}, alice)));
      expect(vi.mocked(logger.info).mock.calls).toEqual([
        [
          'callable rejected',
          {
            requestId: expect.any(String) as string,
            operation: 'ensureProfile',
            uid: 'alice',
            outcome: 'rejected',
            errorCode: 'RATE_LIMITED',
            reason,
            limit: 'writesPerMinutePerUser',
          },
        ],
      ]);
      const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
      for (const email of ['Alice@Example.com', 'alice@example.com']) {
        expect(logged).not.toContain(email);
      }
    },
  );

  const COUNTER_ID = 'writesPerMinutePerUser:u:alice:29338741';
  it.each([
    ['a plain AppError', new AppError('RATE_LIMITED', COUNTER_ID, { retryAfterSeconds: 42 })],
    // Bypasses the type: the wrapper checks the value at run time too.
    [
      'a RateLimitedError with a forced reason',
      new RateLimitedError('writesPerMinutePerUser', COUNTER_ID as 'count', 42),
    ],
  ])(
    'drops any other RATE_LIMITED reason (%s), so it cannot carry an identifier',
    async (_label, thrown) => {
      limiter.check.mockRejectedValue(thrown);
      const error = await rejection(ensureProfile.run(request({}, alice)));
      expect(error.message).toBe('RATE_LIMITED');
      const [[, entry]] = vi.mocked(logger.info).mock.calls as [[string, Record<string, unknown>]];
      expect(entry).not.toHaveProperty('reason');
      expect(entry).toMatchObject({ uid: 'alice', errorCode: 'RATE_LIMITED' });
      expect(JSON.stringify(entry)).not.toContain(COUNTER_ID);
    },
  );

  it('other rejections still log the uid and their internal reason', async () => {
    limiter.check.mockRejectedValue(new AppError('PERMISSION_DENIED', 'not_active'));
    await rejection(ensureProfile.run(request({}, alice)));
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      'callable rejected',
      expect.objectContaining({ uid: 'alice', reason: 'not_active' }),
    );
  });

  it('never sends details for any other code, even if an AppError carries them', async () => {
    limiter.check.mockRejectedValue(
      new AppError('PERMISSION_DENIED', 'x', { retryAfterSeconds: 42 }),
    );
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect(error.details).toBeUndefined();
  });

  it.each([
    ['REQUEST_ALREADY_OPEN', { purchaseRequestId: 'reqAAAAAAAAAAAAAAAA1' }],
    ['FOLLOW_UP_TOO_SOON', { availableAtMs: 1_793_000_000_000 }],
  ] as const)('%s reaches the client with only its one detail (D-125)', async (code, details) => {
    limiter.check.mockRejectedValue(new AppError(code, 'x', details));
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect([error.message, error.details]).toEqual([code, details]);
  });

  it.each([
    ['another code’s detail', new AppError('REQUEST_ALREADY_OPEN', 'x', { availableAtMs: 1 })],
    [
      'a detail on the wrong code',
      new AppError('ITEM_ON_ORDER', 'x', { purchaseRequestId: 'reqAAAAAAAAAAAAAAAA1' }),
    ],
    [
      'an ID that isn’t an auto ID',
      new AppError('REQUEST_ALREADY_OPEN', 'x', { purchaseRequestId: 'alice@example.com' }),
    ],
    [
      'a time that isn’t a whole number',
      new AppError('FOLLOW_UP_TOO_SOON', 'x', { availableAtMs: 1.5 }),
    ],
    ['seconds out of range', new AppError('RATE_LIMITED', 'count', { retryAfterSeconds: 86_401 })],
  ])('drops %s (D-125)', async (_label, thrown) => {
    limiter.check.mockRejectedValue(thrown);
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect(error.details).toBeUndefined();
  });
});

describe('definition-time guards', () => {
  const schema = z.strictObject({ companyId: z.string() });

  it.each(['read', 'write', 'export', 'billing'] as const)(
    'refuses a %s operation that is not company-scoped (access modes are per company, D-059)',
    (operationClass) => {
      const define = createCallableDefiner(
        { op: { operationClass, auth: 'required' } },
        resolverEntitlement,
      );
      expect(() => define({ name: 'op', input: schema, handler: () => null })).toThrow(
        /must be company-scoped/,
      );
    },
  );

  it('allows a non-company-scoped account operation', () => {
    const define = createCallableDefiner(
      { op: { operationClass: 'account', auth: 'required' } },
      resolverEntitlement,
    );
    expect(() => define({ name: 'op', input: schema, handler: () => null })).not.toThrow();
  });

  it('refuses a company-scoped operation that allows anonymous callers', () => {
    const define = createCallableDefiner(
      {
        op: {
          operationClass: 'account',
          auth: 'public',
          company: { capability: 'view_inventory' },
        },
      },
      resolverEntitlement,
    );
    expect(() => define({ name: 'op', input: schema, handler: () => null })).toThrow(
      /must require auth/,
    );
  });

  it('refuses a company-scoped operation whose input has no companyId', () => {
    const define = createCallableDefiner(
      {
        op: {
          operationClass: 'account',
          auth: 'required',
          company: { capability: 'view_inventory' },
        },
      },
      resolverEntitlement,
    );
    expect(() =>
      define({ name: 'op', input: z.strictObject({ id: z.string() }), handler: () => null }),
    ).toThrow(/must take a companyId/);
  });
});
