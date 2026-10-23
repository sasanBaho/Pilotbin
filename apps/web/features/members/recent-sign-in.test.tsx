import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../test-support/axe';

const state = vi.hoisted(() => ({
  log: [] as string[],
  methods: { password: true, google: false },
  reauthPassword: vi.fn(),
  reauthGoogle: vi.fn(),
}));

vi.mock('../auth/api/auth-client', () => ({
  signInMethods: () => state.methods,
  reauthenticateWithPassword: state.reauthPassword,
  reauthenticateWithGoogle: state.reauthGoogle,
  refreshIdToken: () => {
    state.log.push('refresh');
    return Promise.resolve();
  },
}));

import { ReauthCancelled, useRecentSignIn } from './recent-sign-in';

const user = { uid: 'alice', email: 'alice@example.com' } as never;
const recent = () => Object.assign(new Error('RECENT_SIGN_IN_REQUIRED'), {});

/** Runs `action` through the hook when the button is pressed, and shows the outcome. */
function Harness({ action }: { action: () => Promise<string> }) {
  const { run, dialog } = useRecentSignIn(user);
  const [outcome, setOutcome] = useState('');
  return (
    <main>
      <button
        type="button"
        onClick={() => {
          run(action).then(
            (value) => {
              setOutcome(`ok:${value}`);
            },
            (error: unknown) => {
              setOutcome(
                error instanceof ReauthCancelled
                  ? 'cancelled'
                  : `failed:${(error as Error).message}`,
              );
            },
          );
        }}
      >
        Do it
      </button>
      <p data-testid="outcome">{outcome}</p>
      {dialog}
    </main>
  );
}

/** An action that fails with RECENT_SIGN_IN_REQUIRED `failures` times, then succeeds. */
function flaky(failures: number) {
  let calls = 0;
  return vi.fn(() => {
    calls += 1;
    state.log.push(`action#${String(calls)}`);
    return calls <= failures ? Promise.reject(recent()) : Promise.resolve('done');
  });
}

const outcome = () => screen.getByTestId('outcome').textContent;

beforeEach(() => {
  state.log = [];
  state.methods = { password: true, google: false };
  state.reauthPassword.mockReset();
  state.reauthGoogle.mockReset();
  state.reauthPassword.mockImplementation(() => {
    state.log.push('reauth');
    return Promise.resolve();
  });
  state.reauthGoogle.mockImplementation(() => {
    state.log.push('reauth-google');
    return Promise.resolve();
  });
});

async function confirmWith(password: string) {
  fireEvent.change(await screen.findByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
}

describe('useRecentSignIn (D-064, D-067 amendment e, D-068)', () => {
  it('without RECENT_SIGN_IN_REQUIRED: runs once, no dialog', async () => {
    const action = flaky(0);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    await waitFor(() => {
      expect(outcome()).toBe('ok:done');
    });
    expect(state.log).toEqual(['action#1']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('re-authenticates, force-refreshes the token, THEN retries exactly once', async () => {
    const action = flaky(1);
    const { container } = render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    expect(await screen.findByRole('dialog', { name: "Confirm it's you" })).toBeTruthy();
    await expectNoAxeViolations(container);
    await confirmWith('correct horse battery');
    await waitFor(() => {
      expect(outcome()).toBe('ok:done');
    });
    expect(state.log).toEqual(['action#1', 'reauth', 'refresh', 'action#2']);
    expect(state.reauthPassword).toHaveBeenCalledWith(user, 'correct horse battery');
    // The outcome can land a render before the dialog closes: wait for it to go.
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('a second RECENT_SIGN_IN_REQUIRED after the retry reaches the caller; no third call', async () => {
    const action = flaky(5);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    await confirmWith('pw');
    await waitFor(() => {
      expect(outcome()).toBe('failed:RECENT_SIGN_IN_REQUIRED');
    });
    expect(action).toHaveBeenCalledTimes(2);
    expect(state.log).toEqual(['action#1', 'reauth', 'refresh', 'action#2']);
  });

  it('Cancel: the action is not retried, the token is not refreshed', async () => {
    const action = flaky(1);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(outcome()).toBe('cancelled');
    });
    expect(state.log).toEqual(['action#1']);
  });

  it('Escape cancels the same way', async () => {
    const action = flaky(1);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    fireEvent(await screen.findByRole('dialog'), new Event('cancel', { cancelable: true }));
    await waitFor(() => {
      expect(outcome()).toBe('cancelled');
    });
    expect(state.log).toEqual(['action#1']);
  });

  it('a wrong password: a message, no refresh, no retry; then the right one works', async () => {
    state.reauthPassword.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error('x'), { code: 'auth/invalid-credential' })),
    );
    const action = flaky(1);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    await confirmWith('wrong');
    expect((await screen.findByRole('alert')).textContent).toBe("That password isn't right.");
    expect(state.log).toEqual(['action#1']);
    await confirmWith('right');
    await waitFor(() => {
      expect(outcome()).toBe('ok:done');
    });
    expect(state.log).toEqual(['action#1', 'reauth', 'refresh', 'action#2']);
  });

  it('an empty password is asked for, not sent', async () => {
    render(<Harness action={flaky(1)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter your password.');
    expect(state.reauthPassword).not.toHaveBeenCalled();
  });

  it('a Google account confirms with Google, then refreshes, then retries', async () => {
    state.methods = { password: false, google: true };
    const action = flaky(1);
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => {
      expect(outcome()).toBe('ok:done');
    });
    expect(state.log).toEqual(['action#1', 'reauth-google', 'refresh', 'action#2']);
  });

  it('a closed Google window: a message, nothing retried', async () => {
    state.methods = { password: false, google: true };
    state.reauthGoogle.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error('x'), { code: 'auth/popup-closed-by-user' })),
    );
    render(<Harness action={flaky(1)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The Google window was closed. Try again.',
    );
    expect(state.log).toEqual(['action#1']);
  });

  it('any other failure passes straight through, without a dialog', async () => {
    const action = vi.fn(() => Promise.reject(new Error('LAST_MANAGER')));
    render(<Harness action={action} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    await waitFor(() => {
      expect(outcome()).toBe('failed:LAST_MANAGER');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(action).toHaveBeenCalledTimes(1);
  });
});
