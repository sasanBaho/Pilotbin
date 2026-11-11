import { readPublicEnv } from '../../lib/env';

/**
 * The link a QR label holds (D-179): `<origin>/i/?id=<itemId>`. The item ID only: no company,
 * no name. It is the item's document ID (20 letters and digits, derived from a SHA-256), so it
 * says nothing on its own; the landing page needs sign-in and membership to open anything.
 */
export const ITEM_LINK_PATH = '/i/';
export const ITEM_LINK_PARAM = 'id';

const ITEM_ID = /^[A-Za-z0-9]{20}$/;

export function isItemId(value: unknown): value is string {
  return typeof value === 'string' && ITEM_ID.test(value);
}

/** The landing page's path with the ID, for redirects within the app. */
export function itemLinkPath(itemId: string): string {
  if (!isItemId(itemId)) throw new Error('itemLinkPath called with an invalid item ID');
  return `${ITEM_LINK_PATH}?${ITEM_LINK_PARAM}=${itemId}`;
}

/** The full link printed on a label. `origin` has no path (scanOrigin()). */
export function itemLinkUrl(origin: string, itemId: string): string {
  return `${origin}${itemLinkPath(itemId)}`;
}

/**
 * The item ID from the landing page's query. The query is untrusted: anything other than exactly
 * one well-formed ID (missing, repeated, malformed) is null. Other parameters are ignored.
 */
export function readItemLinkId(search: Pick<URLSearchParams, 'getAll'>): string | null {
  const values = search.getAll(ITEM_LINK_PARAM);
  if (values.length !== 1) return null;
  const [value] = values;
  return isItemId(value) ? value : null;
}

/**
 * Where printed labels point: the configured app address (as invite links, D-068), else this
 * page's origin, so labels printed on staging point at staging.
 */
export function scanOrigin(): string {
  try {
    return readPublicEnv().appUrl ?? window.location.origin;
  } catch {
    return window.location.origin;
  }
}
