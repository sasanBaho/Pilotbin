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

/**
 * The zone's wall clock at `ms`, written as if it were UTC (epoch ms): what a spreadsheet's date
 * and time cell shows for that instant in the company's zone (D-173).
 */
export function zonedWallMs(ms: number, timeZone: string): number {
  return ms + offsetAt(ms, timeZone);
}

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
 * The day `months` calendar months from `key`, kept within the month: 31 May minus 3 months is
 * 28 or 29 February (D-173's periods).
 */
export function addMonths(key: string, months: number): string {
  const { year, month, day } = parseKey(key);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${pad(first.getUTCFullYear(), 4)}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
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

/**
 * The instant a local date and wall-clock time ("HH:MM", 24-hour) mean in the zone (Phase 6's
 * arrival estimate). A time that happens twice that day (the clocks go back) is its first
 * occurrence; a time the clocks skip (they go forward) counts from the change.
 */
export function zonedWallTime(key: string, time: string, timeZone: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (match === null) throw new Error(`Not a time: ${time}`);
  const { year, month, day } = parseKey(key);
  const wall = Date.UTC(year, month - 1, day, Number(match[1]), Number(match[2]));
  // The zone's offsets a day either side: equal on most days, two around a change.
  const candidates = [-1, 1].map((side) => wall - offsetAt(wall + side * 86_400_000, timeZone));
  const exact = candidates.filter((ms) => ms + offsetAt(ms, timeZone) === wall);
  if (exact.length > 0) return Math.min(...exact);
  // Skipped: the change lies between the two readings; changes fall on a quarter hour.
  const step = 15 * 60 * 1000;
  const from = Math.min(...candidates);
  const before = offsetAt(from, timeZone);
  let at = Math.floor(from / step) * step;
  for (let i = 0; i < 16 && offsetAt(at, timeZone) === before; i += 1) at += step;
  return at;
}
