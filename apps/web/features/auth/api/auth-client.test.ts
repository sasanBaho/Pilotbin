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
  httpsCallable: () => (input: unknown) => {
    calls.log.push(`ensureProfile(inProgress=${String(inProgress())}, ${JSON.stringify(input)})`);
    if (failEnsureProfile) return Promise.reject(new Error('functions offline'));
    return Promise.resolve({ data: { status: 'created', emailVerified: false } });
  },
}));

import { TERMS_VERSION } from '@pilotbin/shared';

import { acceptTerms, isSignUpInProgress, signUpWithEmail } from './auth-client';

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
      acceptTerms: true,
    });
    expect(calls.log).toEqual([
      'createUser(inProgress=true)',
      'updateProfile(Ada Lovelace)',
      'refreshToken(inProgress=true)',
      'sendVerification',
      // The agreement ticked on the form is recorded with the profile, as a sign-up (D-171, D-190).
      `ensureProfile(inProgress=false, {"acceptTermsVersion":"${TERMS_VERSION}","acceptedVia":"signup"})`,
    ]);
    expect(isSignUpInProgress()).toBe(false);
  });

  it('still sends the verification email and succeeds when ensureProfile fails', async () => {
    failEnsureProfile = true;
    await expect(
      signUpWithEmail({
        displayName: 'Ada',
        email: 'a@example.com',
        password: 'long-enough-1',
        acceptTerms: true,
      }),
    ).resolves.toBe(user);
    expect(calls.log).toContain('sendVerification');
  });

  it('clears the in-progress flag when account creation fails', async () => {
    const { createUserWithEmailAndPassword } = await import('firebase/auth');
    vi.mocked(createUserWithEmailAndPassword).mockRejectedValueOnce({
      code: 'auth/email-already-in-use',
    });
    await expect(
      signUpWithEmail({
        displayName: 'Ada',
        email: 'a@example.com',
        password: 'long-enough-1',
        acceptTerms: true,
      }),
    ).rejects.toEqual({ code: 'auth/email-already-in-use' });
    expect(isSignUpInProgress()).toBe(false);
  });

  it('creates no account unless the Terms box is ticked (D-171)', async () => {
    await expect(
      signUpWithEmail({
        displayName: 'Ada',
        email: 'a@example.com',
        password: 'long-enough-1',
        acceptTerms: false,
      }),
    ).rejects.toThrow();
    expect(calls.log).toEqual([]);
  });
});

describe('acceptTerms', () => {
  it('records the version in force, from the accept screen (D-190), and nothing else', async () => {
    await acceptTerms();
    expect(calls.log).toEqual([
      `ensureProfile(inProgress=false, {"acceptTermsVersion":"${TERMS_VERSION}","acceptedVia":"screen"})`,
    ]);
  });
});
