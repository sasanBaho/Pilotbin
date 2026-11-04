import type { AuditEntryDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import type { ActivityEntry, ActivityPage } from '../api/audit-page';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const api = vi.hoisted(() => ({
  loadActivityPage: vi.fn(),
  loadInviteEmails: vi.fn(),
}));
vi.mock('../api/activity-client', () => api);
const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => nav.params }));
const requests = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock('../../confirm/components/requests-view', () => ({
  RequestsView: (props: unknown) => {
    requests.props.push(props);
    return <p>The requests view</p>;
  },
}));
vi.mock('../../confirm/components/confirm-banner', () => ({
  ConfirmBanner: () => <p data-testid="confirm-banner">The banner</p>,
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme Signs', timeZone: 'America/Toronto' }),
}));

import { ActivityView } from './activity-view';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const BASE = Date.UTC(2026, 9, 21, 18, 0);

/** Entry n: "Bob left the company" style rows, newest first by n descending. */
function item(n: number, action = 'member.left', metadata: object = {}): ActivityEntry {
  return {
    id: `entry${String(n).padStart(3, '0')}`,
    entry: {
      action,
      actorType: 'user',
      actorUid: 'uid0000000000000000001',
      actorName: `Person ${String(n)}`,
      targetType: 'member',
      targetId: 'uid0000000000000000001',
      summary: 'Left the company',
      metadata,
      requestId: '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
      createdAt: ts(BASE - n * 60_000),
    } as unknown as AuditEntryDoc,
  };
}
const CURSOR = { id: 'cursor' } as unknown as ActivityPage['cursor'];
const page = (entries: ActivityEntry[], more = false, malformed = 0): ActivityPage => ({
  entries,
  malformed,
  cursor: more ? CURSOR : null,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => item(from + i));

function renderView(role: 'manager' | 'employee' = 'manager') {
  return render(
    <CompanyContext value={{ companyId: C, role }}>
      <ActivityView />
    </CompanyContext>,
  );
}
const rows = () =>
  within(screen.getByRole('region', { name: 'Activity, newest first' }))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('p')?.textContent ?? '');

beforeEach(() => {
  nav.params = new URLSearchParams();
  api.loadActivityPage.mockReset();
  api.loadInviteEmails.mockReset();
  api.loadInviteEmails.mockResolvedValue(new Map());
});

describe('the "items to confirm" banner (D-111)', () => {
  it('managers see it on Activity, in both views; employees get none of Activity', () => {
    api.loadActivityPage.mockResolvedValue(page([]));
    const log = renderView();
    expect(screen.getByTestId('confirm-banner')).toBeTruthy();
    log.unmount();
    nav.params = new URLSearchParams({ view: 'requests' });
    const requestsView = renderView();
    expect(screen.getByTestId('confirm-banner')).toBeTruthy();
    requestsView.unmount();
    renderView('employee');
    expect(screen.queryByTestId('confirm-banner')).toBeNull();
  });
});

describe('the two views (D-109)', () => {
  const views = () => screen.getByRole('navigation', { name: 'Activity views' });

  it('Log is current by default; both are links with their own address', async () => {
    api.loadActivityPage.mockResolvedValue(page([]));
    renderView();
    await screen.findAllByText('No activity yet.');
    const log = within(views()).getByRole('link', { name: 'Log' });
    const req = within(views()).getByRole('link', { name: 'Requests' });
    expect(log.getAttribute('aria-current')).toBe('page');
    expect(req.getAttribute('aria-current')).toBeNull();
    expect(req.getAttribute('href')).toMatch(/view=requests/);
    expect(log.getAttribute('href')).not.toMatch(/view=/);
    expect(screen.queryByText('The requests view')).toBeNull();
  });

  it('?view=requests: Requests is current and shows, with the request from the address; the log is not read', () => {
    nav.params = new URLSearchParams({ view: 'requests', request: 'reqAAAAAAAAAAAAAAAA1' });
    requests.props = [];
    renderView();
    expect(
      within(views()).getByRole('link', { name: 'Requests' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByText('The requests view')).toBeTruthy();
    expect(requests.props.at(-1)).toMatchObject({ requestId: 'reqAAAAAAAAAAAAAAAA1' });
    expect(api.loadActivityPage).not.toHaveBeenCalled();
  });

  it('employees get neither view', () => {
    nav.params = new URLSearchParams({ view: 'requests' });
    renderView('employee');
    expect(screen.queryByRole('navigation', { name: 'Activity views' })).toBeNull();
    expect(screen.queryByText('The requests view')).toBeNull();
  });
});

describe('who sees it', () => {
  it('an employee gets the notice and nothing is read', async () => {
    const { container } = renderView('employee');
    expect(screen.getByRole('status').textContent).toBe('Only managers can see the activity log.');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.loadActivityPage).not.toHaveBeenCalled();
    expect(api.loadInviteEmails).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});

describe('the first page', () => {
  it('shows the sentences newest first, with the time in the company time zone', async () => {
    api.loadActivityPage.mockResolvedValue(page(range(1, 3)));
    const { container } = renderView();
    await screen.findByRole('region', { name: 'Activity, newest first' });
    expect(api.loadActivityPage).toHaveBeenCalledExactlyOnceWith(C, null);
    expect(rows()).toEqual([
      'Person 1 left the company',
      'Person 2 left the company',
      'Person 3 left the company',
    ]);
    const time = container.querySelector('time');
    expect(time?.textContent).toBe('13:59');
    expect(time?.getAttribute('dateTime')).toBe(new Date(BASE - 60_000).toISOString());
    expect(screen.getByText("That's everything.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load older entries' })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('looks up invitee emails, and falls back when an invite is gone', async () => {
    api.loadActivityPage.mockResolvedValue(
      page([
        item(1, 'invite.created', { inviteId: 'inviteA', role: 'employee' }),
        item(2, 'invite.revoked', { inviteId: 'inviteB', role: 'employee' }),
        item(3, 'invite.accepted', { inviteId: 'inviteC', role: 'employee' }),
      ]),
    );
    api.loadInviteEmails.mockResolvedValue(new Map([['inviteA', 'pat@example.com']]));
    renderView();
    await screen.findByRole('region', { name: 'Activity, newest first' });
    expect(api.loadInviteEmails).toHaveBeenCalledExactlyOnceWith(C, ['inviteA', 'inviteB']);
    expect(rows()).toEqual([
      'Person 1 invited pat@example.com as an employee',
      'Person 2 revoked an invite',
      'Person 3 joined as an employee',
    ]);
  });

  it('an import’s entries say so, with the Import tag and a link to the import (D-159)', async () => {
    const JOB = 'jobAAAAAAAAAAAAAAAA1';
    api.loadActivityPage.mockResolvedValue(
      page([
        item(1, 'import.completed', { jobId: JOB, created: 2, updated: 1 }),
        item(2, 'item.imported', { jobId: JOB, name: 'Primer', created: true }),
      ]),
    );
    const { container } = renderView();
    await screen.findByRole('region', { name: 'Activity, newest first' });
    expect(rows()).toEqual([
      'Person 1 finished an import: 2 new items and 1 updated View import',
      'Person 2 added the item “Primer” by import',
    ]);
    expect(screen.getByRole('link', { name: 'View import' }).getAttribute('href')).toContain(
      `job=${JOB}`,
    );
    const tags = [...container.querySelectorAll('li > span[aria-hidden="true"]')].map(
      (s) => s.textContent,
    );
    expect(tags).toContain('Import');
    expect(tags).toContain('Item');
    await expectNoAxeViolations(container);
  });

  it('empty: says so, shows no list', async () => {
    api.loadActivityPage.mockResolvedValue(page([]));
    renderView();
    // Shown, and announced through the status line.
    expect(await screen.findAllByText('No activity yet.')).toHaveLength(2);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it.each([
    [{ code: 'permission-denied' }, 'You no longer have permission to see this.'],
    [new Error('offline'), "We couldn't load the activity. Check your connection and try again."],
  ])('a failed read: %o', async (error, message) => {
    api.loadActivityPage.mockRejectedValue(error);
    renderView();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });
});

describe('Load older entries', () => {
  it('appends the next page after the cursor, focuses its first entry, and ends', async () => {
    api.loadActivityPage
      .mockResolvedValueOnce(page(range(1, 25), true))
      .mockResolvedValueOnce(page(range(26, 30)));
    renderView();
    const more = await screen.findByRole('button', { name: 'Load older entries' });
    expect(rows()).toHaveLength(25);
    fireEvent.click(more);
    await waitFor(() => {
      expect(rows()).toHaveLength(30);
    });
    expect(api.loadActivityPage.mock.calls).toEqual([
      [C, null],
      [C, CURSOR],
    ]);
    expect(rows().slice(24, 26)).toEqual([
      'Person 25 left the company',
      'Person 26 left the company',
    ]);
    // Focus moves in an effect after the render that made it appear.
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-entry-id')).toBe('entry026');
    });
    expect(screen.queryByRole('button', { name: 'Load older entries' })).toBeNull();
    expect(screen.getByText("That's everything.")).toBeTruthy();
  });

  it('counts malformed entries across pages without showing them', async () => {
    api.loadActivityPage
      .mockResolvedValueOnce(page(range(1, 24), true, 1))
      .mockResolvedValueOnce(page(range(25, 26), false, 2));
    renderView();
    expect(await screen.findByText("1 entry couldn't be shown.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load older entries' }));
    expect(await screen.findByText("3 entries couldn't be shown.")).toBeTruthy();
  });

  it('a failed older page keeps what is shown and says so', async () => {
    api.loadActivityPage
      .mockResolvedValueOnce(page(range(1, 25), true))
      .mockRejectedValueOnce(new Error('offline'));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Load older entries' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't load the activity/);
    expect(rows()).toHaveLength(25);
    expect(screen.getByRole('button', { name: 'Load older entries' })).toBeTruthy();
  });
});

describe('Refresh', () => {
  it('reads the first page again and replaces the list', async () => {
    api.loadActivityPage
      .mockResolvedValueOnce(page(range(1, 25), true))
      .mockResolvedValueOnce(page(range(26, 27)))
      .mockResolvedValueOnce(page([item(0), ...range(1, 2)]));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Load older entries' }));
    await waitFor(() => {
      expect(rows()).toHaveLength(27);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(rows()).toEqual([
        'Person 0 left the company',
        'Person 1 left the company',
        'Person 2 left the company',
      ]);
    });
    expect(api.loadActivityPage).toHaveBeenLastCalledWith(C, null);
  });

  it('an older page answering after a Refresh is ignored', async () => {
    let finishOlder: (value: ActivityPage) => void = () => undefined;
    api.loadActivityPage
      .mockResolvedValueOnce(page(range(1, 25), true))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOlder = resolve;
        }),
      )
      .mockResolvedValueOnce(page(range(1, 2)));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Load older entries' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });
    await act(async () => {
      finishOlder(page(range(26, 30)));
      await Promise.resolve();
    });
    expect(rows()).toHaveLength(2);
  });
});
