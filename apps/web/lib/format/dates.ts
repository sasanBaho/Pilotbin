/** "Thu 29 Oct" in the given IANA time zone (the company's), or the device's when null. */
export function formatShortDate(ms: number, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(timeZone === null ? {} : { timeZone }),
  }).format(new Date(ms));
}

/** "Wed 21 Oct, 14:05" (24-hour) in the given IANA time zone, or the device's when null. */
export function formatDateTime(ms: number, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone === null ? {} : { timeZone }),
  }).format(new Date(ms));
}
