import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** ensureProfile's account check (D-177 slice 5) against the in-memory Firestore. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
import { ensureProfile } from './ensure-profile';

const auth = {
  uid: 'sam',
  email: 'sam@example.com',
  emailVerified: true,
  name: 'Sam',
} as unknown as AuthContext;

beforeEach(() => {
  store.docs.clear();
  store.committed = [];
});

describe('ensureProfile and a deleted account (D-177 slice 5)', () => {
  it('a missing profile of a deleted account: UNAUTHENTICATED, nothing written', async () => {
    const accountExists = vi.fn(() => Promise.resolve(false));
    const call = ensureProfile(auth, {}, { accountExists });
    await expect(call).rejects.toBeInstanceOf(AppError);
    await expect(ensureProfile(auth, {}, { accountExists })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      reason: 'account_deleted',
    });
    expect(store.docs.has('users/sam')).toBe(false);
    expect(store.committed).toEqual([]);
  });

  it('a missing profile of a live account is created, after one account check', async () => {
    const accountExists = vi.fn(() => Promise.resolve(true));
    const result = await ensureProfile(auth, {}, { accountExists });
    expect(result).toMatchObject({ status: 'created', emailVerified: true });
    expect(accountExists).toHaveBeenCalledWith('sam');
    expect(store.docs.has('users/sam')).toBe(true);
  });

  it('an existing profile: no account check at all (no extra read for existing users)', async () => {
    store.docs.set('users/sam', {
      displayName: 'Sam',
      email: 'sam@example.com',
      emailVerified: true,
      companiesCreatedCount: 0,
    });
    const accountExists = vi.fn(() => Promise.resolve(false));
    const result = await ensureProfile(auth, {}, { accountExists });
    expect(result).toMatchObject({ status: 'unchanged' });
    expect(accountExists).not.toHaveBeenCalled();
  });

  it('a failing account check fails the call and writes nothing (never a profile on doubt)', async () => {
    const accountExists = vi.fn(() =>
      Promise.reject(Object.assign(new Error('x'), { code: 'auth/internal-error' })),
    );
    await expect(ensureProfile(auth, {}, { accountExists })).rejects.toMatchObject({
      code: 'auth/internal-error',
    });
    expect(store.docs.has('users/sam')).toBe(false);
  });
});
