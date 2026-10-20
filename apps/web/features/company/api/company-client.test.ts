import { beforeEach, describe, expect, it, vi } from 'vitest';

const fn = vi.hoisted(() => ({ call: vi.fn(), name: '' }));
vi.mock('../../../lib/firebase/client', () => ({ getFunctionsClient: () => ({}) }));
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => {
    fn.name = name;
    return fn.call;
  },
}));

import { createCompany, deviceTimeZone, FALLBACK_TIME_ZONE } from './company-client';

const ID = '0123456789abcdef0123456789abcdef';
const REQUEST = '6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b';
const input = { name: 'Maple Hardware', timezone: 'America/Toronto', requestId: REQUEST };

beforeEach(() => {
  fn.call.mockReset();
});

describe('createCompany client', () => {
  it('calls createCompany with exactly name, timezone and requestId', async () => {
    fn.call.mockResolvedValue({ data: { companyId: ID, created: true } });
    await expect(createCompany(input)).resolves.toEqual({ companyId: ID, created: true });
    expect(fn.name).toBe('createCompany');
    expect(fn.call).toHaveBeenCalledWith(input);
  });

  it('refuses to send anything else (e.g. a role) and never calls the server', async () => {
    await expect(
      createCompany({ ...input, role: 'manager' } as unknown as typeof input),
    ).rejects.toThrow();
    await expect(createCompany({ ...input, requestId: 'not-a-uuid' })).rejects.toThrow();
    expect(fn.call).not.toHaveBeenCalled();
  });

  it('rejects an unexpected response shape instead of trusting it', async () => {
    fn.call.mockResolvedValue({ data: { companyId: ID, created: true, role: 'manager' } });
    await expect(createCompany(input)).rejects.toThrow();
    fn.call.mockResolvedValue({ data: { companyId: '../users', created: true } });
    await expect(createCompany(input)).rejects.toThrow();
  });
});

describe('deviceTimeZone', () => {
  it('uses the browser zone when valid, else the fallback', () => {
    expect(deviceTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({
      resolvedOptions: () => ({ timeZone: 'Not/A Zone' }),
    } as never);
    expect(deviceTimeZone()).toBe(FALLBACK_TIME_ZONE);
    spy.mockRestore();
  });
});
