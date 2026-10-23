import type { Transaction } from 'firebase-admin/firestore';

import { db } from './admin';

/**
 * Attempts for a transaction that many people may run on the same documents at once
 * (Firestore's default is 5). A burst on one item, one SKU or one name retries rather than
 * failing with INTERNAL (D-083, D-090): the emulator's lock timeouts used up 5 attempts for
 * `adjustStock` and, once, for ten parallel `createItem` calls with one SKU.
 */
export const CONTENDED_MAX_ATTEMPTS = 10;

/** `db().runTransaction` with CONTENDED_MAX_ATTEMPTS attempts. */
export function runContendedTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db().runTransaction(fn, { maxAttempts: CONTENDED_MAX_ATTEMPTS });
}
