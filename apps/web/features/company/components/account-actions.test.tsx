import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  signOut: vi.fn(() => Promise.resolve()),
  clear: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: state.signOut }));
vi.mock('../../items/queries/reference-names', () => ({ clearReferenceNames: state.clear }));

import { AccountActions } from './account-actions';

describe('signing out', () => {
  it('signs out, forgets the cached catalog names (D-079), and goes to sign-in', async () => {
    render(<AccountActions email="pat@example.com" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      await Promise.resolve();
    });
    expect(state.signOut).toHaveBeenCalled();
    expect(state.clear).toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledWith('/login/');
  });
});
