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
