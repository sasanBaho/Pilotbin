import { describe, expect, it, vi } from 'vitest';

import * as callables from '../index';
import { OPERATION_MANIFEST } from './operation-manifest';

describe('operation manifest (D-032)', () => {
  it('lists exactly the callables that src/index.ts exports', () => {
    expect(Object.keys(callables).sort()).toEqual(Object.keys(OPERATION_MANIFEST).sort());
  });
});

describe('entitlement step before the resolver exists', () => {
  it('refuses to define a non-account callable', async () => {
    vi.resetModules();
    vi.doMock('./operation-manifest', () => ({
      OPERATION_MANIFEST: { ping: { operationClass: 'write', auth: 'required' } },
    }));
    const { defineCallable } = await import('./callable');
    const { pingInputSchema } = await import('@pilotbin/shared');
    expect(() =>
      defineCallable({ name: 'ping', input: pingInputSchema, handler: () => null }),
    ).toThrow(/needs withCompanyContext/);
    vi.doUnmock('./operation-manifest');
  });
});
