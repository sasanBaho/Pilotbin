import type { CompanyId } from '@pilotbin/shared';
import { describe, expect, it, vi } from 'vitest';

import { PROBE_BATCH, resolveScan, type ItemProbe } from './resolve-scan';

const company = (n: number) => n.toString(16).padStart(32, 'a');
const A = company(1);
const B = company(2);

const probes = (answers: Record<string, ItemProbe>) =>
  vi.fn((companyId: CompanyId) => Promise.resolve(answers[companyId] ?? 'missing'));

describe('resolveScan (D-179 §4)', () => {
  it('no companies: not found, nothing read', async () => {
    const probe = probes({});
    expect(await resolveScan([], probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('opens the company that holds the active item', async () => {
    expect(await resolveScan([A, B], probes({ [B]: 'active' }))).toBe(B);
  });

  it.each(['missing', 'inactive', 'refused'] as const)(
    '%s everywhere: the same not found',
    async (answer) => {
      expect(await resolveScan([A, B], probes({ [A]: answer, [B]: answer }))).toBeNull();
    },
  );

  it('an archived item in one company and nothing in another: not found', async () => {
    expect(await resolveScan([A, B], probes({ [A]: 'inactive' }))).toBeNull();
  });

  it('asks only the companies it is given (never anyone else’s)', async () => {
    const probe = probes({});
    await resolveScan([A], probe);
    expect(probe.mock.calls.map(([c]) => c)).toEqual([A]);
  });

  it('a failed read is an error, not "not found"', async () => {
    await expect(
      resolveScan([A, B], (c) =>
        c === A ? Promise.reject(new Error('unavailable')) : Promise.resolve('missing'),
      ),
    ).rejects.toThrow('unavailable');
  });

  it(`asks ${String(PROBE_BATCH)} at a time and stops at the first round that finds it`, async () => {
    const ids = Array.from({ length: PROBE_BATCH * 2 + 3 }, (_, i) => company(i + 10));
    const target = ids[PROBE_BATCH + 4] as CompanyId;
    const probe = probes({ [target]: 'active' });
    expect(await resolveScan(ids, probe)).toBe(target);
    expect(probe).toHaveBeenCalledTimes(PROBE_BATCH * 2);
  });
});
