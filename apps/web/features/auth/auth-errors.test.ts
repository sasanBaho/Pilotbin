import { PASSWORD_MIN_LENGTH } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { AUTH_MESSAGES, authErrorMessage } from './auth-errors';

const err = (code: string) => ({ code });

describe('authErrorMessage — no account enumeration', () => {
  it('gives one identical message for every credential failure on sign-in', () => {
    const codes = [
      'auth/user-not-found',
      'auth/wrong-password',
      'auth/invalid-credential',
      'auth/invalid-login-credentials',
      'auth/user-disabled',
      'auth/invalid-email',
    ];
    const messages = new Set(codes.map((code) => authErrorMessage('sign_in', err(code))));
    expect([...messages]).toEqual([AUTH_MESSAGES.badCredentials]);
  });

  it('never tells the user an email is already registered in so many words', () => {
    const message = authErrorMessage('sign_up', err('auth/email-already-in-use'));
    expect(message).toBe(AUTH_MESSAGES.signUpBlocked);
    expect(message?.toLowerCase()).not.toMatch(/already (registered|exists|in use)/);
  });

  it('suppresses "no such user" on password reset (caller reports success)', () => {
    expect(authErrorMessage('reset', err('auth/user-not-found'))).toBeNull();
    expect(authErrorMessage('reset', err('auth/invalid-email'))).toBeNull();
  });

  it('does not mention internals for unknown errors', () => {
    expect(authErrorMessage('sign_in', new Error('stack trace here'))).toBe(AUTH_MESSAGES.generic);
  });

  it('handles shared transport errors the same for every action', () => {
    for (const action of ['sign_in', 'sign_up', 'google', 'reset', 'verify'] as const) {
      expect(authErrorMessage(action, err('auth/too-many-requests'))).toBe(
        AUTH_MESSAGES.tooManyRequests,
      );
      expect(authErrorMessage(action, err('auth/network-request-failed'))).toBe(
        AUTH_MESSAGES.network,
      );
    }
  });

  it('stays silent when the user closes the Google popup', () => {
    expect(authErrorMessage('google', err('auth/popup-closed-by-user'))).toBeNull();
  });
});

describe('authErrorMessage — password policy (Require enforcement, minimum 10)', () => {
  it('sign-up: a password below the policy gets the friendly rule, not a generic failure', () => {
    for (const code of ['auth/password-does-not-meet-requirements', 'auth/weak-password']) {
      expect(authErrorMessage('sign_up', err(code))).toBe(AUTH_MESSAGES.weakPassword);
    }
    expect(AUTH_MESSAGES.weakPassword).toContain(`${String(PASSWORD_MIN_LENGTH)} characters`);
  });

  it('sign-in: an older password below the policy is told how to fix it, not "something went wrong"', () => {
    const message = authErrorMessage('sign_in', err('auth/password-does-not-meet-requirements'));
    expect(message).toBe(AUTH_MESSAGES.passwordUpgrade);
    expect(message).not.toBe(AUTH_MESSAGES.generic);
    expect(message).toContain(`${String(PASSWORD_MIN_LENGTH)} characters`);
    expect(message).toMatch(/Forgot your password/);
  });

  it('uses the shared minimum (the same number the client validates with)', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
  });
});
