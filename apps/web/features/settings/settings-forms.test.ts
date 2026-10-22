import { describe, expect, it } from 'vitest';

import { parseFollowUp, parseProfile, profileDraft } from './settings-forms';

const draft = profileDraft({ name: 'Acme Signs', timezone: 'America/Toronto' });

describe('parseProfile', () => {
  it('normalizes the name with the shared schema; name and time zone only (D-070)', () => {
    expect(parseProfile({ ...draft, name: '  Acme   Signs ' })).toEqual({
      ok: true,
      value: { name: 'Acme Signs', timezone: 'America/Toronto' },
    });
    expect(Object.keys(draft).sort()).toEqual(['name', 'timezone']);
  });

  it('rejects a bad name or time zone', () => {
    const result = parseProfile({ name: 'A', timezone: 'Mars/Base' });
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors).sort()).toEqual(['name', 'timezone']);
  });
});

describe('parseFollowUp (whole days, D-070)', () => {
  const ok = { minDaysBeforeFirst: '2', minDaysBetween: '1', maxPerRequest: '0' };
  it('accepts whole numbers in range', () => {
    expect(parseFollowUp(ok)).toEqual({
      ok: true,
      value: { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 0 },
    });
    expect(parseFollowUp({ ...ok, minDaysBeforeFirst: '30', maxPerRequest: '20' }).ok).toBe(true);
  });

  it.each([
    ['minDaysBeforeFirst', '0', 'Enter a whole number from 1 to 30.'],
    ['minDaysBetween', '31', 'Enter a whole number from 1 to 30.'],
    ['minDaysBetween', '24', undefined],
    ['maxPerRequest', '21', 'Enter a whole number from 0 to 20.'],
    ['maxPerRequest', '1.5', 'Enter a whole number from 0 to 20.'],
    ['minDaysBetween', '', 'Enter a whole number from 1 to 30.'],
    ['minDaysBetween', '1e1', 'Enter a whole number from 1 to 30.'],
  ] as const)('%s = %j', (field, value, message) => {
    const result = parseFollowUp({ ...ok, [field]: value });
    if (message === undefined) expect(result.ok).toBe(true);
    else expect(result).toEqual({ ok: false, errors: { [field]: message } });
  });
});
