import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../company-context';

const DAY = 86_400_000;
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  pathname: '/c/dashboard/',
  entitlement: vi.fn(),
  leave: vi.fn(),
  replace: vi.fn(),
  supportEmail: undefined as string | undefined,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    emailVerified: true,
    user: { email: 'alice@example.com' },
  }),
}));
vi.mock('../queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme Signs', timeZone: 'America/Toronto' }),
}));
vi.mock('../../members/api/members-client', () => ({
  getEntitlement: state.entitlement,
  leaveCompany: state.leave,
}));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: vi.fn() }));
vi.mock('../../../lib/env', () => ({
  readPublicEnv: () => ({ supportEmail: state.supportEmail }),
}));

import { useCompanyEntitlement } from '../entitlement-context';
import { CompanyShell } from './company-shell';

const result = (fields: Partial<GetEntitlementResult>): GetEntitlementResult => ({
  accessMode: 'full',
  subscriptionStatus: 'trialing',
  trialEndsAt: Date.now() + 20 * DAY,
  showTrialBanner: false,
  ...fields,
});
const blocked = () => Object.assign(new Error('ENTITLEMENT_BLOCKED'), {});

function Page() {
  const { entitlement, refresh } = useCompanyEntitlement();
  return (
    <main>
      <h1>Page body</h1>
      <p>entitlement: {entitlement.state}</p>
      <button type="button" onClick={refresh}>
        refresh
      </button>
    </main>
  );
}

function renderShell(role: 'manager' | 'employee' = 'manager') {
  return render(
    <CompanyContext value={{ companyId: C, role }}>
      <CompanyShell>
        <Page />
      </CompanyShell>
    </CompanyContext>,
  );
}

beforeEach(() => {
  state.pathname = '/c/dashboard/';
  state.entitlement.mockReset();
  state.entitlement.mockResolvedValue(result({}));
  state.leave.mockReset();
  state.replace.mockReset();
  state.supportEmail = undefined;
});

describe('company navigation (D-068 decision 11)', () => {
  it('links Items and Members for this company, marking the current page (D-079)', async () => {
    state.pathname = '/c/members/';
    const { container } = renderShell();
    const nav = screen.getByRole('navigation', { name: 'Company' });
    expect(within(nav).getByRole('link', { name: 'Items' }).getAttribute('href')).toBe(
      `/c/items/?company=${C}`,
    );
    const members = within(nav).getByRole('link', { name: 'Members' });
    expect(members.getAttribute('href')).toBe(`/c/members/?company=${C}`);
    expect(members.getAttribute('aria-current')).toBe('page');
    expect(
      within(nav).getByRole('link', { name: 'Items' }).getAttribute('aria-current'),
    ).toBeNull();
    // No Dashboard link until Phase 5 (D-079).
    expect(within(nav).queryByRole('link', { name: 'Dashboard' })).toBeNull();
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });
  it('Catalog, Settings, Activity and Members are linked for managers only (D-096); Settings is current on its page', async () => {
    state.pathname = '/c/settings/';
    const manager = renderShell('manager');
    const settings = within(screen.getByRole('navigation', { name: 'Company' })).getByRole('link', {
      name: 'Settings',
    });
    expect(settings.getAttribute('href')).toBe(`/c/settings/?company=${C}`);
    expect(settings.getAttribute('aria-current')).toBe('page');
    const managerNav = screen.getByRole('navigation', { name: 'Company' });
    expect(
      within(managerNav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Items', 'Catalog', 'Activity', 'Members', 'Settings']);
    expect(within(managerNav).getByRole('link', { name: 'Catalog' }).getAttribute('href')).toBe(
      `/c/catalog/?company=${C}`,
    );
    expect(within(managerNav).getByRole('link', { name: 'Activity' }).getAttribute('href')).toBe(
      `/c/activity/?company=${C}`,
    );
    await screen.findByText('entitlement: ready');
    manager.unmount();

    renderShell('employee');
    const nav = screen.getByRole('navigation', { name: 'Company' });
    expect(within(nav).queryByRole('link', { name: 'Settings' })).toBeNull();
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Items']);
    expect(within(nav).queryByRole('link', { name: 'Members' })).toBeNull();
    await screen.findByText('entitlement: ready');
  });
});

describe('entitlement (one read per company load)', () => {
  it('reads it once, offers it to the page, and re-reads on refresh', async () => {
    renderShell();
    await screen.findByText('entitlement: ready');
    expect(state.entitlement).toHaveBeenCalledTimes(1);
    expect(state.entitlement).toHaveBeenCalledWith(C);
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }));
    await waitFor(() => {
      expect(state.entitlement).toHaveBeenCalledTimes(2);
    });
  });

  it('a read error shows no banner and does not hide the page', async () => {
    state.entitlement.mockRejectedValue(new Error('network'));
    renderShell();
    await screen.findByText('entitlement: error');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Page body' })).toBeTruthy();
  });
});

describe('trial banner (D-065, D-068 §6, decision 4)', () => {
  it('trial ending: the date in the company time zone and the days left', async () => {
    const end = Date.UTC(2030, 9, 29, 12);
    state.entitlement.mockResolvedValue(result({ showTrialBanner: true, trialEndsAt: end }));
    const { container } = renderShell();
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toMatch(/^Your free trial ends on Tue 29 Oct \(in \d+ days\)\.$/);
    await expectNoAxeViolations(container);
  });

  it('no banner while the trial has a while to go', async () => {
    renderShell();
    await screen.findByText('entitlement: ready');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('read-only: an amber notice that changes are off, always', async () => {
    state.entitlement.mockResolvedValue(
      result({
        accessMode: 'read_only',
        subscriptionStatus: 'trial_expired',
        showTrialBanner: true,
      }),
    );
    renderShell();
    expect((await screen.findByRole('status')).textContent).toBe(
      'Your trial has ended. You can still view your data, but changes are turned off.',
    );
  });

  it('"Contact us to extend" only for managers, and only when the support address is set', async () => {
    state.entitlement.mockResolvedValue(
      result({ showTrialBanner: true, trialEndsAt: Date.now() + 2 * DAY }),
    );
    renderShell();
    expect((await screen.findByRole('status')).textContent).not.toMatch(/Contact us/);

    state.supportEmail = 'help@pilotbin.example';
    const manager = renderShell();
    const link = await within(manager.container).findByRole('link', {
      name: 'help@pilotbin.example',
    });
    expect(link.getAttribute('href')).toBe('mailto:help@pilotbin.example');
    expect(within(manager.container).getByRole('status').textContent).toMatch(
      /Contact us to extend/,
    );

    const employee = renderShell('employee');
    await within(employee.container).findByRole('status');
    expect(within(employee.container).getByRole('status').textContent).not.toMatch(/Contact us/);
  });
});

describe('blocked company (D-068 §6, decision 5)', () => {
  it('replaces the page with the suspended screen: Manage members for managers, Leave for all', async () => {
    state.entitlement.mockRejectedValue(blocked());
    const { container } = renderShell('manager');
    expect(
      await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Manage members' }).getAttribute('href')).toBe(
      `/c/members/?company=${C}`,
    );
    expect(screen.getByRole('button', { name: 'Leave this company' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('employees get Leave but not Manage members', async () => {
    state.entitlement.mockRejectedValue(blocked());
    renderShell('employee');
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('link', { name: 'Manage members' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave this company' })).toBeTruthy();
  });

  it('the members page still renders, so managers can remove and revoke', async () => {
    state.pathname = '/c/members/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell();
    expect(await screen.findByText('entitlement: blocked')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Page body' })).toBeTruthy();
  });

  it('an employee on the members address gets the suspended screen, with Leave (D-096)', async () => {
    state.pathname = '/c/members/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell('employee');
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave this company' })).toBeTruthy();
  });

  it('the settings page is replaced by the suspended screen', async () => {
    state.pathname = '/c/settings/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell();
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
  });

  it('Leave from the suspended screen: confirm, leave, go to the company list', async () => {
    state.entitlement.mockRejectedValue(blocked());
    state.leave.mockResolvedValue({ left: true });
    renderShell('employee');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this company' }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave Acme Signs?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Leave company' }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(state.replace).toHaveBeenCalledWith('/companies/');
    });
  });
});

describe('the items entry (D-079)', () => {
  it.each(['/c/items/', '/c/items/item/', '/c/items/new/'])('is current on %s', async (path) => {
    state.pathname = path;
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Company' });
    expect(within(nav).getByRole('link', { name: 'Items' }).getAttribute('aria-current')).toBe(
      'page',
    );
    await screen.findByText('entitlement: ready');
  });
});
