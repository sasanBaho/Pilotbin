import { randomUUID } from 'node:crypto';

import type { OperationClass } from '@pilotbin/shared';
import type { SecretParam } from 'firebase-functions/params';
import { onCall, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
import { z } from 'zod';

import { withCompanyContext, type CompanyContext } from './company-context';
import { FUNCTIONS_REGION } from './config';
import { assertEntitlement } from './entitlement';
import { AppError, RATE_LIMIT_CAUSES, RateLimitedError } from './errors';
import { toHttpsError } from './https-error';
import { logInfo, logUnexpected, type LogContext } from './logger';
import {
  OPERATION_MANIFEST,
  type OperationManifest,
  type OperationSpec,
} from './operation-manifest';
import { allowAllRateLimiter, firestoreUserRateLimiter, type RateLimiter } from './rate-limit';

/** Caller identity, taken only from the verified ID token (never from input). */
export interface AuthContext {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** Raw `name` claim; validate before use. */
  name: unknown;
  /**
   * `auth_time` (seconds since epoch): when the user last signed in with a credential, not when
   * the token was refreshed. null when absent or not a number (D-064 treats that as stale).
   */
  authTime: number | null;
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
  /**
   * Public callables only: the caller's address as Google's front end saw it (`rawRequest.ip`).
   * The site forms hash it with a secret salt; it is never stored or logged.
   */
  clientIp?: string;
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

/**
 * `limited-use` (the site forms, marketing-site.md §4) also consumes each App Check token, so a
 * captured one cannot be replayed; only where App Check is enforced, as the emulator sends none.
 */
export function callableOptions(
  env: NodeJS.ProcessEnv = process.env,
  appCheck: 'standard' | 'limited-use' = 'standard',
): CallableOptions {
  const enforceAppCheck = shouldEnforceAppCheck(env);
  return {
    region: FUNCTIONS_REGION,
    enforceAppCheck,
    ...(appCheck === 'limited-use' && enforceAppCheck ? { consumeAppCheckToken: true } : {}),
  };
}

/**
 * The entitlement step (D-032, D-059): runs after the company context for every company-scoped
 * operation and throws ENTITLEMENT_READ_ONLY / ENTITLEMENT_BLOCKED when the company's access mode
 * does not allow the operation's class.
 */
export interface EntitlementStep {
  check(context: CompanyContext, operationClass: OperationClass): Promise<void>;
}

/** Production step: the access-mode resolver over billing/subscription (D-059). */
export const resolverEntitlement: EntitlementStep = {
  check: (context, operationClass) => assertEntitlement(context, operationClass),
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
    authTime:
      typeof token.auth_time === 'number' && Number.isFinite(token.auth_time)
        ? token.auth_time
        : null,
  };
}

/** The address the emulator stands in with: its requests carry none. Never used in the cloud. */
export const EMULATOR_CLIENT_IP = 'emulator';

const ADDRESS = /^[0-9A-Fa-f:.]{2,45}$/;

/**
 * The caller's address, for the site forms' per-IP limit (marketing-site.md §4). Google's front
 * end appends the address it saw as the LAST X-Forwarded-For entry and keeps whatever the caller
 * sent before it, so only the last entry can be trusted: Express's `rawRequest.ip` under
 * `trust proxy` is the first, which a caller can forge. Without the header, `rawRequest.ip`; in
 * the emulator, which has neither, a fixed stand-in.
 */
export function clientIpOf(
  request: Pick<CallableRequest, 'rawRequest'>,
  env: NodeJS.ProcessEnv = process.env,
): { clientIp?: string } {
  const raw = request.rawRequest as { ip?: unknown; headers?: Record<string, unknown> } | undefined;
  const forwarded = raw?.headers?.['x-forwarded-for'];
  const last = typeof forwarded === 'string' ? forwarded.split(',').at(-1)?.trim() : undefined;
  const ip = last !== undefined && last !== '' ? last : raw?.ip;
  if (typeof ip === 'string' && ADDRESS.test(ip)) return { clientIp: ip };
  return env['FUNCTIONS_EMULATOR'] === 'true' ? { clientIp: EMULATOR_CLIENT_IP } : {};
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
  /** Secret Manager secrets bound to this function only (SECURITY §10). */
  secrets?: SecretParam[];
  /**
   * More memory or time than the default, for one function (startParse: 1 GiB, 120 s, D-143), and
   * one request per instance where a request may use most of the memory (exportData, D-173).
   */
  runtime?: Pick<CallableOptions, 'memory' | 'timeoutSeconds' | 'concurrency'>;
  /** `limited-use`: each App Check token is accepted once (the site forms); see callableOptions. */
  appCheck?: 'standard' | 'limited-use';
}

function assertDefinable(name: string, spec: OperationSpec, input: z.ZodType) {
  // Access modes are per company: anything but `account` must name the company it acts on.
  if (spec.operationClass !== 'account' && spec.company === undefined) {
    throw new Error(
      `Callable "${name}" has class "${spec.operationClass}" and must be company-scoped (D-059)`,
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
  defaultRateLimiter: RateLimiter = allowAllRateLimiter,
) {
  return function define<Name extends keyof Manifest & string, Schema extends z.ZodType, Result>(
    definition: Definition<Manifest[Name], Name, Schema, Result>,
  ) {
    const {
      name,
      input,
      handler,
      rateLimiter = defaultRateLimiter,
      secrets,
      runtime,
      appCheck = 'standard',
    } = definition;
    const spec = manifest[name];
    if (spec === undefined) throw new Error(`Callable "${name}" is not in the operation manifest`);
    assertSafeRuntime();
    assertDefinable(name, spec, input);

    const options: CallableOptions = {
      ...callableOptions(process.env, appCheck),
      ...(secrets === undefined ? {} : { secrets }),
      ...runtime,
    };
    return onCall<unknown, Promise<Result>>(options, async (request) => {
      const requestId = randomUUID();
      const auth = authFromRequest(request);
      const log: LogContext = { requestId, operation: name, uid: auth?.uid ?? null };
      try {
        if (spec.auth === 'required' && auth === null) throw new AppError('UNAUTHENTICATED');
        // A limited-use token seen before: Firebase verifies it but leaves refusing to us.
        if (appCheck === 'limited-use' && request.app?.alreadyConsumed === true) {
          throw new AppError('UNAUTHENTICATED', 'app_check_token_reused');
        }
        // D-066: one per-user budget, keyed only on the verified uid, before input validation so
        // invalid and refused requests count too. Company-scoped quotas run inside the business
        // transaction, after the membership check, keyed on the verified company.
        await rateLimiter.check({ operation: name, uid: auth?.uid ?? null, requestId });
        const parsed = input.safeParse(request.data ?? {});
        if (!parsed.success) throw new AppError('INVALID_INPUT');

        let company: CompanyContext | undefined;
        if (spec.company !== undefined) {
          if (auth === null) throw new AppError('UNAUTHENTICATED');
          const claimed = (parsed.data as { companyId: unknown }).companyId;
          company = await withCompanyContext(auth, claimed, spec.company.capability);
          log.companyId = company.companyId;
          await entitlement.check(company, spec.operationClass);
        }

        // Safe: a null auth for 'required' and a missing company context were rejected above.
        const context = {
          input: parsed.data,
          auth,
          requestId,
          company,
          ...(spec.auth === 'public' ? clientIpOf(request) : {}),
        } as CallableContext<Manifest[Name], z.output<Schema>>;
        const result = await handler(context);
        logInfo('callable ok', { ...log, outcome: 'ok' });
        return result;
      } catch (error) {
        if (error instanceof AppError) {
          logInfo('callable rejected', rejectionLog(log, error));
          throw toHttpsError(error.code, error.details);
        }
        logUnexpected(log, error);
        throw toHttpsError('INTERNAL');
      }
    });
  };
}

/**
 * The log entry of an expected rejection, with the usual context (requestId, operation, uid).
 * RATE_LIMITED (D-066) logs only a fixed reason (`count` | `contention`) and the limit's name: any
 * other reason is dropped, so a free-text reason (such as a counter ID) can never reach the log.
 */
export function rejectionLog(log: LogContext, error: AppError): LogContext {
  const entry: LogContext = { ...log, outcome: 'rejected', errorCode: error.code };
  if (error.code === 'RATE_LIMITED') {
    if (
      error instanceof RateLimitedError &&
      (RATE_LIMIT_CAUSES as readonly string[]).includes(error.reason)
    ) {
      entry.reason = error.reason;
      entry.limit = error.limit;
    }
    return entry;
  }
  if (error.reason !== undefined) entry.reason = error.reason;
  return entry;
}

/** The only way production code defines a callable. */
export const defineCallable = createCallableDefiner(
  OPERATION_MANIFEST,
  resolverEntitlement,
  firestoreUserRateLimiter,
);
