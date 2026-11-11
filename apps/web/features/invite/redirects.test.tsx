import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../auth/auth-provider';

interface TestState {
  auth: AuthState;
  replace: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  auth: { status: 'loading' },
  replace: vi.fn(),
}));

vi.mock('../auth/queries/use-terms-acceptance', () => ({
  // The Terms gate (D-171) has its own tests; here the user has agreed.
  useTermsAcceptance: () => ({ state: 'ready', accepted: true, agreedVersion: '2026-11-09' }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../auth/auth-provider', () => ({ useAuth: () => state.auth }));
vi.mock('../company/queries/use-memberships', () => ({
  useMemberships: () => ({ state: 'ready', companies: [] }),
}));
const authClient = vi.hoisted(() => ({
  ensureProfile: vi.fn(),
  refreshUser: vi.fn(),
}));
vi.mock('../auth/api/auth-client', () => ({
  ensureProfile: authClient.ensureProfile,
  refreshUser: authClient.refreshUser,
  resendVerification: vi.fn(),
  signOutUser: vi.fn(),
}));
vi.mock('../company/api/company-client', () => ({
  createCompany: vi.fn(),
  deviceTimeZone: () => 'UTC',
}));

import { redirectFor } from '../auth/components/require-auth';
import CheckEmailPage from '../../app/check-email/page';
import LoginPage from '../../app/login/page';
import OnboardingPage from '../../app/onboarding/page';
import SignUpPage from '../../app/signup/page';
import { ROUTES } from '../../lib/routes/app-routes';
import { clearPendingItem, PENDING_ITEM_KEY, savePendingItem } from '../scan/pending-item';
import { clearPendingInvite, PENDING_INVITE_KEY, savePendingInvite } from './pending-invite';
import {
  checkEmailDestination,
  inviteDestination,
  onboardingDestination,
  signedInDestination,
} from './redirects';

const INVITE = {
  companyId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  inviteId: 'abcdefghij0123456789',
  token: 'T'.repeat(43),
};
const user = (emailVerified: boolean) =>
  ({ uid: 'pat', email: 'pat@example.com', emailVerified, reload: vi.fn() }) as never;
const AUTH: Record<string, AuthState> = {
  signed_out: { status: 'signed_out' },
  unverified: { status: 'signed_in', user: user(false), emailVerified: false },
  verified: { status: 'signed_in', user: user(true), emailVerified: true },
};

type Pending = 'none' | 'valid' | 'malformed' | 'stale';
function setPending(pending: Pending) {
  clearPendingInvite();
  if (pending === 'valid') savePendingInvite(INVITE);
  if (pending === 'malformed') sessionStorage.setItem(PENDING_INVITE_KEY, '{"token":"x"}');
  if (pending === 'stale') {
    sessionStorage.setItem(PENDING_INVITE_KEY, JSON.stringify({ ...INVITE, savedAt: 1 }));
  }
}

/**
 * Every automatic redirect of the pages in the invite flow, as the components compute it. A
 * page renders (null) or names exactly one next page; onboarding's company routing ends the
 * walk (it leaves the flow for /c).
 */
function next(page: string, auth: AuthState): string | null {
  switch (page) {
    case ROUTES.login:
    case ROUTES.signup:
      return signedInDestination(auth);
    case ROUTES.checkEmail:
      return redirectFor(auth, { requireVerified: false }) ?? checkEmailDestination(auth);
    case ROUTES.onboarding:
      return redirectFor(auth, { requireVerified: true }) ?? onboardingDestination();
    case ROUTES.invite:
      return inviteDestination(auth);
    default:
      throw new Error(`unknown page ${page}`);
  }
}

const PAGES = [ROUTES.login, ROUTES.signup, ROUTES.checkEmail, ROUTES.onboarding, ROUTES.invite];

beforeEach(() => {
  state.replace.mockReset();
  sessionStorage.clear();
});

describe('no redirect loop is possible (D-068)', () => {
  it.each(
    Object.keys(AUTH).flatMap((auth) =>
      (['none', 'valid', 'malformed', 'stale'] as const).flatMap((pending) =>
        PAGES.map((page) => [auth, pending, page] as const),
      ),
    ),
  )('%s, pending invite %s, starting at %s: the walk ends', (auth, pending, start) => {
    setPending(pending);
    const seen: string[] = [start];
    let page: string = start;
    for (;;) {
      const destination = next(page, AUTH[auth] as AuthState);
      if (destination === null) break;
      expect(seen, `cycle: ${[...seen, destination].join(' → ')}`).not.toContain(destination);
      seen.push(destination);
      page = destination;
    }
    expect(seen.length).toBeLessThanOrEqual(3);
    // /invite/ is reached automatically only by a verified user with a valid pending invite.
    if (seen.includes(ROUTES.invite) && start !== ROUTES.invite) {
      expect(auth).toBe('verified');
      expect(pending).toBe('valid');
    }
  });

  it('a verified user on /invite/ is never sent anywhere automatically', () => {
    for (const pending of ['none', 'valid', 'malformed', 'stale'] as const) {
      setPending(pending);
      expect(inviteDestination(AUTH['verified'] as AuthState)).toBeNull();
    }
  });
});

describe('a malformed or stale pending invite is cleared at all three redirect points', () => {
  it.each(['malformed', 'stale'] as const)(
    'sign-in and sign-up (RedirectIfSignedIn): %s → onboarding, entry cleared',
    (pending) => {
      for (const Page of [LoginPage, SignUpPage]) {
        setPending(pending);
        state.replace.mockReset();
        state.auth = AUTH['verified'] as AuthState;
        render(<Page />);
        expect(state.replace).toHaveBeenCalledWith(ROUTES.onboarding);
        expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
      }
    },
  );

  it.each(['malformed', 'stale'] as const)(
    'check-email: %s → onboarding, entry cleared',
    (pending) => {
      setPending(pending);
      state.auth = AUTH['verified'] as AuthState;
      render(<CheckEmailPage />);
      expect(state.replace).toHaveBeenCalledWith(ROUTES.onboarding);
      expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
    },
  );

  it.each(['malformed', 'stale'] as const)('onboarding: %s → stays, entry cleared', (pending) => {
    setPending(pending);
    state.auth = AUTH['verified'] as AuthState;
    render(<OnboardingPage />);
    expect(state.replace).not.toHaveBeenCalledWith(ROUTES.invite);
    expect(sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });

  it('a valid pending invite sends all three to /invite/ and is kept', () => {
    for (const Page of [LoginPage, CheckEmailPage, OnboardingPage]) {
      setPending('valid');
      state.replace.mockReset();
      state.auth = AUTH['verified'] as AuthState;
      render(<Page />);
      expect(state.replace).toHaveBeenCalledWith(ROUTES.invite);
      expect(sessionStorage.getItem(PENDING_INVITE_KEY)).not.toBeNull();
    }
  });
});

describe('"I\'ve verified my email" while an invite is pending (race found by E2E journey 2)', () => {
  function verifyLater() {
    let finish: () => void = () => undefined;
    authClient.refreshUser.mockResolvedValue(true);
    authClient.ensureProfile.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    return () => {
      finish();
    };
  }

  it('the destination is decided when verification succeeds, not after ensureProfile', async () => {
    setPending('valid');
    state.auth = AUTH['unverified'] as AuthState;
    const finish = verifyLater();
    render(<CheckEmailPage />);
    fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
    await act(async () => {
      await Promise.resolve();
    });
    // Meanwhile the invite is accepted on /invite/ and the pending invite cleared.
    clearPendingInvite();
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(state.replace).not.toHaveBeenCalledWith(ROUTES.onboarding);
  });

  it('a page already left (the effect navigated) does not navigate again', async () => {
    setPending('valid');
    state.auth = AUTH['unverified'] as AuthState;
    const finish = verifyLater();
    const view = render(<CheckEmailPage />);
    fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
    await act(async () => {
      await Promise.resolve();
    });
    view.unmount();
    state.replace.mockReset();
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(state.replace).not.toHaveBeenCalled();
  });
});

describe('a pending scanned item (D-179)', () => {
  const ITEM = 'itemAAAAAAAAAAAAAAA1';
  const itemPage = `/i/?id=${ITEM}`;
  const verified = AUTH['verified'] as AuthState;

  beforeEach(() => {
    clearPendingItem();
  });

  it('sign-in, sign-up and check-email go back to the item', () => {
    savePendingItem(ITEM);
    expect(signedInDestination(verified)).toBe(itemPage);
    expect(checkEmailDestination(verified)).toBe(itemPage);
    for (const Page of [LoginPage, CheckEmailPage]) {
      state.replace.mockReset();
      state.auth = verified;
      render(<Page />);
      expect(state.replace).toHaveBeenCalledWith(itemPage);
    }
  });

  it('a pending invite still comes first', () => {
    savePendingItem(ITEM);
    setPending('valid');
    expect(signedInDestination(verified)).toBe(ROUTES.invite);
  });

  it('an hour-old item is dropped: onboarding as before', () => {
    sessionStorage.setItem(PENDING_ITEM_KEY, JSON.stringify({ itemId: ITEM, savedAt: 1 }));
    expect(signedInDestination(verified)).toBe(ROUTES.onboarding);
    expect(sessionStorage.getItem(PENDING_ITEM_KEY)).toBeNull();
  });

  it.each(Object.keys(AUTH))('%s: no loop through the item page', (auth) => {
    savePendingItem(ITEM);
    const walk = (page: string): string | null =>
      page === itemPage
        ? redirectFor(AUTH[auth] as AuthState, { requireVerified: true })
        : next(page, AUTH[auth] as AuthState);
    for (const start of [...PAGES, itemPage]) {
      const seen: string[] = [start];
      let page: string = start;
      for (;;) {
        const destination = walk(page);
        if (destination === null) break;
        expect(seen, `cycle: ${[...seen, destination].join(' → ')}`).not.toContain(destination);
        seen.push(destination);
        page = destination;
      }
      expect(seen.length).toBeLessThanOrEqual(3);
    }
  });
});
