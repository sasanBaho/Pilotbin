import { describe, expect, it } from 'vitest';

import {
  normalizeOrderLink,
  ORDER_LINK_MAX,
  ORDER_LINK_MESSAGES,
  orderLinkHost,
  orderLinkInputSchema,
  orderLinkStoredSchema,
} from './order-link';

/** The order link (D-097): one validator for the form and the server. */
describe('normalizeOrderLink', () => {
  it.each([
    ['https://www.amazon.ca/dp/B0123', 'https://www.amazon.ca/dp/B0123'],
    // Normalised: scheme and host lower-cased, the default port dropped, a path added.
    ['HTTPS://Shop.Example.COM:443', 'https://shop.example.com/'],
    ['https://shop.example.com/a?b=1&c=2#top', 'https://shop.example.com/a?b=1&c=2#top'],
    // Spaces around it are trimmed (pasted addresses often carry one).
    ['  https://shop.example.com/x  ', 'https://shop.example.com/x'],
    // Unicode: an IDN host becomes punycode; a non-ASCII path is percent-encoded.
    ['https://bücher.de/', 'https://xn--bcher-kva.de/'],
    ['https://shop.example.com/café', 'https://shop.example.com/caf%C3%A9'],
    ['https://例え.jp/商品', 'https://xn--r8jz45g.jp/%E5%95%86%E5%93%81'],
    ['https://shop.example.com:8443/x', 'https://shop.example.com:8443/x'],
  ])('accepts %j as %j', (input, href) => {
    expect(normalizeOrderLink(input)).toEqual({ ok: true, href });
  });

  it.each([
    // Other schemes, and anything that isn't https:// written out.
    ['javascript:alert(1)', 'notHttps'],
    ['JavaScript:alert(1)', 'notHttps'],
    ['javascript://shop.example.com/%0Aalert(1)', 'notHttps'],
    ['data:text/html,<script>alert(1)</script>', 'notHttps'],
    ['http://shop.example.com/', 'notHttps'],
    ['ftp://shop.example.com/', 'notHttps'],
    ['mailto:shop@example.com', 'notHttps'],
    ['vbscript:msgbox', 'notHttps'],
    ['//shop.example.com/x', 'notHttps'],
    ['shop.example.com/x', 'notHttps'],
    ['www.amazon.ca', 'notHttps'],
    ['https:shop.example.com', 'notHttps'],
    ['https:/shop.example.com', 'notHttps'],
    ['https://', 'notHttps'],
    ['https:///', 'notHttps'],
    ['https://shop.example.com\\@evil.example', 'notHttps'],
    ['https://exa mple.com', 'spaces'],
    ['https://[::1', 'notHttps'],
    // Whitespace or control characters inside (the parser would drop tabs and newlines).
    ['https://shop.example.com/a b', 'spaces'],
    ['https://shop.example.com/a\tb', 'spaces'],
    ['https://shop.example.com/a\nb', 'spaces'],
    ['https://shop.example.com/a\u0000b', 'spaces'],
    ['https://shop.example.com/a b', 'spaces'],
    ['java\nscript:alert(1)', 'spaces'],
    // A username or password in the address.
    ['https://user@shop.example.com/', 'credentials'],
    ['https://user:secret@shop.example.com/', 'credentials'],
    ['https://:secret@shop.example.com/', 'credentials'],
    ['', 'notHttps'],
    ['   ', 'notHttps'],
  ] as const)('refuses %j (%s)', (input, problem) => {
    expect(normalizeOrderLink(input)).toEqual({ ok: false, problem });
  });

  it('refuses very long input, before parsing it, and after normalising', () => {
    const base = 'https://shop.example.com/';
    const exact = base + 'a'.repeat(ORDER_LINK_MAX - base.length);
    expect(normalizeOrderLink(exact)).toEqual({ ok: true, href: exact });
    expect(normalizeOrderLink(`${exact}a`)).toEqual({ ok: false, problem: 'tooLong' });
    expect(normalizeOrderLink(base + 'a'.repeat(1_000_000))).toEqual({
      ok: false,
      problem: 'tooLong',
    });
    // 490 characters typed, but each "é" becomes "%C3%A9": too long once normalised.
    const grows = base + 'é'.repeat(ORDER_LINK_MAX - base.length - 10);
    expect(grows.length).toBeLessThanOrEqual(ORDER_LINK_MAX);
    expect(normalizeOrderLink(grows)).toEqual({ ok: false, problem: 'tooLong' });
  });
});

describe('orderLinkInputSchema', () => {
  it('returns the normalised address', () => {
    expect(orderLinkInputSchema.parse(' HTTPS://Shop.Example.com/x ')).toBe(
      'https://shop.example.com/x',
    );
  });

  it.each([
    ['javascript:alert(1)', ORDER_LINK_MESSAGES.notHttps],
    ['https://a b.example', ORDER_LINK_MESSAGES.spaces],
    ['https://u:p@shop.example.com', ORDER_LINK_MESSAGES.credentials],
    [`https://shop.example.com/${'a'.repeat(600)}`, ORDER_LINK_MESSAGES.tooLong],
  ])('refuses %j with a plain message', (input, message) => {
    const result = orderLinkInputSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([message]);
  });

  it('refuses anything that is not a string', () => {
    for (const value of [null, 42, { href: 'https://x.example' }, ['https://x.example']]) {
      expect(orderLinkInputSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('orderLinkStoredSchema', () => {
  it('accepts only an address already in its normalised form', () => {
    expect(orderLinkStoredSchema.safeParse('https://shop.example.com/x').success).toBe(true);
    expect(orderLinkStoredSchema.safeParse('https://xn--bcher-kva.de/').success).toBe(true);
    for (const value of [
      'HTTPS://shop.example.com/x',
      'https://shop.example.com',
      'https://bücher.de/',
      ' https://shop.example.com/x',
      'javascript:alert(1)',
      'http://shop.example.com/',
    ]) {
      expect(orderLinkStoredSchema.safeParse(value).success, value).toBe(false);
    }
  });
});

describe('orderLinkHost', () => {
  it.each([
    ['https://www.amazon.ca/dp/B0123', 'amazon.ca'],
    ['https://shop.example.com:8443/x', 'shop.example.com'],
    ['https://xn--bcher-kva.de/', 'xn--bcher-kva.de'],
    ['https://wwwshop.example/', 'wwwshop.example'],
  ])('%s shows as %s', (href, host) => {
    expect(orderLinkHost(href)).toBe(host);
  });
});
