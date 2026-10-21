import {
  platformConfigDocSchema,
  RATE_LIMIT_TTL_GRACE_MS,
  RATE_LIMITS,
  rateLimitCounterDocSchema,
  rateLimitCounterId,
  rateLimitSubject,
  retryAfterSeconds,
  systemClock,
  windowIndex,
  type Clock,
  type PlatformConfigDoc,
  type RateLimitName,
} from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import { db } from './admin';
import { AppError, RateLimitedError, type RateLimitCause } from './errors';

export type RateLimitsConfig = PlatformConfigDoc['rateLimits'];

/** The general per-user check the callable wrapper runs (D-066). */
export interface RateLimitKey {
  operation: string;
  /** Verified uid from the ID token; null for public callables (not counted). */
  uid: string | null;
  requestId: string;
}

export interface RateLimiter {
  check(key: RateLimitKey): Promise<void>;
}

/** Allows everything: unit tests of the wrapper, and the test probe codebase. */
export const allowAllRateLimiter: RateLimiter = {
  check: () => Promise.resolve(),
};

function configRef(): DocumentReference {
  return db().doc('platformConfig/global');
}

/** RATE_LIMITED with the seconds until the window ends; the only error detail a callable sends. */
export function rateLimited(
  limit: RateLimitName,
  nowMs: number,
  cause: RateLimitCause = 'count',
): RateLimitedError {
  return new RateLimitedError(limit, cause, retryAfterSeconds(nowMs, RATE_LIMITS[limit].windowMs));
}

function parseRateLimits(data: unknown): RateLimitsConfig {
  const parsed = platformConfigDocSchema.safeParse(data);
  // Fail closed (D-031): a missing or malformed config is a deploy mistake, not a passing error.
  if (!parsed.success) throw new AppError('INTERNAL', 'platform_config_unavailable');
  return parsed.data.rateLimits;
}

/** The limits inside a business transaction (createCompany, invites). */
export async function readRateLimitsInTransaction(tx: Transaction): Promise<RateLimitsConfig> {
  const snapshot = await tx.get(configRef());
  return parseRateLimits(snapshot.exists ? snapshot.data() : undefined);
}

/** What a transaction read for one counter; consumeCounter writes it back. */
export interface CounterState {
  ref: DocumentReference;
  limit: RateLimitName;
  subject: string;
  count: number;
  windowStartMs: number;
  nowMs: number;
}

/**
 * Reads the current window's counter for `limit` and the verified subject, inside the caller's
 * transaction (reads must precede writes). A malformed counter fails closed.
 */
export async function readCounter(
  tx: Transaction,
  limit: RateLimitName,
  subjectId: string,
  nowMs: number,
): Promise<CounterState> {
  const { windowMs, subject: kind } = RATE_LIMITS[limit];
  const subject = rateLimitSubject(kind, subjectId);
  const index = windowIndex(nowMs, windowMs);
  const ref = db().doc(`rateLimits/${rateLimitCounterId(limit, subject, index)}`);
  const snapshot = await tx.get(ref);
  let count = 0;
  if (snapshot.exists) {
    const parsed = rateLimitCounterDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'rate_counter_unreadable');
    count = parsed.data.count;
  }
  return { ref, limit, subject, count, windowStartMs: index * windowMs, nowMs };
}

/**
 * Refuses with RATE_LIMITED when the window is full, writing nothing; otherwise counts one more.
 * Called after every read of the transaction.
 */
export function consumeCounter(tx: Transaction, state: CounterState, max: number): void {
  if (state.count >= max) throw rateLimited(state.limit, state.nowMs);
  const windowEnd = state.windowStartMs + RATE_LIMITS[state.limit].windowMs;
  tx.set(
    state.ref,
    rateLimitCounterDocSchema.parse({
      limit: state.limit,
      subject: state.subject,
      windowStart: Timestamp.fromMillis(state.windowStartMs),
      count: state.count + 1,
      expiresAt: Timestamp.fromMillis(windowEnd + RATE_LIMIT_TTL_GRACE_MS),
    }),
  );
}

/** How a failed limiter transaction is treated (D-066, owner amendment). */
export type LimiterFailure = 'contention' | 'infrastructure' | 'other';

export function classifyLimiterFailure(error: unknown): LimiterFailure {
  const code = (error as { code?: unknown } | null)?.code;
  // gRPC 10 ABORTED: transaction contention, including retries exhausted.
  if (code === 10 || code === 'aborted' || code === 'ABORTED') return 'contention';
  // gRPC 14 UNAVAILABLE, 4 DEADLINE_EXCEEDED: Firestore itself could not answer.
  if (code === 14 || code === 4 || code === 'unavailable' || code === 'deadline-exceeded') {
    return 'infrastructure';
  }
  return 'other';
}

export interface UserRateLimiterDeps {
  clock: Clock;
  /** Config cache lifetime per function instance. */
  cacheMs: number;
}

/**
 * The general per-user limit (D-066): every authenticated call, of every callable, shares one
 * budget per uid per minute (read-style callables included). It runs in its own small
 * transaction before input validation, so refused and invalid requests count too; at the limit it
 * only reads, so refused requests add no writes.
 *
 * Failures: contention (ABORTED, retries exhausted) is treated as over the limit — a parallel
 * burst can never get past it. Only infrastructure errors (UNAVAILABLE, DEADLINE_EXCEEDED) fail
 * open, logged as ERROR with the requestId. Anything else propagates (INTERNAL).
 */
export function createUserRateLimiter(deps: UserRateLimiterDeps): RateLimiter {
  let cached: { at: number; value: RateLimitsConfig } | undefined;

  async function limits(nowMs: number): Promise<RateLimitsConfig> {
    if (cached !== undefined && nowMs - cached.at < deps.cacheMs) return cached.value;
    const snapshot = await configRef().get();
    const value = parseRateLimits(snapshot.exists ? snapshot.data() : undefined);
    cached = { at: nowMs, value };
    return value;
  }

  return {
    async check({ operation, uid, requestId }) {
      if (uid === null) return;
      const nowMs = deps.clock.now().getTime();
      try {
        // A malformed config is an AppError (fails closed); an unreachable one is infrastructure.
        const max = (await limits(nowMs)).writesPerMinutePerUser;
        await db().runTransaction(async (tx) => {
          const state = await readCounter(tx, 'writesPerMinutePerUser', uid, nowMs);
          consumeCounter(tx, state, max);
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        const failure = classifyLimiterFailure(error);
        if (failure === 'contention')
          throw rateLimited('writesPerMinutePerUser', nowMs, 'contention');
        if (failure === 'infrastructure') {
          logger.error('Rate limiter unavailable; request allowed (fail open)', {
            requestId,
            operation,
            errorCode: (error as { code?: unknown }).code as string | number,
          });
          return;
        }
        throw error;
      }
    },
  };
}

/** Production limiter. The emulator re-reads config on every call so tests can change limits. */
export const firestoreUserRateLimiter = createUserRateLimiter({
  clock: systemClock,
  cacheMs: process.env['FUNCTIONS_EMULATOR'] === 'true' ? 0 : 60_000,
});
