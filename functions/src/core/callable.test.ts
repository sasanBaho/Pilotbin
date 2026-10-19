import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ ensureProfile: vi.fn() }));
vi.mock('../features/profile/service/ensure-profile', () => service);
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), error: vi.fn() }));

import * as logger from 'firebase-functions/logger';

import { ensureProfile } from '../features/profile/handlers/ensure-profile';
import { ping } from '../features/health/handlers/ping';
import { assertSafeRuntime, callableOptions, shouldEnforceAppCheck } from './callable';
import { AppError } from './errors';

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
    expect(service.ensureProfile).toHaveBeenCalledWith({
      uid: 'alice',
      email: 'alice@example.com',
      emailVerified: true,
      name: undefined,
    });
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

  it('turns unexpected errors into INTERNAL without leaking their message or the input', async () => {
    service.ensureProfile.mockRejectedValue(new Error('db password is hunter2'));
    const error = await rejection(ensureProfile.run(request({}, alice)));
    expect([error.code, error.message, error.details]).toEqual(['internal', 'INTERNAL', undefined]);
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls);
    expect(logged).not.toContain('hunter2');
    expect(logged).not.toContain('alice@example.com');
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

  it('allows the emulator with a demo- project', () => {
    expect(() => {
      assertSafeRuntime({
        FUNCTIONS_EMULATOR: 'true',
        FIREBASE_DEBUG_MODE: 'true',
        GCLOUD_PROJECT: 'demo-pilotbin',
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
      region: 'northamerica-northeast2',
    });
    expect(callableOptions({ FUNCTIONS_EMULATOR: 'true' })).toMatchObject({
      enforceAppCheck: false,
    });
  });
});
