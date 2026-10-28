import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';

/**
 * The header's bell (D-118), in the real shell: shown only with something to act on; its name
 * says each count and kind, the badge the total (at most "99+"); one kind links straight to its
 * page, two open a small menu; a change after the first load is said politely.
 */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const state = vi.hoisted(() => ({
  pathname: '/c/catalog/',
  toConfirm: vi.fn<() => Promise<number>>(),
  open: vi.fn<() => Promise<number>>(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    emailVerified: true,
    user: { uid: 'alice', email: 'alice@example.com', displayName: 'Alice Manager' },
  }),
}));
vi.mock('../../company/queries/use-memberships', () => ({
  useMemberships: () => ({ state: 'ready', companies: [] }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme Signs', timeZone: 'UTC' }),
}));
vi.mock('../../members/api/members-client', () => ({
  getEntitlement: () =>
    Promise.resolve({
      accessMode: 'full',
      readOnlyReason: null,
      subscriptionStatus: 'trialing',
      trialEndsAt: Date.now(),
      showTrialBanner: false,
    } satisfies GetEntitlementResult),
  leaveCompany: vi.fn(),
}));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: vi.fn() }));
vi.mock('../../../lib/env', () => ({ readPublicEnv: () => ({ supportEmail: undefined }) }));
vi.mock('../queries/notification-queries', () => ({
  notificationsApi: { itemsToConfirm: state.toConfirm, openRequestCount: state.open },
}));

import { CompanyShell } from '../../company/components/company-shell';

const renderShell = (role: 'manager' | 'employee') =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <CompanyShell>
        <main>
          <h1>Page</h1>
        </main>
      </CompanyShell>
    </CompanyContext>,
  );
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
const header = () => within(screen.getByRole('banner'));
const bell = () =>
  [
    ...header().queryAllByRole('link', { name: /^Notifications/ }),
    ...header().queryAllByRole('button', { name: /^Notifications/ }),
  ][0] ?? null;
const badge = (el: HTMLElement) =>
  el.querySelector('[aria-hidden="true"].rounded-full')?.textContent;
const statusText = () => header().getByRole('status').textContent;
const comeBack = () =>
  act(async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });

beforeEach(() => {
  state.pathname = '/c/catalog/';
  state.toConfirm.mockReset();
  state.open.mockReset();
  state.toConfirm.mockResolvedValue(0);
  state.open.mockResolvedValue(0);
});

describe('the bell (D-118)', () => {
  it.each(['employee', 'manager'] as const)(
    'nothing to act on (%s): no bell at all',
    async (role) => {
      const { container } = renderShell(role);
      await settle();
      expect(bell()).toBeNull();
      expect(header().queryByText(/^\d+\+?$/)).toBeNull();
      await expectNoAxeViolations(container);
    },
  );

  it('an employee with items to confirm: a link straight to To confirm; no request count read', async () => {
    state.toConfirm.mockResolvedValue(3);
    const { container } = renderShell('employee');
    await settle();
    const link = header().getByRole('link', { name: 'Notifications, 3 items to confirm' });
    expect(link.getAttribute('href')).toBe(`/c/items/confirm/?company=${C}`);
    expect(badge(link)).toBe('3');
    // A 44 px target.
    expect(link.className).toMatch(/\bsize-11\b/);
    expect(state.toConfirm).toHaveBeenCalledWith(C, 'alice');
    expect(state.open).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('a manager with open requests only: straight to Activity → Requests', async () => {
    state.open.mockResolvedValue(2);
    renderShell('manager');
    await settle();
    const link = header().getByRole('link', { name: 'Notifications, 2 open requests' });
    expect(link.getAttribute('href')).toBe(`/c/activity/?view=requests&company=${C}`);
    expect(badge(link)).toBe('2');
    expect(state.open).toHaveBeenCalledWith(C);
  });

  it('a manager with both: a menu with each, by keyboard, focus back on Escape', async () => {
    state.toConfirm.mockResolvedValue(3);
    state.open.mockResolvedValue(1);
    const { container } = renderShell('manager');
    await settle();
    const button = header().getByRole('button', {
      name: 'Notifications, 3 items to confirm, 1 open request',
    });
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(badge(button)).toBe('4');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => [item.textContent, item.getAttribute('href')])).toEqual([
      ['3 items to confirm', `/c/items/confirm/?company=${C}`],
      ['1 open request', `/c/activity/?view=requests&company=${C}`],
    ]);
    expect(document.activeElement).toBe(items[0]);
    await expectNoAxeViolations(container);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('the badge stops at "99+"; the name keeps the real count', async () => {
    state.toConfirm.mockResolvedValue(150);
    renderShell('employee');
    await settle();
    const link = header().getByRole('link', { name: 'Notifications, 150 items to confirm' });
    expect(badge(link)).toBe('99+');
  });

  it('a count that cannot be read is left out, never guessed', async () => {
    state.toConfirm.mockRejectedValue(new Error('offline'));
    state.open.mockResolvedValue(2);
    renderShell('manager');
    await settle();
    expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 2 open requests');
  });

  it('only changes after the first load are said, politely', async () => {
    state.toConfirm.mockResolvedValue(3);
    renderShell('employee');
    await settle();
    expect(header().getByRole('status').getAttribute('aria-live')).toBe('polite');
    expect(statusText()).toBe('');
    state.toConfirm.mockResolvedValue(4);
    await comeBack();
    await waitFor(() => {
      expect(statusText()).toBe('Notifications, 4 items to confirm.');
    });
    state.toConfirm.mockResolvedValue(0);
    await comeBack();
    await waitFor(() => {
      expect(statusText()).toBe('No notifications.');
    });
    expect(bell()).toBeNull();
  });

  it("a manager's first load is one load: the second count to arrive is not said", async () => {
    let answer: (n: number) => void = () => undefined;
    state.toConfirm.mockResolvedValue(3);
    state.open.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderShell('manager');
    await settle();
    await act(async () => {
      answer(2);
      await Promise.resolve();
    });
    await settle();
    expect(bell()).not.toBeNull();
    expect(statusText()).toBe('');
  });

  it('on Home the open requests come from the page: the shell counts none itself', async () => {
    state.pathname = '/c/dashboard/';
    state.toConfirm.mockResolvedValue(2);
    renderShell('manager');
    await settle();
    expect(state.open).not.toHaveBeenCalled();
    expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 2 items to confirm');
  });
});
