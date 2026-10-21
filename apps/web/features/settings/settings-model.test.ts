import type { UpdateCompanyResult } from '@pilotbin/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  followUpChanges,
  profileChanges,
  sameValues,
  saveWithRebase,
  stockChanges,
  unitsChanges,
  type ProfileValues,
  type Versioned,
} from './settings-model';

const stale = () => new Error('STALE_VERSION [400]');
const profile: ProfileValues = {
  name: 'Acme Signs',
  timezone: 'America/Toronto',
  phone: null,
  address: null,
};

describe('sameValues', () => {
  it('ignores key order and absent optional fields, but not array order', () => {
    expect(sameValues({ a: 1, b: { c: 2, d: undefined } }, { b: { c: 2 }, a: 1 })).toBe(true);
    expect(sameValues([1, 2], [2, 1])).toBe(false);
    expect(sameValues({ a: null }, {})).toBe(false);
  });
});

describe('section diffs', () => {
  it('profile: only the fields that differ; null clears phone and address', () => {
    expect(profileChanges(profile, profile)).toBeNull();
    expect(profileChanges(profile, { ...profile, name: 'Acme' })).toEqual({ name: 'Acme' });
    expect(profileChanges({ ...profile, phone: '555 0100' }, profile)).toEqual({ phone: null });
    const address = { line1: '1 Main St', city: 'Toronto', country: 'CA' };
    expect(profileChanges(profile, { ...profile, address })).toEqual({ address });
    expect(profileChanges({ ...profile, address }, profile)).toEqual({ address: null });
  });

  it('settings: the whole field when it differs, nothing when equal', () => {
    const units = [{ label: 'each', precision: 0 }];
    expect(unitsChanges(units, [{ label: 'each', precision: 0 }])).toBeNull();
    expect(unitsChanges(units, [{ label: 'each', precision: 1 }])).toEqual({
      units: [{ label: 'each', precision: 1 }],
    });
    expect(stockChanges(false, false)).toBeNull();
    expect(stockChanges(false, true)).toEqual({ allowNegativeStock: true });
    const f = { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 };
    expect(followUpChanges(f, { ...f })).toBeNull();
    expect(followUpChanges(f, { ...f, maxPerRequest: 3 })).toEqual({
      followUp: { ...f, maxPerRequest: 3 },
    });
  });
});

describe('saveWithRebase (D-068 decision 8)', () => {
  const base: Versioned<ProfileValues> = { version: 4, values: profile };
  const next = { ...profile, name: 'Acme Signs Ltd' };
  const ok = (version: number, changed = true): UpdateCompanyResult => ({ version, changed });

  function setup(sendResults: Array<UpdateCompanyResult | Error>, servers: ProfileValues[] = []) {
    const send = vi.fn<(version: number, changes: unknown) => Promise<UpdateCompanyResult>>(() => {
      const result = sendResults.shift();
      if (result === undefined) throw new Error('unexpected send');
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    });
    let version = 6;
    const readServer = vi.fn(() => {
      const values = servers.shift();
      if (values === undefined) throw new Error('unexpected read');
      version += 1;
      return Promise.resolve({ version, values });
    });
    return { send, readServer };
  }

  it('nothing to send: unchanged, no call', async () => {
    const { send, readServer } = setup([]);
    const outcome = await saveWithRebase({
      base,
      next: profile,
      diff: profileChanges,
      send,
      readServer,
    });
    expect(outcome).toEqual({ kind: 'unchanged' });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the base version and only the changed fields', async () => {
    const { send, readServer } = setup([ok(5)]);
    const outcome = await saveWithRebase({ base, next, diff: profileChanges, send, readServer });
    expect(outcome).toEqual({ kind: 'saved', version: 5 });
    expect(send).toHaveBeenCalledExactlyOnceWith(4, { name: 'Acme Signs Ltd' });
    expect(readServer).not.toHaveBeenCalled();
  });

  it('changed: false from the server is "unchanged"', async () => {
    const { send, readServer } = setup([ok(4, false)]);
    expect(await saveWithRebase({ base, next, diff: profileChanges, send, readServer })).toEqual({
      kind: 'unchanged',
    });
  });

  it("STALE_VERSION with this section's fields unchanged on the server: one silent retry with the server's version", async () => {
    const { send, readServer } = setup([stale(), ok(8)], [profile]);
    const outcome = await saveWithRebase({ base, next, diff: profileChanges, send, readServer });
    expect(outcome).toEqual({ kind: 'saved', version: 8 });
    expect(send.mock.calls).toEqual([
      [4, { name: 'Acme Signs Ltd' }],
      [7, { name: 'Acme Signs Ltd' }],
    ]);
  });

  it("STALE_VERSION with this section's fields changed on the server: a conflict, nothing sent again", async () => {
    const theirs = { ...profile, name: 'Acme Holdings' };
    const { send, readServer } = setup([stale()], [theirs]);
    const outcome = await saveWithRebase({ base, next, diff: profileChanges, send, readServer });
    expect(outcome).toEqual({ kind: 'conflict', server: { version: 7, values: theirs } });
    expect(send).toHaveBeenCalledOnce();
  });

  it('a field outside the section changing is not this section changing', async () => {
    // Only the profile values are compared; the stock or units moving on the server is a rebase.
    const { send, readServer } = setup([stale(), ok(8)], [{ ...profile }]);
    await saveWithRebase({ base, next, diff: profileChanges, send, readServer });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('a second STALE_VERSION on the retry is a conflict with the latest server values: no loop', async () => {
    const latest = { ...profile, timezone: 'UTC' };
    const { send, readServer } = setup([stale(), stale()], [profile, latest]);
    const outcome = await saveWithRebase({ base, next, diff: profileChanges, send, readServer });
    expect(outcome).toEqual({ kind: 'conflict', server: { version: 8, values: latest } });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('other errors are thrown, without reading the server or retrying', async () => {
    const { send, readServer } = setup([new Error('ENTITLEMENT_READ_ONLY [400]')]);
    await expect(
      saveWithRebase({ base, next, diff: profileChanges, send, readServer }),
    ).rejects.toThrow('ENTITLEMENT_READ_ONLY');
    expect(send).toHaveBeenCalledOnce();
    expect(readServer).not.toHaveBeenCalled();
  });

  it('an error on the retry is thrown', async () => {
    const { send, readServer } = setup([stale(), new Error('INTERNAL [500]')], [profile]);
    await expect(
      saveWithRebase({ base, next, diff: profileChanges, send, readServer }),
    ).rejects.toThrow('INTERNAL');
  });
});
