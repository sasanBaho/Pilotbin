/**
 * The Cloud Tasks functions src/index.ts exports besides the callables and the scheduled jobs
 * (D-153). Each is private: only its own queue invokes it (no `invoker`, so no allUsers), never a
 * client. The queue settings are fixed here so a test can pin them.
 *
 * importChunk (D-133 §7):
 * - **Retries:** 5 attempts, backoff from 10 s doubling to 5 minutes. A row document's transaction
 *   is all or nothing and a repeated task writes nothing twice, so retrying is always safe; after
 *   the fifth failure the handler pauses the job (Resume) instead of dropping it.
 * - **Rate:** at most 10 tasks at once and 5 started a second, across all companies. One import's
 *   tasks run one after another anyway (each enqueues the next), so this only bounds how many
 *   companies' commits write at the same moment: 10 × 4 documents × 50 rows stays far under
 *   Firestore's write limits, and the cost of a burst stays small.
 * - **Time and memory:** 300 s and 1 GiB. A task commits at most 4 documents (a few seconds); the
 *   last one also reads the file again for the final problem report, as startParse does (1 GiB).
 */
export const TASK_FUNCTIONS = {
  importChunk: {
    retryConfig: { maxAttempts: 5, minBackoffSeconds: 10, maxBackoffSeconds: 300, maxDoublings: 5 },
    rateLimits: { maxConcurrentDispatches: 10, maxDispatchesPerSecond: 5 },
    timeoutSeconds: 300,
    memory: '1GiB',
  },
} as const;
