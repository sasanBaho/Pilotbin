/**
 * For tests that fire a burst of parallel callable calls (races). Each concurrent call starts its
 * own Functions-emulator worker, which loads the whole functions bundle, and the calls then
 * contend on one document. On a 2-core CI runner that took past the 20 s default (rate limit,
 * uniqueness guards); locally they take 3–13 s. The bursts keep their size: the race is the test.
 */
export const RACE_TIMEOUT_MS = 120_000;

/**
 * The 25-user stock race (TEST_STRATEGY §6, D-083): 25 transactions queue on one item document,
 * each a separate emulator worker; the 2-core CI runner is several times slower than a laptop.
 */
export const BIG_RACE_TIMEOUT_MS = 300_000;
