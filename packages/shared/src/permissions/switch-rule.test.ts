import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { EMPLOYEE_SWITCH_DEFAULTS } from './switches';

/**
 * "See item costs" lives in two places (D-136): the rule that lets employees read a cost
 * (`firebase/firestore.rules`, `costsVisible`) and EMPLOYEE_SWITCH_DEFAULTS. The rule's default
 * for a missing key must be the constant's, or a company with nothing stored would show costs on
 * one side and hide them on the other.
 */
describe('the cost rule and the switch defaults agree (D-136)', () => {
  const rules = readFileSync(
    new URL('../../../../firebase/firestore.rules', import.meta.url),
    'utf8',
  );

  it("the rule reads exactly settings.employees.seeItemCosts, with the constant's default", () => {
    const match = /\.get\('employees', \{\}\)\s*\.get\('seeItemCosts', (true|false)\) == true/.exec(
      rules,
    );
    expect(match, 'costsVisible must read seeItemCosts with an explicit default').not.toBeNull();
    expect(match?.[1]).toBe(String(EMPLOYEE_SWITCH_DEFAULTS.seeItemCosts));
  });

  it('only a boolean true opens it (never "is not false", which a string would pass)', () => {
    expect(rules).not.toMatch(/seeItemCosts'[^)]*\)\s*!= false/);
  });
});
