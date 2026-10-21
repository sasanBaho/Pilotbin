import { isValidTimeZone } from '@pilotbin/shared';

/**
 * Used when this browser can't list its time zones (no Intl.supportedValuesOf): the Canadian
 * zones first in mind, then common ones elsewhere (D-068 decision 9). The current zone is always
 * added, so a company never loses its own.
 */
export const FALLBACK_TIME_ZONES = [
  'UTC',
  'America/St_Johns',
  'America/Halifax',
  'America/Moncton',
  'America/Toronto',
  'America/Winnipeg',
  'America/Regina',
  'America/Edmonton',
  'America/Vancouver',
  'America/Whitehorse',
  'America/Iqaluit',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Mexico_City',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
] as const;

/** This browser's own list, or null when it has none. */
export function supportedTimeZones(): readonly string[] | null {
  const list = (Intl as { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf;
  if (typeof list !== 'function') return null;
  try {
    return list.call(Intl, 'timeZone');
  } catch {
    return null;
  }
}

/** Sorted, valid, unique; always includes UTC and `current`. */
export function timeZoneOptions(
  current: string | null,
  supported: readonly string[] | null = supportedTimeZones(),
): string[] {
  const zones = new Set<string>(supported ?? FALLBACK_TIME_ZONES);
  zones.add('UTC');
  if (current !== null) zones.add(current);
  return [...zones].filter(isValidTimeZone).sort((a, b) => a.localeCompare(b));
}

/** "America/St_Johns" → "America/St Johns". */
export const timeZoneLabel = (zone: string) => zone.replaceAll('_', ' ');
