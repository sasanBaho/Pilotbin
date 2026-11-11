import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => ({
  search: new URLSearchParams(),
  call: vi.fn<(token: string) => Promise<unknown>>(),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../unsubscribe-client', () => ({ unsubscribeEmail: state.call }));

import { UNSUBSCRIBE_MESSAGES as M, UnsubscribeView } from './unsubscribe-view';

const TOKEN = `${'A'.repeat(40)}.${'b'.repeat(43)}`;

beforeEach(() => {
  state.search = new URLSearchParams({ t: TOKEN });
  state.call.mockReset();
  state.call.mockResolvedValue({ done: true });
});

async function press() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: M.confirm }));
    await Promise.resolve();
  });
}

describe('the unsubscribe page (D-180 §8)', () => {
  it('one button, then done; no account or company named', async () => {
    render(<UnsubscribeView />);
    expect(screen.getByRole('heading', { name: M.title })).toBeTruthy();
    await press();
    expect(state.call).toHaveBeenCalledWith(TOKEN);
    expect(screen.getByRole('status').textContent).toBe(M.done);
  });

  it('a malformed link calls nothing and says it doesn’t work', () => {
    state.search = new URLSearchParams({ t: 'nope' });
    render(<UnsubscribeView />);
    expect(screen.getByRole('heading', { name: M.badTitle })).toBeTruthy();
    expect(state.call).not.toHaveBeenCalled();
  });

  it('a link the server refuses looks the same as a malformed one', async () => {
    state.call.mockRejectedValue(
      Object.assign(new Error('x'), {
        code: 'functions/invalid-argument',
        message: 'INVALID_INPUT',
      }),
    );
    render(<UnsubscribeView />);
    await press();
    expect(screen.getByRole('heading', { name: M.badTitle })).toBeTruthy();
  });

  it('offline: says so, and the button stays', async () => {
    state.call.mockRejectedValue(new Error('offline'));
    render(<UnsubscribeView />);
    await press();
    expect(screen.getByText(M.failed)).toBeTruthy();
    expect(screen.getByRole('button', { name: M.confirm })).toBeTruthy();
  });

  it('no axe violations', async () => {
    const { container } = render(<UnsubscribeView />);
    await expectNoAxeViolations(container);
  });
});
