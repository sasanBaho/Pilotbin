import { describe, expect, it } from 'vitest';

import { COMPANY_QUERY_PARAM, companyHref, isCompanyPage, readCompanyId } from './company-href';

const ID = '0123456789abcdef0123456789abcdef';

describe('companyHref', () => {
  it('builds the static-export URL with the company in the query string', () => {
    expect(companyHref(ID, 'dashboard')).toBe(`/c/dashboard/?${COMPANY_QUERY_PARAM}=${ID}`);
    expect(companyHref(ID, 'members')).toBe(`/c/members/?${COMPANY_QUERY_PARAM}=${ID}`);
    expect(companyHref(ID, 'settings')).toBe(`/c/settings/?${COMPANY_QUERY_PARAM}=${ID}`);
    expect(companyHref(ID, 'activity')).toBe(`/c/activity/?${COMPANY_QUERY_PARAM}=${ID}`);
  });

  it('isCompanyPage matches the page with or without the trailing slash', () => {
    expect(isCompanyPage('/c/settings/', 'settings')).toBe(true);
    expect(isCompanyPage('/c/settings', 'settings')).toBe(true);
    expect(isCompanyPage('/c/settings/', 'members')).toBe(false);
    expect(isCompanyPage(null, 'settings')).toBe(false);
  });

  it('throws on an invalid company ID instead of building a link', () => {
    expect(() => companyHref('not-an-id', 'dashboard')).toThrow();
  });

  it('round-trips through readCompanyId', () => {
    const href = companyHref(ID, 'dashboard');
    expect(readCompanyId(new URL(href, 'http://x').searchParams)).toBe(ID);
  });
});

describe('readCompanyId (untrusted URL input)', () => {
  const read = (query: string) => readCompanyId(new URLSearchParams(query));

  it('returns a well-formed ID', () => {
    expect(read(`company=${ID}`)).toBe(ID);
  });

  it.each([
    ['missing', ''],
    ['empty', 'company='],
    ['malformed', 'company=acme'],
    ['uppercase', `company=${ID.toUpperCase()}`],
    ['path traversal', 'company=..%2F..%2Fusers'],
    ['repeated', `company=${ID}&company=${ID}`],
    ['repeated with a different value', `company=${ID}&company=ffffffffffffffffffffffffffffffff`],
  ])('returns null when %s', (_label, query) => {
    expect(read(query)).toBeNull();
  });
});
