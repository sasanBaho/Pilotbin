/** "Thu 29 Oct" in the given IANA time zone (the company's), or the device's when null. */
export function formatShortDate(ms: number, timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(timeZone === null ? {} : { timeZone }),
  }).format(new Date(ms));
}
