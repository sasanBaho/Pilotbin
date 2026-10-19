import axe from 'axe-core';
import { expect } from 'vitest';

/** jsdom cannot compute colour contrast; that rule is verified in a real browser instead. */
export async function expectNoAxeViolations(container: HTMLElement): Promise<void> {
  const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}
