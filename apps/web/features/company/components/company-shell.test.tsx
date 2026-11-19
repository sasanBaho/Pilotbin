import type { GetEntitlementResult } from '@pilotbin/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../company-context';
import type { CompanyChoice, Memberships } from '../queries/use-memberships';

const DAY = 86_400_000;
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  pathname: '/c/dashboard/',
  entitlement: vi.fn(),
  leave: vi.fn(),
  replace: vi.fn(),
  supportEmail: undefined as string | undefined,
  memberships: ((): Memberships => ({ state: 'ready', companies: [] }))(),
  /** The subscription document the past-due banner reads (D-178 slice 6). */
  sub: ((): unknown => ({ state: 'loading' }))(),
  subReads: [] as boolean[],
}));
vi.mock('../../billing/queries/use-subscription', () => ({
  useSubscription: (_cid: string, enabled: boolean) => {
    state.subReads.push(enabled);
    return state.sub;
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    emailVerified: true,
    user: { uid: 'alice', email: 'alice@example.com', displayName: 'Alice Manager' },
  }),
}));
vi.mock('../queries/use-memberships', () => ({ useMemberships: () => state.memberships }));
vi.mock('../queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme Signs', timeZone: 'America/Toronto' }),
}));
vi.mock('../../members/api/members-client', () => ({
  getEntitlement: state.entitlement,
  leaveCompany: state.leave,
}));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: vi.fn() }));
const lifecycle = vi.hoisted(() => ({ reactivate: vi.fn() }));
vi.mock('../api/lifecycle-client', () => ({
  reactivateCompany: lifecycle.reactivate,
  deactivateCompany: vi.fn(),
}));
// The bell's counts (D-118): nothing to act on here; notification-bell.test.tsx covers the bell.
vi.mock('../../notifications/queries/notification-queries', () => ({
  notificationsApi: {
    itemsToConfirm: () => Promise.resolve(0),
    openRequestCount: () => Promise.resolve(0),
    requestAnswersCount: () => Promise.resolve(0),
    restockCount: () => Promise.resolve(0),
  },
}));
vi.mock('../../../lib/env', () => ({
  readPublicEnv: () => ({ supportEmail: state.supportEmail }),
}));

import { useCompanyEntitlement } from '../entitlement-context';
import { CompanyShell } from './company-shell';

const result = (fields: Partial<GetEntitlementResult>): GetEntitlementResult => ({
  accessMode: 'full',
  readOnlyReason: fields.accessMode === 'read_only' ? 'trial' : null,
  subscriptionStatus: 'trialing',
  trialEndsAt: Date.now() + 20 * DAY,
  showTrialBanner: false,
  ...fields,
});
const blocked = () => Object.assign(new Error('ENTITLEMENT_BLOCKED'), {});

/** The trial banner's status region: not the bell's, which lives in the header (D-118). */
const trialStatuses = (root: HTMLElement = document.body) =>
  within(root)
    .queryAllByRole('status')
    .filter((s) => s.closest('header') === null);
const findTrial = (root?: HTMLElement) =>
  waitFor(() => {
    const [found] = trialStatuses(root);
    if (found === undefined) throw new Error('no trial banner yet');
    return found;
  });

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
  state.sub = { state: 'loading' };
  state.subReads = [];
  state.entitlement.mockReset();
  state.entitlement.mockResolvedValue(result({}));
  state.leave.mockReset();
  state.replace.mockReset();
  state.supportEmail = undefined;
  state.memberships = { state: 'ready', companies: [ACME] };
});

const ACME = { companyId: C, companyName: 'Acme Signs', role: 'manager' } as CompanyChoice;
const OTHER = {
  companyId: 'b'.repeat(32),
  companyName: 'Harbour Signs',
  role: 'employee',
} as CompanyChoice;

describe('the header (D-105)', () => {
  const header = () => screen.getByRole('banner');

  it('one company: its name as plain text, no switcher; the account menu holds the rest', async () => {
    const { container } = renderShell();
    expect(within(header()).getByLabelText('Company: Acme Signs').tagName).toBe('SPAN');
    expect(within(header()).queryByRole('link')).toBeNull();
    expect(within(header()).queryByText('Switch company')).toBeNull();
    expect(within(header()).queryByRole('button', { name: 'Sign out' })).toBeNull();
    const account = within(header()).getByRole('button', { name: 'Account: Alice Manager' });
    expect(account.getAttribute('aria-haspopup')).toBe('menu');
    expect(account.textContent).toContain('AM');
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it('two or more companies: the name is the link to the company list', async () => {
    state.memberships = { state: 'ready', companies: [ACME, OTHER] };
    const { container } = renderShell();
    const link = within(header()).getByRole('link', { name: 'Acme Signs, switch company' });
    expect(link.getAttribute('href')).toBe('/companies/');
    expect(link.textContent).toBe('Acme Signs');
    expect(within(header()).queryByLabelText('Company: Acme Signs')).toBeNull();
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it.each([
    ['loading', { state: 'loading' as const }],
    ['unreadable', { state: 'error' as const }],
    ['empty (a removed membership still loading out)', { state: 'ready' as const, companies: [] }],
  ])(
    'the list %s: the plain name, no switcher, and only Sign out in the menu',
    (_, memberships) => {
      state.memberships = memberships;
      renderShell();
      expect(within(header()).getByLabelText('Company: Acme Signs')).toBeTruthy();
      expect(within(header()).queryByRole('link')).toBeNull();
      fireEvent.click(within(header()).getByRole('button', { name: 'Account: Alice Manager' }));
      expect(
        within(screen.getByRole('menu'))
          .getAllByRole('menuitem')
          .map((item) => item.textContent),
      ).toEqual(['Sign out']);
    },
  );

  it('the menu: Sign out only (D-121), by keyboard', () => {
    renderShell();
    const account = within(header()).getByRole('button', { name: 'Account: Alice Manager' });
    fireEvent.keyDown(account, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'Account: Alice Manager' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Sign out']);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(account);
  });
});

describe('company navigation (D-068 decision 11, D-117)', () => {
  const nav = () => screen.getByRole('navigation', { name: 'Company' });
  const linkTexts = () =>
    within(nav())
      .getAllByRole('link')
      .map((link) => link.textContent);

  it('Home first, the dashboard, current on it; Items next (D-117, superseding D-079)', async () => {
    const { container } = renderShell();
    const home = within(nav()).getByRole('link', { name: 'Home' });
    expect(home.getAttribute('href')).toBe(`/c/dashboard/?company=${C}`);
    expect(home.getAttribute('aria-current')).toBe('page');
    expect(within(nav()).getByRole('link', { name: 'Items' }).getAttribute('href')).toBe(
      `/c/items/?company=${C}`,
    );
    expect(linkTexts()[0]).toBe('Home');
    // Nothing in More is open: it says just "More".
    expect(within(nav()).getByRole('button', { name: 'More' })).toBeTruthy();
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it('managers: everything inline from 1024 px, Tools last (D-191); on phones Catalog, Members, Settings and Tools are in More', async () => {
    renderShell('manager');
    // Tools is closed: its links aren't shown until it opens.
    expect(linkTexts()).toEqual([
      'Home',
      'Items',
      'Scan',
      'Catalog',
      'Activity',
      'Members',
      'Settings',
    ]);
    // The sidebar's own entries in order: Tools last (More is the phones' last).
    const entries = [...(nav().querySelector('ul')?.children ?? [])].map(
      (li) => li.querySelector('a, button')?.textContent,
    );
    expect(entries).toEqual([
      'Home',
      'Items',
      'Scan',
      'Catalog',
      'Activity',
      'Members',
      'Settings',
      'Tools',
      'More',
    ]);
    // No section heading any more (D-184's "TOOLS" label): Tools is an entry.
    expect(within(nav()).queryByText('Tools', { selector: 'span' })).toBeNull();
    for (const name of ['Catalog', 'Members', 'Settings']) {
      expect(within(nav()).getByRole('link', { name }).closest('li')?.className).toBe(
        'hidden lg:block',
      );
    }
    for (const name of ['Home', 'Items', 'Scan', 'Activity']) {
      expect(within(nav()).getByRole('link', { name }).closest('li')?.className).not.toMatch(
        /hidden/,
      );
    }
    const more = within(nav()).getByRole('button', { name: 'More' });
    expect(more.closest('li')?.className).toMatch(/lg:hidden/);
    expect(more.className).toMatch(/min-h-14/);
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        // Plain links that load the page, like the inline entries (Next's Link would drop the slash).
        .map((item) => [item.textContent, item.getAttribute('href')]),
    ).toEqual([
      ['Catalog', `/c/catalog/?company=${C}`],
      ['Members', `/c/members/?company=${C}`],
      ['Settings', `/c/settings/?company=${C}`],
      ['Restock', `/c/items/restock/?company=${C}`],
      ['Import', `/c/items/import/?company=${C}`],
      // Export opens its dialog: a button, no address.
      ['Export', null],
      ['Print labels', `/c/items/labels/?company=${C}`],
    ]);
    // The tools sit under their own heading (D-184).
    expect(
      within(within(menu).getByRole('group', { name: 'Tools' }))
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock', 'Import', 'Export', 'Print labels']);
    await screen.findByText('entitlement: ready');
  });

  it.each([
    ['/c/catalog/', 'Catalog'],
    ['/c/members/', 'Members'],
    ['/c/settings/', 'Settings'],
  ])('on %s, More shows it is open, and the menu marks the page', async (path, label) => {
    state.pathname = path;
    const { container } = renderShell('manager');
    const more = within(nav()).getByRole('button', { name: `More, ${label} open` });
    // Not by colour alone (D-127): bold, an edge bar, and its pill filled in tangerine.
    expect(more.className).toMatch(/font-extrabold/);
    expect(more.querySelector('[data-edge-bar]')?.className).toContain('bg-tile-strong');
    expect(more.querySelector('span:not([data-edge-bar])')?.className).toContain(
      'bg-tile-strong text-on-tile-strong',
    );
    expect(within(nav()).getByRole('link', { name: label }).getAttribute('aria-current')).toBe(
      'page',
    );
    fireEvent.click(more);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual(
      ['Catalog', 'Members', 'Settings', 'Restock', 'Import', 'Export', 'Print labels'].map(
        (entry) => (entry === label ? 'page' : null),
      ),
    );
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it('More by keyboard: as the menu button (arrows, Escape back to it)', async () => {
    renderShell('manager');
    const more = within(nav()).getByRole('button', { name: 'More' });
    fireEvent.keyDown(more, { key: 'ArrowDown' });
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
    await screen.findByText('entitlement: ready');
  });

  it('only the current entry has a filled tangerine tile; the others are quiet grey (D-127)', async () => {
    state.pathname = '/c/catalog/';
    renderShell('manager');
    const tiles = within(nav())
      .getAllByRole('link')
      .map((link) => [
        link.textContent,
        link.querySelector('[aria-hidden="true"]:not([data-edge-bar])')?.className ?? '',
      ]);
    for (const [label, className] of tiles) {
      expect(className, label ?? '').toContain(
        label === 'Catalog' ? 'bg-tile-strong text-on-tile-strong' : 'text-on-chrome-muted',
      );
    }
    await screen.findByText('entitlement: ready');
  });

  it.each([
    ['/c/dashboard/', 'Home'],
    ['/c/items/item/', 'Items'],
    ['/c/scan/', 'Scan'],
    ['/c/activity/', 'Activity'],
  ])(
    'on %s the current page shows without colour: bold, an edge bar, aria-current (D-127)',
    async (path, label) => {
      state.pathname = path;
      renderShell('manager');
      for (const link of within(nav()).getAllByRole('link')) {
        const current = link.textContent === label;
        expect(link.getAttribute('aria-current'), link.textContent).toBe(current ? 'page' : null);
        expect(link.className).toMatch(current ? /\bfont-extrabold\b/ : /\bfont-semibold\b/);
        const bar = link.querySelector('[data-edge-bar]');
        if (current) {
          expect(bar?.getAttribute('aria-hidden')).toBe('true');
          expect(bar?.className).toContain('bg-tile-strong');
        } else {
          expect(bar).toBeNull();
        }
      }
      await screen.findByText('entitlement: ready');
    },
  );

  it('Tools from 1024 px (D-191): a button, closed by default, that opens the four tools; Export opens its dialog', async () => {
    const { container } = renderShell('manager');
    const toggle = within(nav()).getByRole('button', { name: 'Tools' });
    // A native button: Enter and Space toggle it; it says whether it's open and what it opens.
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
    expect(toggle.closest('li')?.className).toContain('hidden lg:block');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(list?.hidden).toBe(true);
    // Styled as an entry, not a heading; not marked current away from the tools.
    expect(toggle.className).toMatch(/\bfont-semibold\b/);
    await expectNoAxeViolations(container);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(list?.hidden).toBe(false);
    expect(
      within(list as HTMLElement)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock', 'Import', 'Export', 'Print labels']);
    expect(
      within(list as HTMLElement)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Restock', `/c/items/restock/?company=${C}`],
      ['Import', `/c/items/import/?company=${C}`],
      ['Print labels', `/c/items/labels/?company=${C}`],
    ]);
    await expectNoAxeViolations(container);

    fireEvent.click(within(list as HTMLElement).getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('dialog', { name: 'Export to Excel' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(list?.hidden).toBe(true);
    await screen.findByText('entitlement: ready');
  });

  it.each([
    ['/c/items/restock/', 'Restock'],
    ['/c/items/import/', 'Import'],
    ['/c/items/import/job/', 'Import'],
    ['/c/items/labels/', 'Print labels'],
  ])('on %s its tool is the current entry, not Items', async (path, label) => {
    state.pathname = path;
    renderShell('manager');
    // Open on a tool's page, and marked like a current entry (D-191).
    const toggle = within(nav()).getByRole('button', { name: 'Tools' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.className).toMatch(/\bfont-extrabold\b/);
    expect(toggle.querySelector('span')?.className).toContain('bg-tile-strong');
    const current = within(nav())
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page')
      .map((link) => link.textContent);
    expect(current).toEqual([label]);
    expect(within(nav()).getByRole('button', { name: `More, ${label} open` })).toBeTruthy();
    await screen.findByText('entitlement: ready');
  });

  it('employees: Home, Items and Scan (every member scans, D-179 §9); Tools has only Restock, in More on phones', async () => {
    renderShell('employee');
    expect(linkTexts()).toEqual(['Home', 'Items', 'Scan']);
    expect(within(nav()).getByRole('link', { name: 'Scan' }).getAttribute('href')).toBe(
      `/c/scan/?company=${C}`,
    );
    const toggle = within(nav()).getByRole('button', { name: 'Tools' });
    fireEvent.click(toggle);
    expect(linkTexts()).toEqual(['Home', 'Items', 'Scan', 'Restock']);
    expect(
      within(document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock']);
    fireEvent.click(within(nav()).getByRole('button', { name: 'More' }));
    expect(
      within(screen.getByRole('menu', { name: 'More' }))
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock']);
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
    expect(trialStatuses()).toEqual([]);
    expect(screen.getByRole('heading', { name: 'Page body' })).toBeTruthy();
  });
});

describe('trial banner (D-065, D-068 §6, decision 4)', () => {
  it('trial ending: the date in the company time zone and the days left', async () => {
    const end = Date.UTC(2030, 9, 29, 12);
    state.entitlement.mockResolvedValue(result({ showTrialBanner: true, trialEndsAt: end }));
    const { container } = renderShell();
    const banner = await findTrial();
    // Managers also get the billing page's link (D-178).
    expect(banner.textContent).toMatch(
      /^Free trial · Your trial ends Tuesday 29 Oct · \d+ days left\. Choose a plan$/,
    );
    await expectNoAxeViolations(container);
  });

  it('no banner while the trial has a while to go', async () => {
    renderShell();
    await screen.findByText('entitlement: ready');
    expect(trialStatuses()).toEqual([]);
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
    expect((await findTrial()).textContent).toBe(
      'Your trial has ended. You can still view your data, but changes are turned off. Choose a plan',
    );
  });

  it('no "Contact us to extend" while the trial runs, even for a manager (owner, 2026-11-18)', async () => {
    state.supportEmail = 'help@pilotbin.example';
    state.entitlement.mockResolvedValue(
      result({ showTrialBanner: true, trialEndsAt: Date.now() + 2 * DAY }),
    );
    const manager = renderShell();
    expect((await findTrial(manager.container)).textContent).not.toMatch(/Contact us/);
    expect(
      within(manager.container).queryByRole('link', { name: 'help@pilotbin.example' }),
    ).toBeNull();
  });

  it('after the trial, "Contact us to extend" only for managers, and only when the support address is set', async () => {
    state.entitlement.mockResolvedValue(
      result({
        accessMode: 'read_only',
        subscriptionStatus: 'trial_expired',
        showTrialBanner: true,
      }),
    );
    renderShell();
    expect((await findTrial()).textContent).not.toMatch(/Contact us/);

    state.supportEmail = 'help@pilotbin.example';
    const manager = renderShell();
    const link = await within(manager.container).findByRole('link', {
      name: 'help@pilotbin.example',
    });
    expect(link.getAttribute('href')).toBe('mailto:help@pilotbin.example');
    expect((await findTrial(manager.container)).textContent).toMatch(/Contact us to extend/);

    const employee = renderShell('employee');
    expect((await findTrial(employee.container)).textContent).not.toMatch(/Contact us/);
  });
});

describe('blocked company (D-068 §6, decision 5)', () => {
  it('replaces the page with the suspended screen: Manage members for managers; no Leave (D-102)', async () => {
    state.entitlement.mockRejectedValue(blocked());
    const { container } = renderShell('manager');
    expect(
      await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Manage members' }).getAttribute('href')).toBe(
      `/c/members/?company=${C}`,
    );
    // D-173, U-006: managers can still take their data out.
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Leave/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('employees get neither Manage members nor Leave (D-102)', async () => {
    state.entitlement.mockRejectedValue(blocked());
    renderShell('employee');
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('link', { name: 'Manage members' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export to Excel' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Leave/ })).toBeNull();
    expect(state.leave).not.toHaveBeenCalled();
  });

  it('the members page still renders, so managers can remove and revoke', async () => {
    state.pathname = '/c/members/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell();
    expect(await screen.findByText('entitlement: blocked')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Page body' })).toBeTruthy();
  });

  it('an employee on the members address gets the suspended screen (D-096), with no Leave (D-102)', async () => {
    state.pathname = '/c/members/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell('employee');
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Leave/ })).toBeNull();
  });

  it('the settings page is replaced by the suspended screen', async () => {
    state.pathname = '/c/settings/';
    state.entitlement.mockRejectedValue(blocked());
    renderShell();
    await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' });
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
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

describe('a deactivated company (D-120)', () => {
  const deactivated = () =>
    result({ accessMode: 'read_only', readOnlyReason: 'deactivated', showTrialBanner: false });

  it('a manager: the banner says so, with Reactivate; no trial wording', async () => {
    state.entitlement.mockResolvedValue(deactivated());
    const { container } = renderShell('manager');
    const banner = await screen.findByText(/is deactivated/);
    expect(banner.textContent).toBe(
      'Acme Signs is deactivated. Changes are turned off for everyone.',
    );
    expect(screen.queryByText(/trial/i)).toBeNull();
    lifecycle.reactivate.mockResolvedValueOnce({ status: 'active', changed: true });
    state.entitlement.mockResolvedValue(result({}));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => {
      expect(screen.queryByText(/is deactivated/)).toBeNull();
    });
    expect(lifecycle.reactivate).toHaveBeenCalledWith(C);
    await expectNoAxeViolations(container);
  });

  it('suspended by Pilotbin: Reactivate is refused in words', async () => {
    state.entitlement.mockResolvedValue(deactivated());
    renderShell('manager');
    await screen.findByText(/is deactivated/);
    lifecycle.reactivate.mockRejectedValueOnce(new Error('ENTITLEMENT_BLOCKED [400]'));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
    await screen.findByText(/Pilotbin has suspended this company/);
  });

  it('an employee: the notice, and no Reactivate', async () => {
    state.entitlement.mockResolvedValue(deactivated());
    renderShell('employee');
    const banner = await screen.findByText(/You can view it; changes are turned off/);
    expect(banner.closest('[role="status"]')?.textContent).toContain('Acme Signs is deactivated.');
    expect(screen.queryByRole('button', { name: 'Reactivate' })).toBeNull();
  });

  it('the trial banner says "subscription" when billing is why (D-120)', async () => {
    state.entitlement.mockResolvedValue(
      result({ accessMode: 'read_only', readOnlyReason: 'billing', showTrialBanner: true }),
    );
    renderShell();
    expect((await findTrial()).textContent).toMatch(/^Your subscription has ended\./);
  });
});

describe('past-due banner (D-178 slice 6)', () => {
  const graceEnd = Date.UTC(2030, 9, 29, 12);
  const pastDue = () => {
    state.sub = {
      state: 'ready',
      subscription: { status: 'past_due', graceEndsAt: { toMillis: () => graceEnd } },
    };
    state.entitlement.mockResolvedValue(result({ subscriptionStatus: 'past_due' }));
  };

  it('managers: a payment failed, the date to update the card by, and Manage billing', async () => {
    pastDue();
    const { container } = renderShell();
    const banner = await findTrial();
    expect(banner.textContent).toBe(
      'A payment failed. Update your card by Tue 29 Oct to keep making changes. Manage billing',
    );
    expect(
      within(banner).getByRole('link', { name: 'Manage billing' }).getAttribute('href'),
    ).toMatch(/billing/);
    await expectNoAxeViolations(container);
  });

  it('before the date has loaded: no banner yet, so its words never change under the reader', async () => {
    pastDue();
    state.sub = { state: 'loading' };
    renderShell();
    await screen.findByText('entitlement: ready');
    expect(trialStatuses()).toEqual([]);
  });

  it('the subscription could not be read: the same words without the date', async () => {
    pastDue();
    state.sub = { state: 'error' };
    renderShell();
    expect((await findTrial()).textContent).toBe(
      'A payment failed. Update your card to keep making changes. Manage billing',
    );
  });

  it('employees see nothing, and the subscription is not read for them or when paid up', async () => {
    pastDue();
    renderShell('employee');
    await screen.findByText('entitlement: ready');
    expect(trialStatuses()).toEqual([]);
    expect(state.subReads.every((enabled) => !enabled)).toBe(true);
    state.entitlement.mockResolvedValue(result({ subscriptionStatus: 'active' }));
    state.subReads = [];
    renderShell();
    await screen.findAllByText('entitlement: ready');
    expect(state.subReads.every((enabled) => !enabled)).toBe(true);
  });

  it('after the grace period (read-only): the trial banner says so and links to the card', async () => {
    state.entitlement.mockResolvedValue(
      result({
        accessMode: 'read_only',
        readOnlyReason: 'billing',
        subscriptionStatus: 'past_due',
        showTrialBanner: true,
      }),
    );
    renderShell();
    const banner = await findTrial();
    expect(banner.textContent).toBe(
      'A payment failed and the grace period is over. You can still view your data, but changes are turned off. Update your card',
    );
    expect(trialStatuses()).toHaveLength(1);
  });
});

describe('a Premium company’s menu under its name (owner, 2026-11-16)', () => {
  const header = () => screen.getByRole('banner');
  const premium = () =>
    state.entitlement.mockResolvedValue(
      result({
        subscriptionStatus: 'active',
        plan: {
          planId: 'premium',
          limits: {
            maxItems: 2000,
            maxMembers: 15,
            maxImportRows: 1,
            maxImportFileMb: 1,
            maxStorageMb: 1,
            maxCustomFields: 1,
          },
          usage: { activeMembers: 1, pendingInvites: 0 },
        },
      }),
    );
  const THIRD = { ...OTHER, companyId: 'c'.repeat(32), companyName: 'Lake Signs' };
  const openMenu = async () => {
    const button = await within(header()).findByRole('button', {
      name: 'Acme Signs, companies',
    });
    fireEvent.click(button);
    return within(screen.getByRole('menu', { name: 'Acme Signs, companies' }))
      .getAllByRole('menuitem')
      .map((item) => [
        item.textContent,
        item.getAttribute('href'),
        item.getAttribute('aria-current'),
      ]);
  };

  it('one company: the arrow opens Create a company', async () => {
    premium();
    const { container } = renderShell();
    expect(await openMenu()).toEqual([['Create a company', '/companies/?create=1', null]]);
    await expectNoAxeViolations(container);
  });

  it('two: both companies (the open one marked), then Create a company', async () => {
    premium();
    state.memberships = { state: 'ready', companies: [ACME, OTHER] };
    renderShell();
    expect(await openMenu()).toEqual([
      ['Acme Signs', `/c/dashboard/?company=${C}`, 'page'],
      ['Harbour Signs', `/c/dashboard/?company=${'b'.repeat(32)}`, null],
      ['Create a company', '/companies/?create=1', null],
    ]);
  });

  it('three: the companies only', async () => {
    premium();
    state.memberships = { state: 'ready', companies: [ACME, OTHER, THIRD] };
    renderShell();
    expect((await openMenu()).map(([label]) => label)).toEqual([
      'Acme Signs',
      'Harbour Signs',
      'Lake Signs',
    ]);
  });

  it('not Premium, or an employee: as before (plain name, or the link to the list)', async () => {
    renderShell();
    await screen.findByText('entitlement: ready');
    expect(within(header()).getByLabelText('Company: Acme Signs')).toBeTruthy();
    expect(within(header()).queryByRole('button', { name: 'Acme Signs, companies' })).toBeNull();
    cleanup();
    premium();
    renderShell('employee');
    await screen.findByText('entitlement: ready');
    expect(within(header()).queryByRole('button', { name: 'Acme Signs, companies' })).toBeNull();
  });
});
