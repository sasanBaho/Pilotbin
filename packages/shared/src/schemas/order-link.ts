import { z } from 'zod';

/**
 * An item's order link (D-097, D-114): where to order it when it runs out, such as a shop's
 * product page. The server (and `orderLinkInputSchema`) accepts only an `https://` address of at
 * most 500 characters, with no spaces and no username or password in it, parsed and normalised by
 * the URL parser; everything else (`javascript:`, `data:`, `http:`, …) is refused. The app never
 * fetches it: it is only ever rendered as a link. Before checking and sending, the forms complete
 * what a person types (`completeOrderLink`, D-114): a bare address gets `https://`, and `http://`
 * becomes `https://`.
 */
export const ORDER_LINK_MAX = 500;

export const ORDER_LINK_MESSAGES = {
  tooLong: `Use at most ${String(ORDER_LINK_MAX)} characters.`,
  spaces: 'Remove the spaces from the address.',
  notHttps: 'Use a web address, like shop.example.com/item. Other kinds of links can’t be used.',
  credentials: 'Remove the username or password from the address.',
} as const;

export type OrderLinkProblem = keyof typeof ORDER_LINK_MESSAGES;

/**
 * The normalised address, or why it is refused. Leading and trailing spaces are trimmed; any
 * other whitespace or control character is refused before parsing, because the URL parser would
 * silently drop tabs and newlines. The raw text must itself start with `https://`: the parser
 * also accepts `https:x.com` and turns `\` into `/`, which a person wouldn't expect.
 */
export function normalizeOrderLink(
  input: string,
): { ok: true; href: string } | { ok: false; problem: OrderLinkProblem } {
  const raw = input.trim();
  if (raw.length > ORDER_LINK_MAX) return { ok: false, problem: 'tooLong' };
  if (/[\s\p{Cc}]/u.test(raw)) return { ok: false, problem: 'spaces' };
  if (!/^https:\/\//i.test(raw) || raw.includes('\\')) return { ok: false, problem: 'notHttps' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, problem: 'notHttps' };
  }
  if (url.protocol !== 'https:' || url.hostname === '') return { ok: false, problem: 'notHttps' };
  if (url.username !== '' || url.password !== '') return { ok: false, problem: 'credentials' };
  // Normalising can lengthen it (an IDN host in punycode, percent-encoding).
  if (url.href.length > ORDER_LINK_MAX) return { ok: false, problem: 'tooLong' };
  return { ok: true, href: url.href };
}

/**
 * What a person typed, completed into what the server takes (D-114), before it is checked: trimmed;
 * `http://` becomes `https://`; an address with no scheme (`shop.example.com/item`, `//shop…`) gets
 * `https://`. Anything with another scheme is left as typed, so the strict check still refuses it:
 * a scheme followed by `//` (`ftp://…`), or a known non-web one without (`javascript:`, `data:`,
 * `mailto:`, `tel:`, …). Anything else before a `:` is a host: `shop.example.com:8443`, and
 * `user:pass@shop.example.com`, which then gets the clearer "username or password" refusal.
 */
export function completeOrderLink(input: string): string {
  const raw = input.trim();
  if (raw === '' || /^https:\/\//i.test(raw)) return raw;
  if (/^http:\/\//i.test(raw)) return `https://${raw.slice('http://'.length)}`;
  if (raw.startsWith('//')) return `https:${raw}`;
  const scheme = /^([a-z][a-z0-9+.-]*):(\/\/)?/i.exec(raw);
  if (scheme !== null) {
    const name = (scheme[1] ?? '').toLowerCase();
    if (scheme[2] !== undefined || NON_WEB_SCHEMES.has(name)) return raw;
  }
  return `https://${raw}`;
}

/** Schemes written without `//` that are never a web address (left as typed, then refused). */
const NON_WEB_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'data',
  'blob',
  'file',
  'about',
  'mailto',
  'tel',
  'sms',
  'intent',
  'view-source',
]);

/** What a form or callable sends: checked, then stored as the normalised address. */
export const orderLinkInputSchema = z.string().transform((value, ctx) => {
  const result = normalizeOrderLink(value);
  if (result.ok) return result.href;
  ctx.addIssue({ code: 'custom', message: ORDER_LINK_MESSAGES[result.problem] });
  return z.NEVER;
});

/** What an item document holds: an address that is already exactly its normalised form. */
export const orderLinkStoredSchema = z.string().refine(
  (value) => {
    const result = normalizeOrderLink(value);
    return result.ok && result.href === value;
  },
  { error: 'Not a normalised order link.' },
);

/** The host to show on the link, e.g. `amazon.ca` (punycode for an IDN, never look-alikes). */
export function orderLinkHost(href: string): string {
  return new URL(href).hostname.replace(/^www\./, '');
}

/**
 * An item's order link as an alert email shows it (D-182): only a value that is already exactly
 * its normalised `https://` form (what an item may store), with the host to show beside it. Anything
 * else (`http:`, `javascript:`, a value that isn't normalised, not a string) is dropped, never
 * repaired: the email then goes without the link.
 */
export function emailOrderLink(value: unknown): { href: string; host: string } | null {
  if (typeof value !== 'string') return null;
  const result = normalizeOrderLink(value);
  if (!result.ok || result.href !== value) return null;
  return { href: result.href, host: orderLinkHost(result.href) };
}
