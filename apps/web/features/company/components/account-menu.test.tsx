import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  signOut: vi.fn(() => Promise.resolve()),
  clear: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: state.signOut }));
vi.mock('../../items/queries/reference-names', () => ({ clearReferenceNames: state.clear }));

import { AccountMenu, initialsOf } from './account-menu';

const PAT = { displayName: 'Pat Q. Jones', email: 'pat@example.com' };

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
  return within(screen.getByRole('menu')).getAllByRole('menuitem');
};

describe('initialsOf', () => {
  it.each([
    ['Pat Q. Jones', 'pat@example.com', 'PQ'],
    ['  morgan  ', null, 'M'],
    ['élodie durand', null, 'ÉD'],
    [null, 'sam@example.com', 'S'],
    ['', '', '?'],
    [null, null, '?'],
  ])('%j, %j → %j', (name, email, initials) => {
    expect(initialsOf(name, email)).toBe(initials);
  });
});

describe('AccountMenu (D-105, D-121)', () => {
  it('named by the person; shows their initials', () => {
    render(<AccountMenu user={PAT} />);
    const button = screen.getByRole('button', { name: 'Account: Pat Q. Jones' });
    expect(button.textContent).toContain('PQ');
  });

  it('without a name, the email names it', () => {
    render(<AccountMenu user={{ displayName: null, email: 'sam@example.com' }} />);
    expect(screen.getByRole('button', { name: 'Account: sam@example.com' })).toBeTruthy();
  });

  it('only Sign out: no My companies, no Create another company (D-121)', () => {
    render(<AccountMenu user={PAT} />);
    expect(open().map((item) => [item.textContent, item.getAttribute('href')])).toEqual([
      ['Sign out', null],
    ]);
  });

  it('Text alerts first when the company chose the person for its texts (D-202)', () => {
    render(<AccountMenu user={PAT} textAlertsHref="/c/text-alerts/?company=x" />);
    expect(open().map((item) => [item.textContent, item.getAttribute('href')])).toEqual([
      // next/link may drop the trailing slash in tests.
      ['Text alerts', expect.stringMatching(/^\/c\/text-alerts\/?\?company=x$/)],
      ['Sign out', null],
    ]);
  });

  it('Sign out signs out, forgets the cached catalog names (D-079), and goes to sign-in', async () => {
    render(<AccountMenu user={PAT} />);
    const [signOut] = open();
    await act(async () => {
      fireEvent.click(signOut as HTMLElement);
      await Promise.resolve();
    });
    expect(state.signOut).toHaveBeenCalledTimes(1);
    expect(state.clear).toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledWith('/login/');
  });
});
