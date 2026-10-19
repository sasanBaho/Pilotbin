import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ log: [] as string[] }));

vi.mock('../../../lib/firebase/client', () => ({
  getFirebaseAuth: () => ({}),
  getFunctionsClient: () => ({}),
}));

// Each step records whether a sign-up was "in progress" when it ran.
let inProgress: () => boolean = () => false;
const user = {
  getIdToken: vi.fn(() => {
    calls.log.push(`refreshToken(inProgress=${String(inProgress())})`);
    return Promise.resolve('token');
  }),
};
vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(() => {
    calls.log.push(`createUser(inProgress=${String(inProgress())})`);
    return Promise.resolve({ user });
  }),
  updateProfile: vi.fn((_u: unknown, profile: { displayName: string }) => {
    calls.log.push(`updateProfile(${profile.displayName})`);
    return Promise.resolve();
  }),
  sendEmailVerification: vi.fn(() => {
    calls.log.push('sendVerification');
    return Promise.resolve();
  }),
  GoogleAuthProvider: vi.fn(),
}));
let failEnsureProfile = false;
vi.mock('firebase/functions', () => ({
  httpsCallable: () => () => {
    calls.log.push(`ensureProfile(inProgress=${String(inProgress())})`);
    if (failEnsureProfile) return Promise.reject(new Error('functions offline'));
    return Promise.resolve({ data: { status: 'created', emailVerified: false } });
  },
}));

import { isSignUpInProgress, signUpWithEmail } from './auth-client';

beforeEach(() => {
  calls.log = [];
  failEnsureProfile = false;
  inProgress = isSignUpInProgress;
  vi.stubGlobal('window', { location: { origin: 'http://localhost' } });
});

describe('signUpWithEmail', () => {
  it('ensures the profile only after the token carries the display name', async () => {
    await signUpWithEmail({
      displayName: ' Ada  Lovelace ',
      email: 'Ada@Example.com',
      password: 'long-enough-password',
    });
    expect(calls.log).toEqual([
      'createUser(inProgress=true)',
      'updateProfile(Ada Lovelace)',
      'refreshToken(inProgress=true)',
      'sendVerification',
      'ensureProfile(inProgress=false)',
    ]);
    expect(isSignUpInProgress()).toBe(false);
  });

  it('still sends the verification email and succeeds when ensureProfile fails', async () => {
    failEnsureProfile = true;
    await expect(
      signUpWithEmail({ displayName: 'Ada', email: 'a@example.com', password: 'long-enough-1' }),
    ).resolves.toBe(user);
    expect(calls.log).toContain('sendVerification');
  });

  it('clears the in-progress flag when account creation fails', async () => {
    const { createUserWithEmailAndPassword } = await import('firebase/auth');
    vi.mocked(createUserWithEmailAndPassword).mockRejectedValueOnce({
      code: 'auth/email-already-in-use',
    });
    await expect(
      signUpWithEmail({ displayName: 'Ada', email: 'a@example.com', password: 'long-enough-1' }),
    ).rejects.toEqual({ code: 'auth/email-already-in-use' });
    expect(isSignUpInProgress()).toBe(false);
  });
});
