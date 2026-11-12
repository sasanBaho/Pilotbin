/**
 * Running one test file in parts, each with fresh emulators (D-088 follow-up). The Functions
 * emulator starts a worker per function it calls and never stops them, so a file that calls
 * every function (tenant isolation) held ~65 workers at once and ran a CI runner out of memory.
 * scripts/run-emulator-suite.mjs runs such a file once per part, setting `<NAME>=i/n`.
 *
 * A test's part comes from a hash of its name, never from its position in a list, so adding,
 * removing or reordering other operations never moves it to another part.
 */

export interface Part {
  /** 1-based. */
  index: number;
  count: number;
}

/** The whole file, as one part: the default when the variable isn't set (a run by hand). */
export const WHOLE: Part = { index: 1, count: 1 };

/** `"2/3"` → part 2 of 3; unset → the whole file. Anything else is an error, never a silent skip. */
export function partFromEnv(value: string | undefined): Part {
  if (value === undefined || value === '') return WHOLE;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (match === null || index > count) {
    throw new Error(`A part must look like "2/3" (part 2 of 3), not "${value}".`);
  }
  return { index, count };
}

/** FNV-1a (32-bit) of the name: stable across runs, machines and Node versions. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** The part (1-based) a test named `name` runs in, out of `count`. */
export function partOf(name: string, count: number): number {
  return (fnv1a(name) % count) + 1;
}

/** Whether `name` runs in `part`. */
export const inPart = (name: string, part: Part): boolean =>
  partOf(name, part.count) === part.index;
