import { unsafe } from './read-error';

/** §3: 60 s of reading, in a function with 1 GiB. */
export const READ_TIME_MS = 60_000;
/** Characters kept from a file in all (shared strings and cells): about 120 MB as UTF-16. */
export const READ_MAX_CHARS = 60_000_000;

export interface ReadBudget {
  /** Throws `IMPORT_FILE_UNSAFE` once the reading time is spent. Called after every chunk. */
  check(): void;
  /** Counts characters kept; throws once the file has kept too many. */
  keep(chars: number): void;
}

/**
 * The reading budget (§3): a deadline and a cap on what is kept. Over either, the file is refused
 * as unsafe, whatever it was doing.
 */
export function createReadBudget({
  timeMs = READ_TIME_MS,
  maxChars = READ_MAX_CHARS,
  now = Date.now,
}: { timeMs?: number; maxChars?: number; now?: () => number } = {}): ReadBudget {
  const deadline = now() + timeMs;
  let kept = 0;
  return {
    check() {
      if (now() > deadline) throw unsafe('time_budget');
    },
    keep(chars) {
      kept += chars;
      if (kept > maxChars) throw unsafe('memory_budget');
    },
  };
}
