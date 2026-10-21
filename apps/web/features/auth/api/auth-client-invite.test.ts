import { beforeEach, describe, expect, it, vi } from 'vitest';

const fb = vi.hoisted(() => ({
  signOut: vi.fn(() => Promise.resolve()),
  reauthenticateWithCredential: vi.fn(() => Promise.resolve()),
  credential: vi.fn(() => 'credential'),
}));

vi.mock('../../../lib/firebase/client', () => ({
  getFirebaseAuth: () => ({}),
  getFunctionsClient: () => ({}),
}));
vi.mock('firebase/auth', () => ({
  signOut: fb.signOut,
  reauthenticateWithCredential: fb.reauthenticateWithCredential,
  reauthenticateWithPopup: vi.fn(),
  EmailAuthProvider: { credential: fb.credential },
  GoogleAuthProvider: vi.fn(() => ({ setCustomParameters: vi.fn() })),
}));

import { readPendingInvite, savePendingInvite } from '../../invite/pending-invite';
import {
  reauthenticateWithPassword,
  refreshIdToken,
  signInMethods,
  signOutUser,
} from './auth-client';

const INVITE = {
  companyId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  inviteId: 'abcdefghij0123456789',
  token: 'T'.repeat(43),
};

beforeEach(() => {
  sessionStorage.clear();
  fb.signOut.mockClear();
});

describe('sign-out and the pending invite (D-068)', () => {
  it('a normal sign-out forgets the pending invite', async () => {
    savePendingInvite(INVITE);
    await signOutUser();
    expect(readPendingInvite()).toBeNull();
    expect(fb.signOut).toHaveBeenCalled();
  });

  it('the invite page switching account keeps it', async () => {
    savePendingInvite(INVITE);
    await signOutUser({ keepPendingInvite: true });
    expect(readPendingInvite()).toEqual(INVITE);
  });
});

describe('re-authentication helpers (D-064)', () => {
  it('refreshIdToken forces a new token', async () => {
    const getIdToken = vi.fn(() => Promise.resolve('t'));
    await refreshIdToken({ getIdToken } as never);
    expect(getIdToken).toHaveBeenCalledWith(true);
  });

  it('reauthenticateWithPassword uses the account email and the typed password', async () => {
    const user = { email: 'alice@example.com' } as never;
    await reauthenticateWithPassword(user, 'pw');
    expect(fb.credential).toHaveBeenCalledWith('alice@example.com', 'pw');
    expect(fb.reauthenticateWithCredential).toHaveBeenCalledWith(user, 'credential');
  });

  it('signInMethods reads the linked providers', () => {
    const user = (ids: string[]) =>
      ({ providerData: ids.map((providerId) => ({ providerId })) }) as never;
    expect(signInMethods(user(['password']))).toEqual({ password: true, google: false });
    expect(signInMethods(user(['google.com']))).toEqual({ password: false, google: true });
    expect(signInMethods(user(['password', 'google.com']))).toEqual({
      password: true,
      google: true,
    });
  });
});
