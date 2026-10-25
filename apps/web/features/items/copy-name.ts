import { ITEM_NAME_MAX, nameKey } from '@pilotbin/shared';

/**
 * The copy name for Duplicate (D-098). Pure, with no app imports, so the rules tests can build the
 * same lookup query (queries/copy-names-query.ts).
 */

/** "Name (copy)", "Name (copy 2)", …: a copy of a copy numbers from the same base. */
const COPY_SUFFIX = /\s*\(copy(?: (\d+))?\)$/i;

/** The name without a trailing "(copy)" or "(copy N)". */
export function copyBase(name: string): string {
  return name.trim().replace(COPY_SUFFIX, '').trim() || name.trim();
}

/**
 * The first of "Base (copy)", "Base (copy 2)", "Base (copy 3)", … whose key no item has, cut to
 * the name limit (the base is shortened, never the suffix). `taken` holds name keys (nameKey).
 */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  const base = copyBase(name);
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? ' (copy)' : ` (copy ${String(n)})`;
    const candidate = `${base.slice(0, ITEM_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}
