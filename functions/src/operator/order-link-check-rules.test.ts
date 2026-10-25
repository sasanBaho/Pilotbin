import { describe, expect, it } from 'vitest';

import { createdLinkVerdict, refusedVerdict } from './order-link-check-rules';

/** cloud-check-items' order-link lines (D-097). */
const LINK = 'https://www.example.com/ink';

describe('createdLinkVerdict', () => {
  it('passes with the normalised address stored and only "added" in the audit', () => {
    expect(createdLinkVerdict(LINK, LINK, { name: 'Link ink', orderLink: 'added' })).toBe(true);
  });

  it.each([
    [' HTTPS://www.Example.com/ink ', { orderLink: 'added' }, 'link-not-normalised'],
    [undefined, { orderLink: 'added' }, 'link-not-normalised'],
    [LINK, { orderLink: LINK }, 'link-in-audit'],
    [LINK, { orderLink: 'added', note: 'www.example.com' }, 'link-in-audit'],
    [LINK, {}, 'link-in-audit'],
    [LINK, undefined, 'link-in-audit'],
  ] as const)('%j with %j fails as %s', (stored, audit, verdict) => {
    expect(createdLinkVerdict(stored, LINK, audit)).toBe(verdict);
  });
});

describe('refusedVerdict', () => {
  it('passes when refused with the expected code and nothing changed', () => {
    expect(
      refusedVerdict({ status: 400, code: 'INVALID_INPUT' }, 'INVALID_INPUT', LINK, LINK),
    ).toBe(true);
  });

  it.each([
    [{ status: 200, code: undefined }, LINK, LINK, 'writes-allowed'],
    [{ status: 400, code: 'INVALID_INPUT' }, LINK, 'https://evil.example/', 'writes-allowed'],
    [{ status: 400, code: 'INVALID_INPUT' }, LINK, undefined, 'writes-allowed'],
    [{ status: 403, code: 'PERMISSION_DENIED' }, LINK, LINK, 'response'],
    [{ status: 500, code: 'INTERNAL' }, LINK, LINK, 'response'],
  ] as const)('%j (%s → %s) is %s', (res, before, after, verdict) => {
    expect(refusedVerdict(res, 'INVALID_INPUT', before, after)).toBe(verdict);
  });
});
