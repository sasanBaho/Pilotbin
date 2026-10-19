import type { OperationClass } from '@pilotbin/shared';

/**
 * Every callable, its entitlement class (ARCHITECTURE §7.3), and whether it needs a signed-in
 * caller (D-032). `defineCallable` reads from here, and a test fails if `src/index.ts` exports a
 * callable that is missing (or lists one that is not exported).
 */
export const OPERATION_MANIFEST = {
  /** Health check proving packages/shared is bundled (Spike A); touches no data. */
  ping: { operationClass: 'account', auth: 'public' },
  /** Creates/refreshes the caller's own users/{uid} (D-033). */
  ensureProfile: { operationClass: 'account', auth: 'required' },
} as const satisfies Record<
  string,
  { operationClass: OperationClass; auth: 'public' | 'required' }
>;

export type OperationName = keyof typeof OPERATION_MANIFEST;
