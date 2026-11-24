import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Users } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  signOut: vi.fn(() => Promise.resolve()),
  clear: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: state.signOut }));
vi.mock('../../items/queries/reference-names', () => ({ clearReferenceNames: state.clear }));
// The app is exported with trailingSlash (next.config.ts), where next/link keeps the slash: the
// company pages' links are checked as built (D-206: they are next/link links now).
vi.stubEnv('__NEXT_TRAILING_SLASH', 'true');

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

  it('headed by the name and email; a manager’s company pages, then Sign out apart (D-204)', () => {
    render(
      <AccountMenu
        user={PAT}
        links={[
          { label: 'Settings', href: '/c/settings/?company=x', current: true },
          { label: 'Members', href: '/c/members/?company=x', current: false },
        ]}
      />,
    );
    expect(
      open().map((item) => [
        item.textContent,
        item.getAttribute('href'),
        item.getAttribute('aria-current'),
      ]),
    ).toEqual([
      // Plain links that load the page (the navigation's own kind), so the slash stays.
      ['Settings', '/c/settings/?company=x', 'page'],
      ['Members', '/c/members/?company=x', null],
      ['Sign out', null, null],
    ]);
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('Pat Q. Jones')).toBeTruthy();
    expect(within(menu).getByText('pat@example.com')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' }).className).toContain(
      'border-t',
    );
  });

  it('the name only on phones (it is beside the initials from 640 px); icons in tiles (2026-11-23)', () => {
    render(
      <AccountMenu
        user={PAT}
        links={[{ label: 'Members', href: '/c/members/?company=x', current: false, icon: Users }]}
      />,
    );
    open();
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('Pat Q. Jones').className).toContain('sm:hidden');
    expect(within(menu).getByText('Signed in as').className).toMatch(/^hidden .*\bsm:block\b/);
    for (const name of ['Members', 'Sign out']) {
      const item = within(menu).getByRole('menuitem', { name });
      expect(item.querySelector('span[aria-hidden="true"] svg'), name).not.toBeNull();
    }
    // No row or header colour: only the icon tile changes (owner, 2026-11-23).
    for (const item of within(menu).getAllByRole('menuitem')) {
      expect(item.className).not.toMatch(/bg-accent-tint|hover:bg-/);
    }
    expect(menu.innerHTML).not.toContain('bg-accent-tint');
    // Sign out's tile reddens on hover, the others turn tangerine.
    expect(
      within(menu).getByRole('menuitem', { name: 'Sign out' }).querySelector('span')?.className,
    ).toContain('group-hover:bg-danger-bg');
    expect(
      within(menu).getByRole('menuitem', { name: 'Members' }).querySelector('span')?.className,
    ).toContain('group-hover:bg-tile-strong');
  });

  it('without a name, the email heads it once', () => {
    render(<AccountMenu user={{ displayName: null, email: 'sam@example.com' }} />);
    open();
    expect(within(screen.getByRole('menu')).getAllByText('sam@example.com')).toHaveLength(1);
  });

  it('a mouse resting on it opens it without moving focus; leaving closes it; a click keeps it', () => {
    vi.useFakeTimers();
    try {
      render(<AccountMenu user={PAT} />);
      const button = screen.getByRole('button', { name: /^Account: / });
      const wrapper = button.parentElement as HTMLElement;
      fireEvent.pointerEnter(wrapper, { pointerType: 'mouse' });
      expect(screen.getByRole('menu')).toBeTruthy();
      expect(document.activeElement).not.toBe(screen.getByRole('menuitem', { name: 'Sign out' }));
      fireEvent.pointerLeave(wrapper, { pointerType: 'mouse' });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.queryByRole('menu')).toBeNull();
      // Back over it, then a click: it stays open after the mouse leaves.
      fireEvent.pointerEnter(wrapper, { pointerType: 'mouse' });
      fireEvent.click(button);
      fireEvent.pointerLeave(wrapper, { pointerType: 'mouse' });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByRole('menu')).toBeTruthy();
      // A touch never opens it by hovering.
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      fireEvent.pointerEnter(wrapper, { pointerType: 'touch' });
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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
