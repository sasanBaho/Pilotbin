/**
 * Calendar days and months in a company's IANA time zone (D-100, D-101), with the platform's Intl
 * only. A day key is "YYYY-MM-DD" as the company's calendar reads it; boundaries are the exact
 * instants (epoch ms) at which a local day or month begins, so a Firestore range on a timestamp
 * covers exactly that local period, daylight-saving changes included.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

function parts(ms: number, timeZone: string) {
  const out: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return {
    year: out['year'] ?? 0,
    month: out['month'] ?? 1,
    day: out['day'] ?? 1,
    hour: out['hour'] ?? 0,
    minute: out['minute'] ?? 0,
    second: out['second'] ?? 0,
  };
}

/** How far the zone's wall clock is ahead of UTC at `ms`, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const p = parts(ms, timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - (ms - (ms % 1000));
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** The local calendar day of `ms` in the zone, as "YYYY-MM-DD". */
export function zonedDayKey(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

function parseKey(key: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (match === null) throw new Error(`Not a day key: ${key}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** The day after (or `days` after) a day key, on the calendar alone. */
export function addDays(key: string, days: number): string {
  const { year, month, day } = parseKey(key);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/**
 * The instant the local day `key` begins in the zone. Usually local midnight; where a
 * daylight-saving change skips midnight, the first local time that exists that day.
 */
export function zonedDayStart(key: string, timeZone: string): number {
  const { year, month, day } = parseKey(key);
  const wallMidnight = Date.UTC(year, month - 1, day);
  // Two passes: the offset at the guess, then at the corrected instant (a change near midnight).
  let guess = wallMidnight - offsetAt(wallMidnight, timeZone);
  guess = wallMidnight - offsetAt(guess, timeZone);
  // A skipped midnight lands on the day before: the day begins at the change, which is on a
  // quarter hour everywhere.
  const step = 15 * 60 * 1000;
  for (let i = 0; i < 16 && zonedDayKey(guess, timeZone) !== key; i += 1) {
    guess = Math.floor(guess / step) * step + step;
  }
  return guess;
}

/** The instant the local month (1–12) of `year` begins in the zone. */
export function zonedMonthStart(year: number, month: number, timeZone: string): number {
  const d = new Date(Date.UTC(year, month - 1, 1));
  return zonedDayStart(`${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-01`, timeZone);
}
