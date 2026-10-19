import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
import { CheckEmailPanel, NOT_VERIFIED_YET } from './components/check-email-panel';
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

  it('rate-limits resending on the client', async () => {
    api.resendVerification.mockResolvedValue(undefined);
    renderPanel(false);
    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    const button = await screen.findByRole('button', { name: /Resend email \(60 s\)/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
