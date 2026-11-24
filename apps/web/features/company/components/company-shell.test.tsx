import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
// The navigation's Export (D-184): the file is made by the server and saved by the browser.
const exporting = vi.hoisted(() => ({ exportData: vi.fn() }));
vi.mock('../../exports/api/exports-client', () => ({ exportData: exporting.exportData }));
vi.mock('../../exports/save-export', () => ({ saveExport: vi.fn() }));
// The app is exported with trailingSlash (next.config.ts), where next/link keeps the slash: the
// navigation's links are checked as built (D-206: they are next/link links now).
vi.stubEnv('__NEXT_TRAILING_SLASH', 'true');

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
  ])('the list %s: the plain name, no switcher, and the usual account menu', (_, memberships) => {
    state.memberships = memberships;
    renderShell();
    expect(within(header()).getByLabelText('Company: Acme Signs')).toBeTruthy();
    expect(within(header()).queryByRole('link')).toBeNull();
    fireEvent.click(within(header()).getByRole('button', { name: 'Account: Alice Manager' }));
    expect(
      within(screen.getByRole('menu'))
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Settings', 'Members', 'Catalog', 'Sign out']);
  });

  it('the menu by keyboard: the company pages and Sign out (D-121, D-204)', () => {
    renderShell();
    const account = within(header()).getByRole('button', { name: 'Account: Alice Manager' });
    fireEvent.keyDown(account, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'Account: Alice Manager' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Settings',
      'Members',
      'Catalog',
      'Sign out',
    ]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(account);
  });
});

describe('company navigation (D-068 decision 11, D-117, D-204)', () => {
  const nav = () => screen.getByRole('navigation', { name: 'Company' });
  const linkTexts = () =>
    within(nav())
      .getAllByRole('link')
      .map((link) => link.textContent);
  /** Two "Tools": the sidebar's toggle (from 1024 px) and the phone bar's menu (D-204). */
  const toolsButton = (where: 'sidebar' | 'phone') => {
    const found = within(nav())
      .getAllByRole('button', { name: /^Tools/ })
      .find((button) =>
        (button.closest('li')?.className ?? '').includes(
          where === 'sidebar' ? 'hidden lg:block' : 'lg:hidden',
        ),
      );
    if (found === undefined) throw new Error(`no ${where} Tools`);
    return found;
  };
  const account = () =>
    within(screen.getByRole('banner')).getByRole('button', { name: 'Account: Alice Manager' });
  const accountItems = () => {
    fireEvent.click(account());
    return within(screen.getByRole('menu', { name: 'Account: Alice Manager' }))
      .getAllByRole('menuitem')
      .map((item) => [
        item.textContent,
        item.getAttribute('href'),
        item.getAttribute('aria-current'),
      ]);
  };

  it('Home first, the dashboard, current on it; Items next (D-117, superseding D-079)', async () => {
    const { container } = renderShell();
    const home = within(nav()).getByRole('link', { name: 'Home' });
    expect(home.getAttribute('href')).toBe(`/c/dashboard/?company=${C}`);
    expect(home.getAttribute('aria-current')).toBe('page');
    expect(within(nav()).getByRole('link', { name: 'Items' }).getAttribute('href')).toBe(
      `/c/items/?company=${C}`,
    );
    expect(linkTexts()[0]).toBe('Home');
    // No More any more (D-204): the phone bar ends with Tools.
    expect(within(nav()).queryByRole('button', { name: /^More/ })).toBeNull();
    expect(toolsButton('phone').getAttribute('aria-label')).toBe('Tools');
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it('managers: Home, Items, Scan, Catalog (sidebar only) and Activity; no Members or Settings (D-204)', async () => {
    renderShell('manager');
    expect(linkTexts()).toEqual(['Home', 'Items', 'Scan', 'Catalog', 'Activity']);
    const entries = [...(nav().querySelector('ul')?.children ?? [])].map(
      (li) => li.querySelector('a, button')?.textContent,
    );
    // Tools twice: the sidebar's toggle, then the phone bar's menu.
    expect(entries).toEqual(['Home', 'Items', 'Scan', 'Catalog', 'Activity', 'Tools', 'Tools']);
    expect(within(nav()).getByRole('link', { name: 'Catalog' }).closest('li')?.className).toBe(
      'hidden lg:block',
    );
    for (const name of ['Home', 'Items', 'Scan', 'Activity']) {
      expect(within(nav()).getByRole('link', { name }).closest('li')?.className).not.toMatch(
        /hidden/,
      );
    }
    await screen.findByText('entitlement: ready');
  });

  it('phones: Tools opens the four tools; Export opens its dialog (D-204)', async () => {
    const { container } = renderShell('manager');
    const tools = toolsButton('phone');
    expect(tools.className).toMatch(/min-h-14/);
    expect(tools.textContent).toBe('Tools');
    fireEvent.click(tools);
    const menu = screen.getByRole('menu', { name: 'Tools' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        // Plain links that load the page, like the inline entries (Next's Link would drop the slash).
        .map((item) => [item.textContent, item.getAttribute('href')]),
    ).toEqual([
      ['Restock', `/c/items/restock/?company=${C}`],
      ['Import', `/c/items/import/?company=${C}`],
      ['Export', null],
      ['Print labels', `/c/items/labels/?company=${C}`],
    ]);
    await expectNoAxeViolations(container);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Export' }));
    expect(screen.getByRole('dialog', { name: 'Export to Excel' })).toBeTruthy();
    await screen.findByText('entitlement: ready');
  });

  it('phones: Tools by keyboard, as the menu button (arrows, Escape back to it)', async () => {
    renderShell('manager');
    const tools = toolsButton('phone');
    fireEvent.keyDown(tools, { key: 'ArrowDown' });
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(tools);
    await screen.findByText('entitlement: ready');
  });

  it('the account menu: name and email, then Settings, Members and (phones) Catalog, then Sign out (D-204)', async () => {
    const { container } = renderShell('manager');
    expect(accountItems()).toEqual([
      ['Settings', `/c/settings/?company=${C}`, null],
      ['Members', `/c/members/?company=${C}`, null],
      // No matchMedia here: a phone, so Catalog is in the menu.
      ['Catalog', `/c/catalog/?company=${C}`, null],
      ['Sign out', null, null],
    ]);
    const menu = screen.getByRole('menu', { name: 'Account: Alice Manager' });
    expect(within(menu).getByText('Alice Manager')).toBeTruthy();
    expect(within(menu).getByText('alice@example.com')).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' }).className).toContain(
      'border-t',
    );
    await screen.findByText('entitlement: ready');
    await expectNoAxeViolations(container);
  });

  it('from 1024 px the account menu leaves Catalog to the sidebar', async () => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query === '(min-width: 1024px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    try {
      renderShell('manager');
      expect(accountItems().map(([label]) => label)).toEqual(['Settings', 'Members', 'Sign out']);
      await screen.findByText('entitlement: ready');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['/c/catalog/', 'Catalog'],
    ['/c/members/', 'Members'],
    ['/c/settings/', 'Settings'],
  ])('on %s, the account menu marks the page', async (path, label) => {
    state.pathname = path;
    renderShell('manager');
    expect(
      accountItems()
        .filter(([, , current]) => current === 'page')
        .map(([text]) => text),
    ).toEqual([label]);
    await screen.findByText('entitlement: ready');
  });

  it('employees: no company pages in the account menu, only Sign out', async () => {
    state.memberships = { state: 'ready', companies: [{ ...ACME, role: 'employee' }] };
    renderShell('employee');
    expect(accountItems().map(([label]) => label)).toEqual(['Sign out']);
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
    const toggle = toolsButton('sidebar');
    // A native button: Enter and Space toggle it; it says whether it's open and what it opens.
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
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

  it("Export's saved note shows on its page only, and is gone for good once another page shows (D-206)", async () => {
    exporting.exportData.mockResolvedValue({ fileName: 'acme-signs.xlsx', contentBase64: '' });
    const shell = () => (
      <CompanyContext value={{ companyId: C, role: 'manager' }}>
        <CompanyShell>
          <Page />
        </CompanyShell>
      </CompanyContext>
    );
    const view = render(shell());
    const toggle = toolsButton('sidebar');
    fireEvent.click(toggle);
    const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    fireEvent.click(within(list as HTMLElement).getByRole('button', { name: 'Export' }));
    const dialog = screen.getByRole('dialog', { name: 'Export to Excel' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Export' }));
    await screen.findByText('Saved acme-signs.xlsx.');

    // The frame stays while pages change under it (D-206): the note goes with its page…
    state.pathname = '/c/items/';
    view.rerender(shell());
    expect(screen.queryByText('Saved acme-signs.xlsx.')).toBeNull();
    // …and coming back doesn't bring it back.
    state.pathname = '/c/dashboard/';
    view.rerender(shell());
    expect(screen.queryByText('Saved acme-signs.xlsx.')).toBeNull();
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
    const toggle = toolsButton('sidebar');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.className).toMatch(/\bfont-extrabold\b/);
    expect(toggle.querySelector('span')?.className).toContain('bg-tile-strong');
    const current = within(nav())
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page')
      .map((link) => link.textContent);
    expect(current).toEqual([label]);
    // The phone bar's Tools says which tool is open, and is marked like a current entry.
    const phone = toolsButton('phone');
    expect(phone.getAttribute('aria-label')).toBe(`Tools, ${label} open`);
    expect(phone.className).toMatch(/font-extrabold/);
    expect(phone.querySelector('[data-edge-bar]')?.className).toContain('bg-tile-strong');
    await screen.findByText('entitlement: ready');
  });

  it('employees: Home, Items and Scan (every member scans, D-179 §9); Tools has only Restock', async () => {
    renderShell('employee');
    expect(linkTexts()).toEqual(['Home', 'Items', 'Scan']);
    expect(within(nav()).getByRole('link', { name: 'Scan' }).getAttribute('href')).toBe(
      `/c/scan/?company=${C}`,
    );
    const toggle = toolsButton('sidebar');
    fireEvent.click(toggle);
    expect(linkTexts()).toEqual(['Home', 'Items', 'Scan', 'Restock']);
    fireEvent.click(toolsButton('phone'));
    expect(
      within(screen.getByRole('menu', { name: 'Tools' }))
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock']);
    await screen.findByText('entitlement: ready');
  });
});

describe('entitlement (when the company opens, and again for each page, D-206)', () => {
  /** The shell as the /c layout keeps it: the same frame, a new page under it. */
  const shell = () => (
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <CompanyShell>
        <Page />
      </CompanyShell>
    </CompanyContext>
  );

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

  /** Opens a page from the frame (D-206): a click on the navigation's link, as a person would. */
  const openFromFrame = (label: string, init: MouseEventInit = {}) => {
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Company' })).getByRole('link', {
        name: label,
      }),
      init,
    );
  };

  it('a page opened from the frame reads it again, keeping what is on show until the answer; a link inside a page reads nothing', async () => {
    state.entitlement.mockResolvedValue(
      result({ showTrialBanner: true, trialEndsAt: Date.now() + 3 * DAY }),
    );
    const view = render(shell());
    expect((await findTrial()).textContent).toMatch(/^Free trial · /);
    // Another page by a link inside a page (an item from the list): never a page load, no read.
    state.pathname = '/c/items/item/';
    view.rerender(shell());
    expect(state.entitlement).toHaveBeenCalledTimes(1);

    let answer: (value: GetEntitlementResult) => void = () => undefined;
    state.entitlement.mockImplementationOnce(
      () =>
        new Promise<GetEntitlementResult>((resolve) => {
          answer = resolve;
        }),
    );
    openFromFrame('Activity');
    await waitFor(() => {
      expect(state.entitlement).toHaveBeenCalledTimes(2);
    });
    // On its way: the page keeps the trial as it was, with no loading state in between.
    expect(screen.getByText('entitlement: ready')).toBeTruthy();
    expect((await findTrial()).textContent).toMatch(/^Free trial · /);

    answer(
      result({
        accessMode: 'read_only',
        subscriptionStatus: 'trial_expired',
        showTrialBanner: true,
      }),
    );
    await waitFor(async () => {
      expect((await findTrial()).textContent).toMatch(/^Your trial has ended\./);
    });
  });

  it('a page opened from the header counts too: Settings from the account menu (D-204)', async () => {
    render(shell());
    await screen.findByText('entitlement: ready');
    fireEvent.click(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Account: Alice Manager' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
    await waitFor(() => {
      expect(state.entitlement).toHaveBeenCalledTimes(2);
    });
    // Opening the menu itself (a button, not a page) read nothing.
    fireEvent.click(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Account: Alice Manager' }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.entitlement).toHaveBeenCalledTimes(2);
  });

  it('a failed re-read keeps the last answer; blocked replaces it; a new tab (a modifier key) reads nothing', async () => {
    render(shell());
    await screen.findByText('entitlement: ready');

    state.entitlement.mockRejectedValueOnce(new Error('network'));
    openFromFrame('Items');
    await waitFor(() => {
      expect(state.entitlement).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('entitlement: ready')).toBeTruthy();

    openFromFrame('Activity', { metaKey: true });
    openFromFrame('Activity', { ctrlKey: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.entitlement).toHaveBeenCalledTimes(2);

    state.entitlement.mockRejectedValueOnce(blocked());
    openFromFrame('Activity');
    expect(
      await screen.findByRole('heading', { name: 'Access to Acme Signs is suspended' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Page body' })).toBeNull();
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
