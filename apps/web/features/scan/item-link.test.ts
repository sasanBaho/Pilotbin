import { describe, expect, it } from 'vitest';

import { isItemId, itemLinkPath, itemLinkUrl, readItemLinkId } from './item-link';

const ID = 'abcDEF0123456789wxyz';

describe('the label link (D-179)', () => {
  it('is the origin, /i/ and the item ID only', () => {
    expect(itemLinkUrl('https://app.pilotbin.com', ID)).toBe(
      `https://app.pilotbin.com/i/?id=${ID}`,
    );
    expect(itemLinkPath(ID)).toBe(`/i/?id=${ID}`);
  });

  it('fits QR version 4 at level M (62 bytes) on the production origin', () => {
    expect(new TextEncoder().encode(itemLinkUrl('https://app.pilotbin.com', ID)).length).toBe(51);
  });

  it('refuses to build a link from anything but an item ID', () => {
    expect(() => itemLinkPath('short')).toThrow();
    expect(() => itemLinkPath(`${ID}/`)).toThrow();
  });

  it.each([
    ['', null],
    [`id=${ID}`, ID],
    [`id=${ID}&from=x`, ID],
    [`id=${ID}&id=${ID}`, null],
    [`id=${ID.slice(1)}`, null],
    [`id=${ID}A`, null],
    [`id=${ID.slice(1)}-`, null],
    [`id=${ID.slice(1)}%2F`, null],
    ['item=abc', null],
  ])('reads ?%s as %s', (query, expected) => {
    expect(readItemLinkId(new URLSearchParams(query))).toBe(expected);
  });

  it('isItemId: 20 letters and digits exactly', () => {
    expect(isItemId(ID)).toBe(true);
    expect(isItemId(undefined)).toBe(false);
    expect(isItemId('é'.repeat(20))).toBe(false);
  });
});
