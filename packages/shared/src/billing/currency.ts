import type { BillingCurrency } from './catalog';

/**
 * Canada's IANA time zones (tzdb, including the old names still accepted as links). A company
 * whose saved time zone is one of these is billed in CAD; any other in USD (owner, D-178
 * follow-up: automatic currency, no customer choice).
 */
export const CANADIAN_TIME_ZONES: ReadonlySet<string> = new Set([
  // Newfoundland and Labrador
  'America/St_Johns',
  'America/Goose_Bay',
  // Atlantic
  'America/Halifax',
  'America/Glace_Bay',
  'America/Moncton',
  'America/Blanc-Sablon',
  // Eastern
  'America/Toronto',
  'America/Montreal',
  'America/Nipigon',
  'America/Thunder_Bay',
  'America/Iqaluit',
  'America/Pangnirtung',
  'America/Atikokan',
  'America/Coral_Harbour',
  // Central
  'America/Winnipeg',
  'America/Rainy_River',
  'America/Resolute',
  'America/Rankin_Inlet',
  'America/Regina',
  'America/Swift_Current',
  // Mountain
  'America/Edmonton',
  'America/Cambridge_Bay',
  'America/Yellowknife',
  'America/Inuvik',
  'America/Creston',
  'America/Dawson_Creek',
  'America/Fort_Nelson',
  // Pacific and Yukon
  'America/Vancouver',
  'America/Whitehorse',
  'America/Dawson',
  // The old Canada/* names
  'Canada/Atlantic',
  'Canada/Central',
  'Canada/Eastern',
  'Canada/Mountain',
  'Canada/Newfoundland',
  'Canada/Pacific',
  'Canada/Saskatchewan',
  'Canada/Yukon',
]);

/**
 * The currency a company is billed in, from its saved time zone (Settings → Company → Time
 * zone): CAD for a Canadian zone, USD for anything else, including no zone. The one rule the
 * billing page and createCheckoutSession share. A company already billed by Stripe keeps its
 * customer's currency instead (Stripe fixes it after the first subscription): see
 * `effectiveBillingCurrency`.
 */
export function billingCurrencyForTimeZone(timeZone: string | null | undefined): BillingCurrency {
  return typeof timeZone === 'string' && CANADIAN_TIME_ZONES.has(timeZone) ? 'cad' : 'usd';
}

/** The currency fixed by Stripe, when there is one, wins over the time zone. */
export function effectiveBillingCurrency(
  fixed: BillingCurrency | null | undefined,
  timeZone: string | null | undefined,
): BillingCurrency {
  return fixed ?? billingCurrencyForTimeZone(timeZone);
}
