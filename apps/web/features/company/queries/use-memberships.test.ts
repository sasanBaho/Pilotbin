import { describe, expect, it } from 'vitest';

import { companiesFromMirrors } from './use-memberships';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const joinedAt = { seconds: 1, nanoseconds: 0, toMillis: () => 1000 };
const mirror = (companyId: string, overrides: Record<string, unknown> = {}) => ({
  id: companyId,
  data: {
    companyId,
    companyName: 'Maple Hardware',
    role: 'manager',
    status: 'active',
    joinedAt,
    ...overrides,
  },
});

describe('companiesFromMirrors', () => {
  it('lists active memberships, sorted by name', () => {
    expect(
      companiesFromMirrors([
        mirror(A, { companyName: 'Zed Tools', role: 'employee' }),
        mirror(B, { companyName: 'Acme' }),
      ]),
    ).toEqual([
      { companyId: B, companyName: 'Acme', role: 'manager' },
      { companyId: A, companyName: 'Zed Tools', role: 'employee' },
    ]);
  });

  it.each([
    ['a removed membership', mirror(A, { status: 'removed' })],
    ['an unknown role', mirror(A, { role: 'owner' })],
    ['a document ID that differs from companyId', { ...mirror(A), id: B }],
    ['a malformed company ID', mirror('acme')],
    ['an extra field', mirror(A, { isAdmin: true })],
    ['a missing name', mirror(A, { companyName: undefined })],
    ['not an object', { id: A, data: null }],
  ])('drops %s', (_label, doc) => {
    expect(companiesFromMirrors([doc])).toEqual([]);
  });
});
