/**
 * The seventh of all items each integrity run reads whatever their updatedAt (D-092), so a change
 * that bypassed the item's updatedAt (a console edit) is found within seven runs: 3½ days at two
 * runs a day (D-175).
 *
 * Item IDs from createItem are 20 base62 characters derived from SHA-256, so their first
 * character is spread evenly over 0-9, A-Z, a-z. The ranges split that alphabet, in Firestore's
 * order (byte order: digits, then capitals, then lower case), into seven contiguous blocks. The
 * first range has no lower bound and the last no upper bound, so every possible ID, from any
 * creation path, falls in exactly one range: no new field, no new index.
 */
export const ROTATION_SLOTS = 7;
/** A run's slot: the 12-hour UTC block it starts in, so two runs a day read different sevenths. */
export const ROTATION_SLOT_MS = 12 * 60 * 60 * 1000;
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Where each range starts in ALPHABET: blocks of 9, 9, 9, 9, 9, 9 and 8 characters. */
const STARTS = [0, 9, 18, 27, 36, 45, 54];

export interface IdRange {
  /** Inclusive lower bound; null = from the very first ID. */
  from: string | null;
  /** Exclusive upper bound; null = to the very last ID. */
  to: string | null;
}

export const ROTATION_RANGES: readonly IdRange[] = STARTS.map((start, i) => ({
  from: i === 0 ? null : (ALPHABET[start] ?? null),
  to: i === STARTS.length - 1 ? null : (ALPHABET[STARTS[i + 1] ?? 0] ?? null),
}));

/**
 * This run's range: the 12-hour UTC slot number modulo 7. The Toronto runs (03:15 and 15:15) are
 * 07:15 and 19:15 UTC in summer, 08:15 and 20:15 in winter: one in each slot of a UTC day.
 */
export function rangeForRun(nowMs: number): { index: number; range: IdRange } {
  const index = Math.floor(nowMs / ROTATION_SLOT_MS) % ROTATION_SLOTS;
  return { index, range: ROTATION_RANGES[index] ?? { from: null, to: null } };
}

/** Whether an ID falls in a range, in the same order Firestore uses for ASCII IDs. */
export function inRange(id: string, range: IdRange): boolean {
  return (range.from === null || id >= range.from) && (range.to === null || id < range.to);
}
