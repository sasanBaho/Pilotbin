import { TERMS_VERSION, type EnsureProfileResult } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ensureProfile from the browser (auth-client.ts): overlapping calls for the same signed-in person
 * and input share one request; nothing is kept once it settles; a failure is shared, then retried;
 * different people (or a different input) never share.
 */
const state = vi.hoisted(() => ({
  uid: ((): string | undefined => 'alice')(),
  requests: [] as Array<{
    input: unknown;
    resolve: (value: { data: EnsureProfileResult }) => void;
    reject: (error: Error) => void;
  }>,
}));

vi.mock('../../../lib/firebase/client', () => ({
  getFirebaseAuth: () => ({
    currentUser: state.uid === undefined ? null : { uid: state.uid },
  }),
  getFunctionsClient: () => ({}),
}));
vi.mock('firebase/auth', () => ({ GoogleAuthProvider: vi.fn() }));
vi.mock('firebase/functions', () => ({
  httpsCallable: () => (input: unknown) =>
    new Promise((resolve, reject) => {
      state.requests.push({ input, resolve, reject });
    }),
}));

import { ensureProfile } from './auth-client';

const RESULT: EnsureProfileResult = {
  status: 'unchanged',
  emailVerified: true,
  termsVersion: TERMS_VERSION,
};
const answer = (i: number) => {
  state.requests[i]?.resolve({ data: RESULT });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  state.uid = 'alice';
  state.requests = [];
});

describe('ensureProfile from the browser: one call at a time per person', () => {
  it('two overlapping calls make one request, and both get its result', async () => {
    const first = ensureProfile();
    const second = ensureProfile();
    expect(state.requests).toHaveLength(1);
    answer(0);
    await expect(first).resolves.toEqual(RESULT);
    await expect(second).resolves.toEqual(RESULT);
  });

  it('a call after the first has finished makes a new request (nothing cached)', async () => {
    const first = ensureProfile();
    answer(0);
    await first;
    await settle();
    const second = ensureProfile();
    expect(state.requests).toHaveLength(2);
    answer(1);
    await expect(second).resolves.toEqual(RESULT);
  });

  it('a failure reaches every waiting caller, then the next call tries again', async () => {
    const first = ensureProfile();
    const second = ensureProfile();
    expect(state.requests).toHaveLength(1);
    state.requests[0]?.reject(new Error('internal'));
    await expect(first).rejects.toThrow('internal');
    await expect(second).rejects.toThrow('internal');
    await settle();
    const retry = ensureProfile();
    expect(state.requests).toHaveLength(2);
    answer(1);
    await expect(retry).resolves.toEqual(RESULT);
  });

  it('different people never share a call', async () => {
    const alice = ensureProfile();
    state.uid = 'bob';
    const bob = ensureProfile();
    expect(state.requests).toHaveLength(2);
    answer(0);
    answer(1);
    await expect(alice).resolves.toEqual(RESULT);
    await expect(bob).resolves.toEqual(RESULT);
  });

  it('"I agree" never joins a plain call in flight, so the acceptance is always sent', async () => {
    const plain = ensureProfile();
    const agree = ensureProfile({ acceptTermsVersion: TERMS_VERSION });
    expect(state.requests.map((r) => r.input)).toEqual([{}, { acceptTermsVersion: TERMS_VERSION }]);
    answer(0);
    answer(1);
    await Promise.all([plain, agree]);
  });

  it('no one signed in: no sharing', async () => {
    state.uid = undefined;
    const first = ensureProfile();
    const second = ensureProfile();
    expect(state.requests).toHaveLength(2);
    answer(0);
    answer(1);
    await Promise.all([first, second]);
  });
});
