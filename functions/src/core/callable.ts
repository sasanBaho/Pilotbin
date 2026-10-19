import { randomUUID } from 'node:crypto';

import type { OperationClass } from '@pilotbin/shared';
import { onCall, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
import type { z } from 'zod';

import { FUNCTIONS_REGION } from './config';
import { AppError, toHttpsError } from './errors';
import { logInfo, logUnexpected } from './logger';
import { OPERATION_MANIFEST, type OperationName } from './operation-manifest';
import { allowAllRateLimiter, type RateLimiter } from './rate-limit';

/** Caller identity, taken only from the verified ID token (never from input). */
export interface AuthContext {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** Raw `name` claim; validate before use. */
  name: unknown;
}

/** `auth: 'required'` callables get a non-null AuthContext: the wrapper is the only auth gate. */
type AuthFor<Name extends OperationName> =
  (typeof OPERATION_MANIFEST)[Name]['auth'] extends 'required' ? AuthContext : AuthContext | null;

export interface CallableContext<Name extends OperationName, Input> {
  input: Input;
  auth: AuthFor<Name>;
  requestId: string;
}

/** App Check: enforced everywhere except the local emulator (D-039). */
export function shouldEnforceAppCheck(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['FUNCTIONS_EMULATOR'] !== 'true';
}

/**
 * The Functions emulator runs with FIREBASE_DEBUG_MODE and `skipTokenVerification`, under which
 * firebase-functions decodes ID tokens without checking signatures. Refuse to serve if either
 * emulator or debug mode appears anywhere but the emulator with a demo- project (D-044).
 */
export function assertSafeRuntime(env: NodeJS.ProcessEnv = process.env): void {
  const emulator = env['FUNCTIONS_EMULATOR'] === 'true';
  const debug = env['FIREBASE_DEBUG_MODE'] === 'true';
  if (!emulator && !debug) return;
  const project = env['GCLOUD_PROJECT'] ?? '';
  if (!(emulator && project.startsWith('demo-'))) {
    throw new Error('Emulator/debug mode is only allowed in the emulator with a demo- project');
  }
}

export function callableOptions(env: NodeJS.ProcessEnv = process.env): CallableOptions {
  return { region: FUNCTIONS_REGION, enforceAppCheck: shouldEnforceAppCheck(env) };
}

/**
 * Entitlement step (D-032). Only `account` operations exist before the resolver (Phase 2) and
 * `withCompanyContext` (Phase 1 task 4); any other class is refused at definition time so no
 * company operation can ship without them.
 */
function assertEntitlementSupported(name: string, operationClass: OperationClass): void {
  if (operationClass !== 'account') {
    throw new Error(
      `Callable "${name}" has class "${operationClass}", which needs withCompanyContext and the entitlement resolver`,
    );
  }
}

function authFromRequest(request: CallableRequest): AuthContext | null {
  if (!request.auth) return null;
  const { token, uid } = request.auth;
  // verifyIdToken always yields a uid; an emulator-decoded junk token may not. Fail closed.
  if (typeof uid !== 'string' || uid === '') return null;
  return {
    uid,
    email: typeof token.email === 'string' ? token.email.toLowerCase() : null,
    emailVerified: token.email_verified === true,
    name: token['name'],
  };
}

interface Definition<Name extends OperationName, Schema extends z.ZodType, Result> {
  name: Name;
  input: Schema;
  handler: (context: CallableContext<Name, z.output<Schema>>) => Promise<Result> | Result;
  rateLimiter?: RateLimiter;
}

/**
 * The single entry pipeline for every callable: auth → input schema (unknown keys rejected) →
 * rate limit → entitlement → handler → stable error mapping. Class and auth mode come from the
 * operation manifest, so a handler cannot declare something the manifest does not say.
 */
export function defineCallable<Name extends OperationName, Schema extends z.ZodType, Result>(
  definition: Definition<Name, Schema, Result>,
) {
  const { name, input, handler, rateLimiter = allowAllRateLimiter } = definition;
  const { operationClass, auth: authMode } = OPERATION_MANIFEST[name];
  assertSafeRuntime();
  assertEntitlementSupported(name, operationClass);

  return onCall<unknown, Promise<Result>>(callableOptions(), async (request) => {
    const requestId = randomUUID();
    const auth = authFromRequest(request);
    const logContext = { requestId, operation: name, uid: auth?.uid ?? null };
    try {
      if (authMode === 'required' && auth === null) throw new AppError('UNAUTHENTICATED');
      const parsed = input.safeParse(request.data ?? {});
      if (!parsed.success) throw new AppError('INVALID_INPUT');
      await rateLimiter.check({ operation: name, uid: auth?.uid ?? null });
      // Safe: for 'required' callables a null auth was rejected above.
      const result = await handler({ input: parsed.data, auth: auth as AuthFor<Name>, requestId });
      logInfo('callable ok', { ...logContext, outcome: 'ok' });
      return result;
    } catch (error) {
      if (error instanceof AppError) {
        logInfo('callable rejected', { ...logContext, outcome: 'rejected', errorCode: error.code });
        throw toHttpsError(error.code);
      }
      logUnexpected(logContext, error);
      throw toHttpsError('INTERNAL');
    }
  });
}
