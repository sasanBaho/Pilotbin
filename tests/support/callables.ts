import { FUNCTIONS_REGION } from '@pilotbin/shared';

import { emulators, PROJECT_ID } from './emulators';

const REGION = FUNCTIONS_REGION;
const BASE = `http://${emulators.functions.host}:${String(emulators.functions.port)}/${PROJECT_ID}/${REGION}`;

export interface CallResult {
  status: number;
  body: {
    result?: unknown;
    /** `details`: only the one detail a few codes carry (functions/src/core/errors.ts). */
    error?: { status: string; message: string; details?: unknown };
  };
}

/**
 * Every call still running. A test that times out leaves its calls running in the Functions
 * emulator, transactions and all; the next test's clearFirestore then waits on their locks and
 * fails with "Transaction lock timeout" (the CI failure of fe13b4b). `settleCalls`, run after
 * every test (support/settle-calls.setup.ts), waits for them first.
 */
const inFlight = new Set<Promise<CallResult>>();

/** Calls a callable over the real wire protocol, optionally as a signed-in user. */
export function call(name: string, data: unknown, idToken?: string): Promise<CallResult> {
  const pending = send(name, data, idToken);
  inFlight.add(pending);
  const done = () => {
    inFlight.delete(pending);
  };
  pending.then(done, done);
  return pending;
}

async function send(name: string, data: unknown, idToken?: string): Promise<CallResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken !== undefined) headers['Authorization'] = `Bearer ${idToken}`;
  const res = await fetch(`${BASE}/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  });
  return { status: res.status, body: (await res.json()) as CallResult['body'] };
}

/** How long settleCalls waits at most: under the 30 s hook limit (vitest.config.ts). */
export const SETTLE_LIMIT_MS = 25_000;

/**
 * Waits until every call started so far has answered (or failed), at most `limitMs`. Returns how
 * many were still running when it started. A callable answers only after its transaction ended,
 * so none is left holding a lock.
 */
export async function settleCalls(limitMs: number = SETTLE_LIMIT_MS): Promise<number> {
  const pending = [...inFlight];
  if (pending.length === 0) return 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(pending),
    new Promise((resolve) => {
      timer = setTimeout(resolve, limitMs);
    }),
  ]);
  clearTimeout(timer);
  return pending.length;
}
