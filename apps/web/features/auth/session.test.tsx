import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeUser = { uid: string; email: string; emailVerified: boolean };

const fb = vi.hoisted(() => ({
  listener: undefined as ((user: FakeUser | null) => void) | undefined,
  replace: vi.fn(),
}));
const api = vi.hoisted(() => ({
  ensureProfile: vi.fn(),
  isSignUpInProgress: vi.fn(() => false),
  refreshUser: vi.fn(),
  resendVerification: vi.fn(),
  signOutUser: vi.fn(),
}));

vi.mock('../../lib/firebase/client', () => ({ getFirebaseAuth: () => ({}) }));
vi.mock('firebase/auth', () => ({
  onIdTokenChanged: (_auth: unknown, cb: (user: FakeUser | null) => void) => {
    fb.listener = cb;
    return () => undefined;
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: fb.replace }) }));
vi.mock('./api/auth-client', () => api);

import { AuthProvider } from './auth-provider';
import { clearPendingInvite, savePendingInvite } from '../invite/pending-invite';
import {
  CHECK_EMAIL_MESSAGES,
  CheckEmailPanel,
  NOT_VERIFIED_YET,
} from './components/check-email-panel';
import { RedirectIfSignedIn, RequireAuth } from './components/require-auth';

const ada = (emailVerified: boolean): FakeUser => ({
  uid: 'ada',
  email: 'ada@example.com',
  emailVerified,
});

function emit(user: FakeUser | null) {
  act(() => {
    fb.listener?.(user);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.isSignUpInProgress.mockReturnValue(false);
  api.ensureProfile.mockResolvedValue({ status: 'unchanged', emailVerified: true });
  fb.listener = undefined;
});

describe('RequireAuth', () => {
  const page = (requireVerified?: boolean) => (
    <AuthProvider>
      <RequireAuth {...(requireVerified === undefined ? {} : { requireVerified })}>
        <p>protected content</p>
      </RequireAuth>
    </AuthProvider>
  );

  it('shows loading, never the page, until auth state is known', () => {
    render(page());
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.queryByText('protected content')).toBeNull();
  });

  it('sends signed-out users to /login/ without rendering the page', () => {
    render(page());
    emit(null);
    expect(fb.replace).toHaveBeenCalledWith('/login/');
    expect(screen.queryByText('protected content')).toBeNull();
  });

  it('sends unverified users to /check-email/ without rendering the page', () => {
    render(page());
    emit(ada(false));
    expect(fb.replace).toHaveBeenCalledWith('/check-email/');
    expect(screen.queryByText('protected content')).toBeNull();
  });

  it('renders the page for a verified user', () => {
    render(page());
    emit(ada(true));
    expect(screen.getByText('protected content')).toBeDefined();
    expect(fb.replace).not.toHaveBeenCalled();
  });

  it('lets unverified users through only where explicitly allowed (check-email)', () => {
    render(page(false));
    emit(ada(false));
    expect(screen.getByText('protected content')).toBeDefined();
  });

  it('hides the page again as soon as the user signs out', () => {
    render(page());
    emit(ada(true));
    emit(null);
    expect(screen.queryByText('protected content')).toBeNull();
    expect(fb.replace).toHaveBeenCalledWith('/login/');
  });
});

describe('RedirectIfSignedIn', () => {
  it('moves signed-in users on (verified → onboarding, unverified → check-email)', () => {
    const view = () => (
      <AuthProvider>
        <RedirectIfSignedIn>
          <p>login form</p>
        </RedirectIfSignedIn>
      </AuthProvider>
    );
    const first = render(view());
    emit(ada(true));
    expect(fb.replace).toHaveBeenLastCalledWith('/onboarding/');
    first.unmount();
    render(view());
    emit(ada(false));
    expect(fb.replace).toHaveBeenLastCalledWith('/check-email/');
  });
});

describe('AuthProvider → ensureProfile', () => {
  it('calls ensureProfile once per sign-in, again after verification, never when signed out', () => {
    render(
      <AuthProvider>
        <p>app</p>
      </AuthProvider>,
    );
    emit(null);
    expect(api.ensureProfile).not.toHaveBeenCalled();
    emit(ada(false));
    emit(ada(false)); // token refresh, same state
    expect(api.ensureProfile).toHaveBeenCalledTimes(1);
    emit(ada(true)); // verified: mirror must be refreshed
    expect(api.ensureProfile).toHaveBeenCalledTimes(2);
  });

  it('never calls ensureProfile mid-sign-up (token has no name yet), then does afterwards', () => {
    render(
      <AuthProvider>
        <p>app</p>
      </AuthProvider>,
    );
    api.isSignUpInProgress.mockReturnValue(true);
    emit(ada(false)); // account just created
    emit(ada(false)); // token refreshed after updateProfile
    expect(api.ensureProfile).not.toHaveBeenCalled();
    api.isSignUpInProgress.mockReturnValue(false);
    emit(ada(false));
    expect(api.ensureProfile).toHaveBeenCalledTimes(1);
  });

  it('retries ensureProfile on the next token event if it failed', async () => {
    api.ensureProfile.mockRejectedValueOnce(new Error('offline'));
    render(
      <AuthProvider>
        <p>app</p>
      </AuthProvider>,
    );
    emit(ada(true));
    await waitFor(() => {
      expect(api.ensureProfile).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    emit(ada(true));
    expect(api.ensureProfile).toHaveBeenCalledTimes(2);
  });
});

describe('CheckEmailPanel', () => {
  function renderPanel(verified: boolean) {
    render(
      <AuthProvider>
        <CheckEmailPanel />
      </AuthProvider>,
    );
    emit(ada(verified));
  }

  it('stays put and explains when the email is still unverified', async () => {
    api.refreshUser.mockResolvedValue(false);
    renderPanel(false);
    fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
    expect((await screen.findByRole('alert')).textContent).toBe(NOT_VERIFIED_YET);
    expect(fb.replace).not.toHaveBeenCalledWith('/onboarding/');
  });

  it('refreshes the profile mirror, then continues once verified', async () => {
    api.refreshUser.mockResolvedValue(true);
    renderPanel(false);
    api.ensureProfile.mockClear();
    fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
    await waitFor(() => {
      expect(fb.replace).toHaveBeenCalledWith('/onboarding/');
    });
    expect(api.ensureProfile).toHaveBeenCalledTimes(1);
  });

  it('Send again: sent, then a visible countdown with the button off until it ends', async () => {
    vi.useFakeTimers();
    try {
      api.resendVerification.mockResolvedValue(undefined);
      renderPanel(false);
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Send again' });
      expect(screen.queryByText(/You can send another email/)).toBeNull();
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      expect(screen.getByText(CHECK_EMAIL_MESSAGES.sent)).toBeTruthy();
      expect(screen.getByText('You can send another email in 60 s.')).toBeTruthy();
      expect(button.disabled).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText('You can send another email in 59 s.')).toBeTruthy();
      // One timer per second, each set after the last tick renders.
      for (let i = 0; i < 59; i += 1) {
        act(() => {
          vi.advanceTimersByTime(1000);
        });
      }
      expect(screen.queryByText(/You can send another email/)).toBeNull();
      expect(button.disabled).toBe(false);
      expect(api.resendVerification).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('always points to the spam folder', () => {
    renderPanel(false);
    expect(screen.getByText(CHECK_EMAIL_MESSAGES.spam)).toBeTruthy();
  });

  describe('with a pending invite (D-104)', () => {
    const INVITE = {
      companyId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      inviteId: 'abcdefghij0123456789',
      token: 'T'.repeat(43),
    };
    beforeEach(() => {
      savePendingInvite(INVITE);
    });
    afterEach(() => {
      clearPendingInvite();
    });

    it('says to keep this tab, and to open the link again in another browser', () => {
      renderPanel(false);
      expect(screen.getByText(CHECK_EMAIL_MESSAGES.keepTab)).toBeTruthy();
      expect(CHECK_EMAIL_MESSAGES.keepTab).toContain(
        'If you verify in another browser, open your invite link again there.',
      );
    });

    it('this tab continues to the invite once told the email is verified', async () => {
      api.refreshUser.mockResolvedValue(true);
      renderPanel(false);
      fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
      await waitFor(() => {
        expect(fb.replace).toHaveBeenCalledWith('/invite/');
      });
      expect(fb.replace).not.toHaveBeenCalledWith('/onboarding/');
      // Nothing about the invite was written or removed here.
      expect(sessionStorage.getItem('pilotbin.pendingInvite')).toContain(INVITE.inviteId);
    });

    it('a token refresh that shows the email verified moves on to the invite too', () => {
      renderPanel(false);
      emit(ada(true));
      expect(fb.replace).toHaveBeenCalledWith('/invite/');
    });
  });

  it('without a pending invite: no tab advice', () => {
    renderPanel(false);
    expect(screen.queryByText(CHECK_EMAIL_MESSAGES.keepTab)).toBeNull();
  });

  // The owner's report, reproduced (D-104): verified in another browser, which has no pending
  // invite (it lives only in the first tab, D-068), the user is sent to onboarding.
  it('another browser, verified, with no pending invite in it: onboarding', async () => {
    api.refreshUser.mockResolvedValue(true);
    renderPanel(false);
    fireEvent.click(screen.getByRole('button', { name: "I've verified my email" }));
    await waitFor(() => {
      expect(fb.replace).toHaveBeenCalledWith('/onboarding/');
    });
  });
});
