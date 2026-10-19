import { randomUUID } from 'node:crypto';

import type { OperationClass } from '@pilotbin/shared';
import { onCall, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { withCompanyContext, type CompanyContext } from './company-context';
import { FUNCTIONS_REGION } from './config';
import { AppError, toHttpsError } from './errors';
import { logInfo, logUnexpected, type LogContext } from './logger';
import {
  OPERATION_MANIFEST,
  type OperationManifest,
  type OperationSpec,
} from './operation-manifest';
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
type AuthFor<Spec extends OperationSpec> = Spec['auth'] extends 'required'
  ? AuthContext
  : AuthContext | null;

/** Company-scoped callables get the verified CompanyContext; others get none. */
type CompanyFor<Spec extends OperationSpec> = Spec extends { company: object }
  ? { company: CompanyContext }
  : { company?: never };

export type CallableContext<Spec extends OperationSpec, Input> = {
  input: Input;
  auth: AuthFor<Spec>;
  requestId: string;
} & CompanyFor<Spec>;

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

/** Which operation classes a definer may serve (the entitlement step, D-032). */
export interface EntitlementStep {
  supportsClass(operationClass: OperationClass): boolean;
}

/**
 * Phase 1 entitlement step (D-032, D-047). The resolver arrives in Phase 2; until then only
 * `account` operations, which ARCHITECTURE §7.3 allows in every access mode, can be defined.
 * Any other class is refused at definition time, so no read/write/export/billing callable can
 * ship without entitlement enforcement.
 */
export const phase1Entitlement: EntitlementStep = {
  supportsClass: (operationClass) => operationClass === 'account',
};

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

interface Definition<
  Spec extends OperationSpec,
  Name extends string,
  Schema extends z.ZodType,
  Result,
> {
  name: Name;
  input: Schema;
  handler: (context: CallableContext<Spec, z.output<Schema>>) => Promise<Result> | Result;
  rateLimiter?: RateLimiter;
}

function assertDefinable(
  name: string,
  spec: OperationSpec,
  input: z.ZodType,
  step: EntitlementStep,
) {
  if (!step.supportsClass(spec.operationClass)) {
    throw new Error(
      `Callable "${name}" has class "${spec.operationClass}", which needs the entitlement resolver (Phase 2)`,
    );
  }
  if (spec.company === undefined) return;
  if (spec.auth !== 'required') {
    throw new Error(`Company-scoped callable "${name}" must require auth`);
  }
  if (!(input instanceof z.ZodObject) || !('companyId' in input.shape)) {
    throw new Error(`Company-scoped callable "${name}" must take a companyId input`);
  }
}

/**
 * Builds `defineCallable` for one manifest. Production code uses only `defineCallable` below
 * (ESLint forbids importing this elsewhere); the test probe (D-032) binds its own manifest.
 *
 * Pipeline: auth → input schema (unknown keys rejected) → rate limit → company context
 * (membership, status, role → capability) → entitlement → handler → stable error mapping.
 * Class, auth mode, and company capability come from the manifest, so a handler cannot
 * declare something the manifest does not say.
 */
export function createCallableDefiner<Manifest extends OperationManifest>(
  manifest: Manifest,
  entitlement: EntitlementStep,
) {
  return function define<Name extends keyof Manifest & string, Schema extends z.ZodType, Result>(
    definition: Definition<Manifest[Name], Name, Schema, Result>,
  ) {
    const { name, input, handler, rateLimiter = allowAllRateLimiter } = definition;
    const spec = manifest[name];
    if (spec === undefined) throw new Error(`Callable "${name}" is not in the operation manifest`);
    assertSafeRuntime();
    assertDefinable(name, spec, input, entitlement);

    return onCall<unknown, Promise<Result>>(callableOptions(), async (request) => {
      const requestId = randomUUID();
      const auth = authFromRequest(request);
      const log: LogContext = { requestId, operation: name, uid: auth?.uid ?? null };
      try {
        if (spec.auth === 'required' && auth === null) throw new AppError('UNAUTHENTICATED');
        const parsed = input.safeParse(request.data ?? {});
        if (!parsed.success) throw new AppError('INVALID_INPUT');

        let company: CompanyContext | undefined;
        if (spec.company === undefined) {
          await rateLimiter.check({ operation: name, uid: auth?.uid ?? null });
        } else {
          if (auth === null) throw new AppError('UNAUTHENTICATED');
          const claimed = (parsed.data as { companyId: unknown }).companyId;
          await rateLimiter.check({
            operation: name,
            uid: auth.uid,
            ...(typeof claimed === 'string' ? { companyId: claimed } : {}),
          });
          company = await withCompanyContext(auth, claimed, spec.company.capability);
          log.companyId = company.companyId;
        }

        // Safe: a null auth for 'required' and a missing company context were rejected above.
        const context = { input: parsed.data, auth, requestId, company } as CallableContext<
          Manifest[Name],
          z.output<Schema>
        >;
        const result = await handler(context);
        logInfo('callable ok', { ...log, outcome: 'ok' });
        return result;
      } catch (error) {
        if (error instanceof AppError) {
          logInfo('callable rejected', {
            ...log,
            outcome: 'rejected',
            errorCode: error.code,
            ...(error.reason === undefined ? {} : { reason: error.reason }),
          });
          throw toHttpsError(error.code);
        }
        logUnexpected(log, error);
        throw toHttpsError('INTERNAL');
      }
    });
  };
}

/** The only way production code defines a callable. */
export const defineCallable = createCallableDefiner(OPERATION_MANIFEST, phase1Entitlement);
