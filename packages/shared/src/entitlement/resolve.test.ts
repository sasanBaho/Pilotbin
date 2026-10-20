import { describe, expect, it } from 'vitest';

import { OPERATION_CLASSES } from '../constants/operations';
import { ACCESS_MODES } from '../schemas/documents';
import { CLASS_ACCESS, classAllowed, resolveAccessMode, type EntitlementInput } from './resolve';

const NOW = Date.UTC(2026, 9, 20, 12);
const HOUR = 60 * 60 * 1000;
const sub = (overrides: Partial<EntitlementInput>): EntitlementInput => ({
  status: 'trialing',
  trialEndsAtMs: NOW + HOUR,
  ...overrides,
});

describe('resolveAccessMode (ARCHITECTURE §7.2, D-059)', () => {
  it.each<[string, EntitlementInput, string]>([
    ['trialing before the end', sub({}), 'full'],
    ['trialing exactly at the end', sub({ trialEndsAtMs: NOW }), 'read_only'],
    ['trialing after the end (scheduler lag)', sub({ trialEndsAtMs: NOW - 1 }), 'read_only'],
    ['trial_expired', sub({ status: 'trial_expired', trialEndsAtMs: NOW + HOUR }), 'read_only'],
    ['active within the period', sub({ status: 'active', currentPeriodEndMs: NOW + HOUR }), 'full'],
    [
      'active within the 72 h tolerance',
      sub({ status: 'active', currentPeriodEndMs: NOW - 71 * HOUR }),
      'full',
    ],
    [
      'active beyond the tolerance',
      sub({ status: 'active', currentPeriodEndMs: NOW - 72 * HOUR }),
      'read_only',
    ],
    ['active without a period end', sub({ status: 'active' }), 'read_only'],
    ['past_due in grace', sub({ status: 'past_due', graceEndsAtMs: NOW + 1 }), 'full'],
    ['past_due after grace', sub({ status: 'past_due', graceEndsAtMs: NOW }), 'read_only'],
    ['past_due without grace', sub({ status: 'past_due' }), 'read_only'],
    [
      'canceled before period end',
      sub({ status: 'canceled', currentPeriodEndMs: NOW + 1 }),
      'full',
    ],
    [
      'canceled after period end',
      sub({ status: 'canceled', currentPeriodEndMs: NOW }),
      'read_only',
    ],
    ['suspended', sub({ status: 'suspended' }), 'blocked'],
  ])('%s → %s', (_label, input, expected) => {
    expect(resolveAccessMode(input, NOW)).toBe(expected);
  });

  it('takes the webhook tolerance as a parameter', () => {
    const active = sub({ status: 'active', currentPeriodEndMs: NOW - 2 * HOUR });
    expect(resolveAccessMode(active, NOW, 1)).toBe('read_only');
    expect(resolveAccessMode(active, NOW, 3)).toBe('full');
  });
});

describe('class policy (ARCHITECTURE §7.3)', () => {
  it('matches the table for every class and mode', () => {
    expect(CLASS_ACCESS).toEqual({
      read: ['full', 'read_only'],
      export: ['full', 'read_only', 'blocked'],
      billing: ['full', 'read_only'],
      write: ['full'],
      account: ['full', 'read_only', 'blocked'],
    });
    for (const operationClass of OPERATION_CLASSES) {
      for (const mode of ACCESS_MODES) {
        expect(classAllowed(operationClass, mode)).toBe(
          CLASS_ACCESS[operationClass].includes(mode),
        );
      }
    }
  });

  it('allows writes only in full mode', () => {
    expect(classAllowed('write', 'full')).toBe(true);
    expect(classAllowed('write', 'read_only')).toBe(false);
    expect(classAllowed('write', 'blocked')).toBe(false);
  });
});
