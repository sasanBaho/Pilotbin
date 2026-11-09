import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type { AuthState } from '../../auth/auth-provider';

interface TestState {
  auth: AuthState;
  replace: ReturnType<typeof vi.fn>;
  accept: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
  refreshUser: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  auth: { status: 'loading' },
  replace: vi.fn(),
  accept: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
  refreshUser: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('../../auth/queries/use-terms-acceptance', () => ({
  // The Terms gate (D-171) has its own tests; here the user has agreed.
  useTermsAcceptance: () => ({ state: 'ready', accepted: true, agreedVersion: '2026-11-09' }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => state.auth }));
vi.mock('../api/invite-client', () => ({ acceptInvite: state.accept }));
vi.mock('../../auth/api/auth-client', () => ({
  signOutUser: state.signOut,
  refreshUser: state.refreshUser,
}));

import { clearPendingInvite, PENDING_INVITE_KEY, readPendingInvite } from '../pending-invite';
import { INVALID_BODY, INVALID_TITLE, InviteView } from './invite-view';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const I = 'abcdefghij0123456789';
const T = 'Tok3n_-' + 'x'.repeat(36);
const FRAGMENT = `#c=${C}&i=${I}&t=${T}`;
const SECRETS = [T, I, C];

const user = { uid: 'pat', email: 'pat@example.com', emailVerified: true } as never;
const verified: AuthState = { status: 'signed_in', user, emailVerified: true };
const callableError = (code: string) =>
  Object.assign(new Error(code), { code: 'functions/failed-precondition' });

const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
  vi.spyOn(console, method as 'log').mockImplementation(() => undefined),
);

function openLink(hash: string) {
  window.history.replaceState(null, '', `/invite/${hash}`);
}

async function renderView() {
  const view = render(<InviteView />);
  await waitFor(() => {
    expect(screen.queryByText('Opening your invitation…')).toBeNull();
  });
  return view;
}

/** Nothing secret is visible, persisted beyond this tab, or logged. */
function expectNoLeak(container: HTMLElement) {
  for (const secret of [T]) {
    expect(container.innerHTML).not.toContain(secret);
    expect(window.location.href).not.toContain(secret);
    const stored = Object.keys(localStorage).map((key) => localStorage.getItem(key));
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(document.cookie).not.toContain(secret);
  }
  for (const spy of consoleSpies) expect(JSON.stringify(spy.mock.calls)).not.toContain(T);
}

beforeEach(() => {
  clearPendingInvite();
  localStorage.clear();
  state.auth = verified;
  state.replace.mockReset();
  state.accept.mockReset();
  state.signOut.mockClear();
  for (const spy of consoleSpies) spy.mockClear();
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('arriving from a link: the fragment leaves the address bar at once', () => {
  it('a valid link: stripped from the URL and this history entry, kept in this tab only', async () => {
    const replaceState = vi.spyOn(window.history, 'replaceState');
    openLink(FRAGMENT);
    replaceState.mockClear();
    const { container } = await renderView();
    expect(replaceState).toHaveBeenCalledWith(null, '', '/invite/');
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/invite/');
    expect(readPendingInvite()).toEqual({ companyId: C, inviteId: I, token: T });
    expectNoLeak(container);
    replaceState.mockRestore();
  });

  it('a malformed link is stripped too, any older pending invite is dropped, and it reads as invalid', async () => {
    openLink(`#c=${C}&i=${I}&t=${T}`);
    await renderView();
    openLink(`#c=${C}&i=${I}&t=${T.slice(0, 20)}`);
    render(<InviteView />);
    await screen.findAllByRole('heading', { name: INVALID_TITLE });
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });
});

describe('a second link opened in the same tab (only the fragment changes)', () => {
  it('is taken like a fresh load: stripped, saved, and the screen starts over', async () => {
    state.accept.mockRejectedValue(callableError('INVITE_INVALID'));
    openLink(FRAGMENT);
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    await screen.findByRole('heading', { name: INVALID_TITLE });
    const second = `#c=${C}&i=zyxwvutsrq9876543210&t=${'N'.repeat(43)}`;
    await act(async () => {
      window.history.pushState(null, '', `/invite/${second}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await Promise.resolve();
    });
    expect(await screen.findByRole('button', { name: 'Accept invitation' })).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(readPendingInvite()?.inviteId).toBe('zyxwvutsrq9876543210');
  });
});

describe('signed out', () => {
  it('explains, offers both ways in, keeps the invite and shows no company', async () => {
    state.auth = { status: 'signed_out' };
    openLink(FRAGMENT);
    const { container } = await renderView();
    expect(screen.getByRole('heading', { name: "You've been invited to Pilotbin" })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create account' }).getAttribute('href')).toBe(
      '/signup/',
    );
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login/');
    expect(readPendingInvite()).not.toBeNull();
    expectNoLeak(container);
    await expectNoAxeViolations(container);
  });
});

describe('signed in', () => {
  it('unverified: sent to verify first, invite kept', async () => {
    state.auth = { status: 'signed_in', user, emailVerified: false };
    openLink(FRAGMENT);
    render(<InviteView />);
    await waitFor(() => {
      expect(state.replace).toHaveBeenCalledWith('/check-email/');
    });
    expect(readPendingInvite()).not.toBeNull();
  });

  it('verified: explicit acceptance, showing who is signed in', async () => {
    openLink(FRAGMENT);
    const { container } = await renderView();
    expect(screen.getByText('pat@example.com')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeTruthy();
    expect(state.accept).not.toHaveBeenCalled();
    expectNoLeak(container);
    await expectNoAxeViolations(container);
  });

  it('Accept joins, shows the company and its link, and clears the pending invite', async () => {
    state.accept.mockResolvedValue({
      companyId: C,
      companyName: 'Acme Signs',
      role: 'employee',
      joined: true,
    });
    openLink(FRAGMENT);
    const { container } = await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    expect(await screen.findByRole('heading', { name: "You've joined Acme Signs" })).toBeTruthy();
    expect(screen.getByText("You're an employee of Acme Signs.")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Acme Signs' }).getAttribute('href')).toBe(
      `/c/dashboard/?company=${C}`,
    );
    expect(state.accept).toHaveBeenCalledWith({ companyId: C, inviteId: I, token: T });
    expect(readPendingInvite()).toBeNull();
    expectNoLeak(container);
    await expectNoAxeViolations(container);
  });

  it('already a member: says so', async () => {
    state.accept.mockResolvedValue({
      companyId: C,
      companyName: 'Acme Signs',
      role: 'manager',
      joined: false,
    });
    openLink(FRAGMENT);
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    expect(
      await screen.findByRole('heading', { name: "You're already a member of Acme Signs" }),
    ).toBeTruthy();
  });

  it('a double click accepts once', async () => {
    let resolve: (v: unknown) => void = () => undefined;
    state.accept.mockReturnValue(new Promise((r) => (resolve = r)));
    openLink(FRAGMENT);
    await renderView();
    const button = screen.getByRole('button', { name: 'Accept invitation' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(state.accept).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve({ companyId: C, companyName: 'Acme', role: 'employee', joined: true });
      await Promise.resolve();
    });
  });

  it('"Not now" forgets the invite and goes to onboarding', async () => {
    openLink(FRAGMENT);
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(readPendingInvite()).toBeNull();
    expect(state.replace).toHaveBeenCalledWith('/onboarding/');
  });

  it('"Use a different account" signs out but keeps the invite', async () => {
    openLink(FRAGMENT);
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Use a different account' }));
    await waitFor(() => {
      expect(state.signOut).toHaveBeenCalledWith({ keepPendingInvite: true });
    });
    expect(readPendingInvite()).not.toBeNull();
  });
});

describe('failures', () => {
  async function failWith(code: string) {
    state.accept.mockRejectedValue(callableError(code));
    openLink(FRAGMENT);
    const view = await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    return view;
  }

  it('INVITE_INVALID: one wording, the invite forgotten, a way on', async () => {
    const { container } = await failWith('INVITE_INVALID');
    expect(await screen.findByRole('heading', { name: INVALID_TITLE })).toBeTruthy();
    expect(screen.getByText(INVALID_BODY)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to my companies' })).toBeTruthy();
    expect(readPendingInvite()).toBeNull();
    expectNoLeak(container);
    await expectNoAxeViolations(container);
  });

  it('the same page for INVITE_INVALID, INVALID_INPUT, and a link with no invite at all', async () => {
    const pages: string[] = [];
    for (const code of ['INVITE_INVALID', 'INVALID_INPUT']) {
      const { container, unmount } = await failWith(code);
      await screen.findByRole('heading', { name: INVALID_TITLE });
      pages.push(container.innerHTML);
      unmount();
    }
    clearPendingInvite();
    openLink('');
    const { container } = await renderView();
    pages.push(container.innerHTML);
    expect(new Set(pages).size).toBe(1);
  });

  it('INVITE_EMAIL_MISMATCH: only the signed-in address, never the invite or its IDs', async () => {
    const { container } = await failWith('INVITE_EMAIL_MISMATCH');
    expect(
      await screen.findByRole('heading', { name: 'This invite is for a different email address' }),
    ).toBeTruthy();
    const text = container.textContent;
    expect(text.match(/[^\s@]+@[^\s@]+/g)).toEqual(['pat@example.com.']);
    for (const secret of SECRETS) expect(container.innerHTML).not.toContain(secret);
    expect(readPendingInvite()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and switch account' }));
    await waitFor(() => {
      expect(state.signOut).toHaveBeenCalledWith({ keepPendingInvite: true });
    });
    expect(readPendingInvite()).not.toBeNull();
    await expectNoAxeViolations(container);
  });

  it('RATE_LIMITED: when to retry; the invite is kept', async () => {
    state.accept.mockRejectedValue(
      Object.assign(new Error('RATE_LIMITED'), { details: { retryAfterSeconds: 90 } }),
    );
    openLink(FRAGMENT);
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again in 2 minutes.',
    );
    expect(readPendingInvite()).not.toBeNull();
  });

  it('a network failure: a retry message, and Accept stays available', async () => {
    await failWith('not-a-code');
    expect((await screen.findByRole('alert')).textContent).toBe(
      "We couldn't accept the invitation. Check your connection and try again.",
    );
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeTruthy();
  });

  it('EMAIL_NOT_VERIFIED: refreshes the token, then verification', async () => {
    await failWith('EMAIL_NOT_VERIFIED');
    await waitFor(() => {
      expect(state.replace).toHaveBeenCalledWith('/check-email/');
    });
    expect(state.refreshUser).toHaveBeenCalled();
  });

  it('UNAUTHENTICATED: back to the signed-out view, invite kept', async () => {
    await failWith('UNAUTHENTICATED');
    await waitFor(() => {
      expect(state.signOut).toHaveBeenCalledWith({ keepPendingInvite: true });
    });
    expect(readPendingInvite()).not.toBeNull();
  });
});
