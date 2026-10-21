import { MAX_UNITS } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  parseFollowUp,
  parseProfile,
  parseUnits,
  profileDraft,
  unitLabelError,
  type UnitRow,
} from './settings-forms';

const draft = profileDraft({
  name: 'Acme Signs',
  timezone: 'America/Toronto',
  phone: null,
  address: null,
});

describe('parseProfile', () => {
  it('normalizes with the shared schemas; empty phone and address are none', () => {
    expect(parseProfile({ ...draft, name: '  Acme   Signs ' })).toEqual({
      ok: true,
      value: { name: 'Acme Signs', timezone: 'America/Toronto', phone: null, address: null },
    });
  });

  it('a partial address names the missing fields; a full one parses', () => {
    const partial = parseProfile({ ...draft, line1: '1 Main St' });
    expect(partial).toEqual({ ok: false, errors: { city: 'Required.', country: 'Required.' } });
    const full = parseProfile({ ...draft, line1: '1 Main St', city: 'Toronto', country: 'ca' });
    expect(full.ok && full.value.address).toEqual({
      line1: '1 Main St',
      city: 'Toronto',
      country: 'CA',
    });
  });

  it('rejects a bad name, time zone or phone', () => {
    const result = parseProfile({ ...draft, name: 'A', timezone: 'Mars/Base', phone: 'call me' });
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors).sort()).toEqual(['name', 'phone', 'timezone']);
  });
});

const rows = (...labels: string[]): UnitRow[] =>
  labels.map((label, i) => ({ key: String(i), label, precision: 0 }));

describe('unit-list validation (shared unitListSchema)', () => {
  it.each(['=SUM(A1)', '+1', '-box', '@each', '＝SUM', '＋1', '－box', '＠each', '  =x'])(
    'a label starting like a spreadsheet formula is refused: %s',
    (label) => {
      expect(unitLabelError(label)).toBe('A unit cannot start with =, +, - or @.');
      expect(parseUnits(rows('each', label)).ok).toBe(false);
    },
  );

  it('allows those characters later in a label', () => {
    expect(unitLabelError('m=2')).toBeUndefined();
    expect(unitLabelError('a-b')).toBeUndefined();
  });

  it('refuses empty, too long and control characters', () => {
    expect(unitLabelError('   ')).toBe('Enter a unit name, or remove this row.');
    expect(unitLabelError('x'.repeat(41))).toBe('Use at most 40 characters.');
    expect(unitLabelError('x'.repeat(40))).toBeUndefined();
    expect(unitLabelError('bo\u0000x')).toBe('Contains characters that are not allowed.');
    expect(unitLabelError('bo​x')).toBe('Contains characters that are not allowed.');
  });

  it('marks a label repeated ignoring case and spacing on its later row', () => {
    expect(parseUnits(rows('Box', 'each', ' box '))).toEqual({
      ok: false,
      rowErrors: [undefined, undefined, 'This unit is already in the list.'],
    });
  });

  it('needs 1 to 100 units', () => {
    expect(parseUnits([])).toMatchObject({ ok: false, listError: 'Keep at least one unit.' });
    const many = rows(...Array.from({ length: MAX_UNITS + 1 }, (_, i) => `u${String(i)}`));
    expect(parseUnits(many)).toMatchObject({ ok: false, listError: 'Use at most 100 units.' });
    expect(parseUnits(many.slice(0, MAX_UNITS)).ok).toBe(true);
  });

  it('returns normalized labels with their precision', () => {
    expect(parseUnits([{ key: 'a', label: ' sq   ft ', precision: 2 }])).toEqual({
      ok: true,
      value: [{ label: 'sq ft', precision: 2 }],
    });
  });
});

describe('parseFollowUp', () => {
  const ok = { minHoursBeforeFirst: '24', minHoursBetween: '12', maxPerRequest: '0' };
  it('accepts whole numbers in range', () => {
    expect(parseFollowUp(ok)).toEqual({
      ok: true,
      value: { minHoursBeforeFirst: 24, minHoursBetween: 12, maxPerRequest: 0 },
    });
    expect(parseFollowUp({ ...ok, minHoursBeforeFirst: '720', maxPerRequest: '20' }).ok).toBe(true);
  });

  it.each([
    ['minHoursBeforeFirst', '0', 'Enter a whole number from 1 to 720.'],
    ['minHoursBetween', '721', 'Enter a whole number from 1 to 720.'],
    ['maxPerRequest', '21', 'Enter a whole number from 0 to 20.'],
    ['maxPerRequest', '1.5', 'Enter a whole number from 0 to 20.'],
    ['minHoursBetween', '', 'Enter a whole number from 1 to 720.'],
    ['minHoursBetween', '1e2', 'Enter a whole number from 1 to 720.'],
  ] as const)('%s = %j is refused', (field, value, message) => {
    expect(parseFollowUp({ ...ok, [field]: value })).toEqual({
      ok: false,
      errors: { [field]: message },
    });
  });
});
