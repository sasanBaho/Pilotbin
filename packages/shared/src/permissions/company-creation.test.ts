import { describe, expect, it } from 'vitest';

import { mayCreateCompany } from './company-creation';

describe('mayCreateCompany (D-106)', () => {
  it.each([
    ['no memberships: the first company', [], true],
    ['a manager', ['manager'], true],
    ['a manager of one, an employee of another', ['employee', 'manager'], true],
    ['employee only', ['employee'], false],
    ['employee of several', ['employee', 'employee'], false],
    // Fail closed: a malformed role is not a manager, but it still counts as a membership.
    ['a malformed role only', ['admin'], false],
    ['a missing role only', [undefined], false],
    ['manager in another case', ['Manager'], false],
  ] as const)('%s → %s', (_, roles, allowed) => {
    expect(mayCreateCompany(roles)).toBe(allowed);
  });
});
