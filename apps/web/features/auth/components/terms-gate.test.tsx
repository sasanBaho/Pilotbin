import { TERMS_VERSION } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => {
  const initial: { auth: unknown; acceptance: unknown; readFor: Array<string | null> } = {
    auth: { status: 'loading' },
    acceptance: { state: 'loading' },
    readFor: [],
  };
  return initial;
});
const api = vi.hoisted(() => ({ acceptTerms: vi.fn(), signOutUser: vi.fn() }));

vi.mock('../auth-provider', () => ({ useAuth: () => state.auth }));
vi.mock('../queries/use-terms-acceptance', () => ({
  useTermsAcceptance: (uid: string | null) => {
    state.readFor.push(uid);
    return state.acceptance;
  },
}));
vi.mock('../api/auth-client', () => api);
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

import { TERMS_MESSAGES, TermsGate } from './terms-gate';

const user = { uid: 'ada', email: 'ada@example.com', displayName: 'Ada' };
const signedIn = (emailVerified: boolean) => ({ status: 'signed_in', user, emailVerified });
const ready = (agreedVersion: string | null) => ({
  state: 'ready',
  accepted: agreedVersion === TERMS_VERSION,
  agreedVersion,
});
const page = () => (
  <TermsGate>
    <p>the app</p>
  </TermsGate>
);

beforeEach(() => {
  vi.resetAllMocks();
  state.readFor = [];
  state.auth = signedIn(true);
  state.acceptance = ready(null);
});

describe('TermsGate (D-171)', () => {
  it.each([
    ['signed out', { status: 'signed_out' }],
    ['still loading', { status: 'loading' }],
    ['unverified (on /check-email, or waiting for a fresh token, D-170)', signedIn(false)],
  ])('%s: passes through, and reads nothing', (_label, auth) => {
    state.auth = auth;
    render(page());
    expect(screen.getByText('the app')).toBeDefined();
    expect(state.readFor.every((uid) => uid === null)).toBe(true);
  });

  it('agreed to the version in force: the app', () => {
    state.acceptance = ready(TERMS_VERSION);
    render(page());
    expect(screen.getByText('the app')).toBeDefined();
    expect(state.readFor).toContain('ada');
  });

  it('loading the profile: a status, never the app', () => {
    state.acceptance = { state: 'loading' };
    render(page());
    expect(screen.getByRole('status')).toBeDefined();
    expect(screen.queryByText('the app')).toBeNull();
  });

  it('the profile read failed: the load error, never the app', () => {
    state.acceptance = { state: 'error' };
    render(page());
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeDefined();
    expect(screen.queryByText('the app')).toBeNull();
  });

  it('never agreed: the screen with both links in a new tab, and nothing else', async () => {
    const { container } = render(page());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(TERMS_MESSAGES.title);
    expect(screen.getByText(TERMS_MESSAGES.firstTime)).toBeDefined();
    expect(screen.queryByText('the app')).toBeNull();
    const main = screen.getByRole('main');
    const terms = main.querySelector('a[href="https://www.pilotbin.com/terms"]');
    const privacy = main.querySelector('a[href="https://www.pilotbin.com/privacy"]');
    for (const link of [terms, privacy]) {
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDefined();
    await expectNoAxeViolations(container);
  });

  it('an older version on record (a version bump): asks again, saying they changed', () => {
    state.acceptance = ready('2020-01-01');
    render(page());
    expect(screen.getByText(TERMS_MESSAGES.updated)).toBeDefined();
    expect(screen.queryByText('the app')).toBeNull();
  });

  it('"I agree" records the agreement once, however many taps', async () => {
    let finish: () => void = () => undefined;
    api.acceptTerms.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    render(page());
    const button = screen.getByRole('button', { name: 'I agree' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.acceptTerms).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    // The live profile opens the app once the agreement lands.
    state.acceptance = ready(TERMS_VERSION);
    render(page());
    expect(screen.getByText('the app')).toBeDefined();
  });

  it('a failed save says so and offers the button again; the app stays closed', async () => {
    api.acceptTerms.mockRejectedValue(new Error('offline'));
    render(page());
    fireEvent.click(screen.getByRole('button', { name: 'I agree' }));
    expect((await screen.findByRole('alert')).textContent).toBe(TERMS_MESSAGES.failed);
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'I agree' }).disabled).toBe(
        false,
      );
    });
    expect(screen.queryByText('the app')).toBeNull();
  });
});
