import { PASSWORD_MIN_LENGTH } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { AUTH_MESSAGES } from '../auth-errors';

const api = vi.hoisted(() => ({
  signInWithEmail: vi.fn(),
  signUpWithEmail: vi.fn(),
  sendPasswordReset: vi.fn(),
}));
vi.mock('../api/auth-client', () => api);

import { RESET_PASSWORD_RULE, RESET_SENT_MESSAGE, ResetPasswordForm } from './reset-password-form';
import { SignInForm } from './sign-in-form';
import { SignUpForm, TERMS_LABEL } from './sign-up-form';

const type = (label: RegExp, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const tickTerms = () => {
  fireEvent.click(screen.getByRole('checkbox', { name: TERMS_LABEL }));
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('SignInForm', () => {
  it('shows field errors tied to their inputs and does not call the API', async () => {
    render(<SignInForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const email = await screen.findByLabelText(/email/i);
    await waitFor(() => {
      expect(email.getAttribute('aria-invalid')).toBe('true');
    });
    const describedBy = email.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('Enter a valid email address.');
    expect(api.signInWithEmail).not.toHaveBeenCalled();
  });

  it('submits normalized values and shows the generic credential error', async () => {
    api.signInWithEmail.mockRejectedValue({ code: 'auth/user-not-found' });
    render(<SignInForm />);
    type(/email/i, '  Ada@Example.COM ');
    type(/^password$/i, 'whatever');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe(AUTH_MESSAGES.badCredentials);
    expect(api.signInWithEmail).toHaveBeenCalledWith({
      email: 'ada@example.com',
      password: 'whatever',
    });
  });

  it('disables submit while a sign-in is in flight (no double submit)', async () => {
    let finish: () => void = () => undefined;
    api.signInWithEmail.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    render(<SignInForm />);
    type(/email/i, 'ada@example.com');
    type(/^password$/i, 'whatever');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const busy = await screen.findByRole('button', { name: 'Signing in…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(busy);
    expect(api.signInWithEmail).toHaveBeenCalledTimes(1);
    finish();
    await screen.findByRole('button', { name: 'Sign in' });
  });

  it('has no axe violations, including with errors shown', async () => {
    const { container } = render(<SignInForm />);
    await expectNoAxeViolations(container);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Enter a valid email address.');
    await expectNoAxeViolations(container);
  });
});

describe('SignUpForm', () => {
  it('shows the password rule up front, tied to the field, from the shared minimum', () => {
    render(<SignUpForm />);
    const password = screen.getByLabelText(/^password/i);
    const described = (password.getAttribute('aria-describedby') ?? '').split(' ');
    const texts = described.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toContain(`At least ${String(PASSWORD_MIN_LENGTH)} characters.`);
  });

  it('accepts exactly the minimum and rejects one character less, on the client', async () => {
    api.signUpWithEmail.mockResolvedValue(undefined);
    render(<SignUpForm />);
    type(/your name/i, 'Ada');
    type(/email/i, 'ada@example.com');
    type(/^password/i, 'x'.repeat(PASSWORD_MIN_LENGTH - 1));
    tickTerms();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Use at least 10 characters.')).toBeDefined();
    expect(api.signUpWithEmail).not.toHaveBeenCalled();
    type(/^password/i, 'x'.repeat(PASSWORD_MIN_LENGTH));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => {
      expect(api.signUpWithEmail).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the friendly rule when Firebase refuses the password (policy enforced server-side)', async () => {
    api.signUpWithEmail.mockRejectedValue({ code: 'auth/password-does-not-meet-requirements' });
    render(<SignUpForm />);
    type(/your name/i, 'Ada');
    type(/email/i, 'ada@example.com');
    type(/^password/i, 'long-enough-password');
    tickTerms();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect((await screen.findByRole('alert')).textContent).toBe(AUTH_MESSAGES.weakPassword);
  });

  it('enforces the minimum password length before calling the API', async () => {
    render(<SignUpForm />);
    type(/your name/i, 'Ada');
    type(/email/i, 'ada@example.com');
    type(/^password/i, 'short');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Use at least 10 characters.')).toBeDefined();
    expect(api.signUpWithEmail).not.toHaveBeenCalled();
  });

  it('sends name, email, and password, and hides whether the email is registered', async () => {
    api.signUpWithEmail.mockRejectedValue({ code: 'auth/email-already-in-use' });
    render(<SignUpForm />);
    type(/your name/i, '  Ada   Lovelace ');
    type(/email/i, 'ada@example.com');
    type(/^password/i, 'long-enough-password');
    tickTerms();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect((await screen.findByRole('alert')).textContent).toBe(AUTH_MESSAGES.signUpBlocked);
    expect(api.signUpWithEmail).toHaveBeenCalledWith({
      displayName: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'long-enough-password',
      acceptTerms: true,
    });
  });

  it('creates no account until the Terms box is ticked, and says why (D-171)', async () => {
    api.signUpWithEmail.mockResolvedValue(undefined);
    render(<SignUpForm />);
    type(/your name/i, 'Ada');
    type(/email/i, 'ada@example.com');
    type(/^password/i, 'long-enough-password');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    const box = screen.getByRole('checkbox', { name: TERMS_LABEL });
    expect(
      await screen.findByText('Tick the box to agree to the Terms and Privacy Policy.'),
    ).toBeDefined();
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(api.signUpWithEmail).not.toHaveBeenCalled();
    tickTerms();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => {
      expect(api.signUpWithEmail).toHaveBeenCalledTimes(1);
    });
  });

  it('links the Terms and Privacy Policy on www.pilotbin.com, in a new tab', () => {
    render(<SignUpForm />);
    const terms = screen.getByRole('link', { name: /^Terms/ });
    const privacy = screen.getByRole('link', { name: /^Privacy Policy/ });
    expect(terms.getAttribute('href')).toBe('https://www.pilotbin.com/terms');
    expect(privacy.getAttribute('href')).toBe('https://www.pilotbin.com/privacy');
    for (const link of [terms, privacy]) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('has no axe violations', async () => {
    const { container } = render(<SignUpForm />);
    await expectNoAxeViolations(container);
  });
});

describe('ResetPasswordForm', () => {
  it("states the new-password rule up front (the password is chosen on Firebase's page)", () => {
    render(<ResetPasswordForm />);
    expect(screen.getByText(new RegExp(RESET_PASSWORD_RULE.replace('.', '\\.')))).toBeDefined();
    expect(RESET_PASSWORD_RULE).toContain(`${String(PASSWORD_MIN_LENGTH)} characters`);
  });

  it('shows the same confirmation whether or not the account exists', async () => {
    const shown: string[] = [];
    for (const outcome of [
      () => api.sendPasswordReset.mockResolvedValue(undefined),
      () => api.sendPasswordReset.mockRejectedValue({ code: 'auth/user-not-found' }),
    ]) {
      outcome();
      const { unmount } = render(<ResetPasswordForm />);
      type(/email/i, 'someone@example.com');
      fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
      shown.push((await screen.findByRole('status')).textContent);
      unmount();
    }
    expect(shown).toEqual([RESET_SENT_MESSAGE, RESET_SENT_MESSAGE]);
  });

  it('reports real failures (e.g. offline) as errors', async () => {
    api.sendPasswordReset.mockRejectedValue({ code: 'auth/network-request-failed' });
    render(<ResetPasswordForm />);
    type(/email/i, 'someone@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect((await screen.findByRole('alert')).textContent).toBe(AUTH_MESSAGES.network);
  });
});

describe('red only for a real error (D-114)', () => {
  it('a field you focus and leave untouched is not red; after a submit attempt it is, with words', async () => {
    render(<SignInForm />);
    const email = await screen.findByLabelText(/email/i);
    fireEvent.focus(email);
    fireEvent.blur(email);
    // Let any validation on blur run (react-hook-form validates asynchronously).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(email.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(email.getAttribute('aria-invalid')).toBe('true');
    });
    const message = document.getElementById(
      (email.getAttribute('aria-describedby') ?? '').split(' ').at(-1) ?? '',
    );
    expect(message?.textContent).not.toBe('');
  });
});
