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

const ACME = { companyId: 'a'.repeat(32), companyName: 'Acme Signs', role: 'manager' as const };
const PAT = { displayName: 'Pat Q. Jones', email: 'pat@example.com' };
/** next/link drops the trailing slash under jsdom (the export's trailingSlash isn't loaded here). */
const path = (href: string | null) => href?.replace(/\/(?=\?|$)/, '') ?? null;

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

describe('AccountMenu (D-105)', () => {
  it('named by the person; shows their initials', () => {
    render(<AccountMenu user={PAT} companies={[ACME]} />);
    const button = screen.getByRole('button', { name: 'Account: Pat Q. Jones' });
    expect(button.textContent).toContain('PQ');
  });

  it('without a name, the email names it', () => {
    render(<AccountMenu user={{ displayName: null, email: 'sam@example.com' }} companies={[]} />);
    expect(screen.getByRole('button', { name: 'Account: sam@example.com' })).toBeTruthy();
  });

  it('with companies: My companies, Create another company, Sign out', () => {
    render(<AccountMenu user={PAT} companies={[ACME]} />);
    expect(open().map((item) => [item.textContent, path(item.getAttribute('href'))])).toEqual([
      ['My companies', '/companies'],
      ['Create another company', '/companies?create=1'],
      ['Sign out', null],
    ]);
  });

  it('employee-only (D-106): no Create another company', () => {
    render(<AccountMenu user={PAT} companies={[{ ...ACME, role: 'employee' }]} />);
    expect(open().map((item) => item.textContent)).toEqual(['My companies', 'Sign out']);
  });

  it('a manager anywhere (D-106): Create another company', () => {
    render(
      <AccountMenu
        user={PAT}
        companies={[
          { ...ACME, role: 'employee' },
          { ...ACME, companyId: 'b'.repeat(32), companyName: 'Other', role: 'manager' },
        ]}
      />,
    );
    expect(open().map((item) => item.textContent)).toContain('Create another company');
  });

  it.each([
    ['no companies', []],
    ['the list not known', null],
  ])('%s: only Sign out', (_, companies) => {
    render(<AccountMenu user={PAT} companies={companies} />);
    expect(open().map((item) => item.textContent)).toEqual(['Sign out']);
  });

  it('Sign out signs out, forgets the cached catalog names (D-079), and goes to sign-in', async () => {
    render(<AccountMenu user={PAT} companies={[ACME]} />);
    const signOut = open()[2];
    await act(async () => {
      fireEvent.click(signOut as HTMLElement);
      await Promise.resolve();
    });
    expect(state.signOut).toHaveBeenCalledTimes(1);
    expect(state.clear).toHaveBeenCalled();
    expect(state.replace).toHaveBeenCalledWith('/login/');
  });
});
