import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({
  requestsApi: { page: vi.fn(), request: vi.fn(), items: vi.fn(), answers: vi.fn() },
  REQUESTS_PAGE_SIZE: 25,
}));
vi.mock('../api/requests-page', () => api);
// The shell's notifications (D-121): opening Requests marks the answers seen on this device.
const seen = vi.hoisted(() => vi.fn());
vi.mock('../../notifications/notifications-context', () => ({
  useNotifications: () => ({ markRequestsSeen: seen }),
}));
const client = vi.hoisted(() => ({ cancelConfirmRequest: vi.fn() }));
vi.mock('../api/confirm-client', () => client);
const roster = vi.hoisted(() => ({
  members: {
    state: 'ready',
    active: [
      { uid: 'bob', displayName: 'Bob Employee' },
      { uid: 'erin', displayName: 'Erin Lee' },
    ],
    removed: [{ uid: 'gina', displayName: 'Gina Removed' }],
  },
}));
vi.mock('../../members/queries/use-members', () => ({ useMembers: () => roster.members }));

import { RequestsView } from './requests-view';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof RequestsView>[0]['companyId'];
const RID = 'reqAAAAAAAAAAAAAAAA1';
const DAY = 86_400_000;
const NOW = Date.now();
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const request = (fields: Record<string, unknown> = {}) => ({
  message: 'Please confirm quantity. Thanks!',
  scope: { kind: 'category', id: 'catAAAAAAAAAAAAAAAA1' },
  itemCount: 3,
  remaining: 2,
  status: 'open',
  dueAt: ts(NOW + 7 * DAY),
  createdBy: 'alice',
  createdByName: 'Alice Manager',
  createdAt: ts(NOW - DAY),
  updatedAt: ts(NOW - DAY),
  ...fields,
});
const page = <T,>(entries: T[], more = false, malformed = 0) => ({
  entries,
  malformed,
  cursor: more ? { id: 'cursor' } : null,
});
const ITEMS = [
  {
    id: 'itemAAAAAAAAAAAAAAA1',
    item: {
      itemName: 'Black ink',
      unit: 'box',
      status: 'answered',
      movementId: 'mv_x',
      answeredBy: 'bob',
      answeredByName: 'Bob Employee',
      answeredAt: ts(NOW - 3_600_000),
      answeredQuantity: 14,
    },
  },
  { id: 'itemAAAAAAAAAAAAAAA2', item: { itemName: 'Cyan ink', unit: 'box', status: 'open' } },
  { id: 'itemAAAAAAAAAAAAAAA3', item: { itemName: 'Old ink', unit: 'box', status: 'archived' } },
];

function renderView(requestId: string | null = null, canWrite = true) {
  const onEntitlementChange = vi.fn();
  const view = render(
    <RequestsView
      companyId={C}
      requestId={requestId}
      timeZone="America/Toronto"
      canWrite={canWrite}
      onEntitlementChange={onEntitlementChange}
    />,
  );
  return { ...view, onEntitlementChange };
}

beforeEach(() => {
  api.requestsApi.page.mockReset();
  api.requestsApi.request.mockReset();
  api.requestsApi.items.mockReset();
  api.requestsApi.answers.mockReset();
  api.requestsApi.answers.mockResolvedValue(new Map());
  client.cancelConfirmRequest.mockReset();
});

describe('the list (D-109)', () => {
  it('each request: its state, due line, message, progress and sender, and a link to its items', async () => {
    api.requestsApi.page.mockResolvedValue(
      page([
        { id: RID, request: request() },
        { id: 'reqAAAAAAAAAAAAAAAA2', request: request({ dueAt: ts(NOW - DAY) }) },
        {
          id: 'reqAAAAAAAAAAAAAAAA3',
          request: request({ status: 'done', remaining: 0, doneAt: ts(NOW) }),
        },
        {
          id: 'reqAAAAAAAAAAAAAAAA4',
          request: request({
            status: 'cancelled',
            cancelledBy: 'alice',
            cancelledByName: 'Alice Manager',
            cancelledAt: ts(NOW),
          }),
        },
      ]),
    );
    const { container } = renderView();
    const list = await screen.findByRole('list', { name: 'Requests, newest first' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('span')?.textContent)).toEqual([
      'Open',
      'Overdue',
      'Done',
      'Cancelled',
    ]);
    expect(rows[0]?.textContent).toContain('Please confirm quantity. Thanks!');
    expect(rows[0]?.textContent).toContain('1 answered · 2 remaining');
    expect(rows[0]?.textContent).toContain('Sent by Alice Manager');
    expect(rows[1]?.textContent).toMatch(/Was due/);
    expect(rows[3]?.textContent).toContain('1 answered · 2 not answered');
    const link = within(rows[0] as HTMLElement).getByRole('link', { name: /View 3 items/ });
    expect(link.getAttribute('href')).toMatch(/view=requests/);
    expect(link.getAttribute('href')).toMatch(new RegExp(`request=${RID}`));
    await expectNoAxeViolations(container);
  });

  it('empty, failed and denied each say so', async () => {
    api.requestsApi.page.mockResolvedValueOnce(page([]));
    const first = renderView();
    // It names the button that sends one (D-150).
    expect(
      await screen.findByText(
        'No requests yet. Send a stock count request from a category, a location or an item.',
      ),
    ).toBeTruthy();
    first.unmount();
    api.requestsApi.page.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'permission-denied' }),
    );
    const second = renderView();
    expect(await screen.findByText('You no longer have permission to see this.')).toBeTruthy();
    second.unmount();
    api.requestsApi.page.mockRejectedValueOnce(new Error('offline'));
    renderView();
    expect(await screen.findByText(/couldn't load the requests/)).toBeTruthy();
  });

  it('loads older requests after the cursor and focuses the first that arrived', async () => {
    api.requestsApi.page
      .mockResolvedValueOnce(page([{ id: RID, request: request() }], true))
      .mockResolvedValueOnce(page([{ id: 'reqAAAAAAAAAAAAAAAA2', request: request() }]));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Load older requests' }));
    await waitFor(() => {
      expect(screen.getAllByRole('listitem')).toHaveLength(2);
    });
    expect(api.requestsApi.page.mock.calls[1]?.[1]).toEqual({ id: 'cursor' });
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-entry-id')).toBe('reqAAAAAAAAAAAAAAAA2');
    });
    expect(screen.getByText("That's every request.")).toBeTruthy();
  });
});

describe('one request (D-109)', () => {
  it('its items, each with its answer, Waiting or Archived; Cancel asks first and leaves answers', async () => {
    api.requestsApi.request.mockResolvedValueOnce(request()).mockResolvedValueOnce(
      request({
        status: 'cancelled',
        cancelledBy: 'alice',
        cancelledByName: 'Alice Manager',
        cancelledAt: ts(NOW),
      }),
    );
    api.requestsApi.items.mockResolvedValue(page(ITEMS));
    client.cancelConfirmRequest.mockResolvedValue({ changed: true });
    const { container } = renderView(RID);
    const list = await screen.findByRole('list', { name: 'Items in this request' });
    const lines = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(lines[0]).toMatch(/^Black ink14 box · Bob Employee, /);
    expect(lines[1]).toBe('Cyan inkWaiting');
    expect(lines[2]).toBe('Old inkArchived');
    await expectNoAxeViolations(container);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
    const dialog = screen.getByRole('dialog', { name: 'Cancel this request?' });
    expect(dialog.textContent).toContain(
      'The 2 items not answered yet stop waiting. Answers already given stay.',
    );
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
      await Promise.resolve();
    });
    expect(client.cancelConfirmRequest).toHaveBeenCalledWith(C, expect.any(String), RID);
    expect(
      await screen.findByText('Request cancelled. Items not answered yet are no longer waiting.'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText('Cancelled').length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull();
  });

  it('read-only: Cancel is shown off, with why', async () => {
    api.requestsApi.request.mockResolvedValue(request());
    api.requestsApi.items.mockResolvedValue(page(ITEMS));
    renderView(RID, false);
    const button = await screen.findByRole('button', { name: 'Cancel request' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const why = button.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(why)?.textContent).toBe(
      'Your trial has ended, so requests are turned off.',
    );
  });

  it('a done or cancelled request has no Cancel; a cancel that fails says so', async () => {
    api.requestsApi.request.mockResolvedValueOnce(
      request({ status: 'done', remaining: 0, doneAt: ts(NOW) }),
    );
    api.requestsApi.items.mockResolvedValue(page(ITEMS));
    const done = renderView(RID);
    await screen.findByRole('list', { name: 'Items in this request' });
    expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull();
    done.unmount();

    api.requestsApi.request.mockResolvedValue(request());
    client.cancelConfirmRequest.mockRejectedValue(
      Object.assign(new Error('ENTITLEMENT_READ_ONLY [400]'), { code: 'functions/x' }),
    );
    const { onEntitlementChange } = renderView(RID);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel request' }),
      );
      await Promise.resolve();
    });
    // A refusal names no cause (D-120): the banner does.
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Changes are turned off for this company right now.',
    );
    expect(onEntitlementChange).toHaveBeenCalled();
  });

  it('a request that no longer exists says so, with the way back', async () => {
    api.requestsApi.request.mockResolvedValue(null);
    api.requestsApi.items.mockResolvedValue(page([]));
    renderView(RID);
    expect(await screen.findByText('This request no longer exists.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All requests' }).getAttribute('href')).toMatch(
      /view=requests/,
    );
  });

  it('items load 25 at a time', async () => {
    api.requestsApi.request.mockResolvedValue(request());
    api.requestsApi.items
      .mockResolvedValueOnce(page(ITEMS.slice(0, 1), true))
      .mockResolvedValueOnce(page(ITEMS.slice(1)));
    renderView(RID);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more items' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Items in this request' })).getAllByRole(
          'listitem',
        ),
      ).toHaveLength(3);
    });
    expect(api.requestsApi.items.mock.calls[1]).toEqual([C, RID, { id: 'cursor' }]);
  });
});

describe('who it was sent to (D-111)', () => {
  it('each request says "To:": names from the member list, removed ones too; old ones Everyone', async () => {
    api.requestsApi.page.mockResolvedValue(
      page([
        {
          id: RID,
          request: request({
            audience: { kind: 'people', uids: ['bob', 'erin', 'gina', 'x', 'y'] },
          }),
        },
        { id: 'reqAAAAAAAAAAAAAAAA2', request: request({ audience: { kind: 'everyone' } }) },
        { id: 'reqAAAAAAAAAAAAAAAA3', request: request() },
      ]),
    );
    const { container } = renderView();
    const list = await screen.findByRole('list', { name: 'Requests, newest first' });
    const lines = within(list)
      .getAllByRole('listitem')
      .map((row) => within(row).getByText(/^To: /).textContent);
    expect(lines).toEqual(['To: Bob Employee, Erin Lee +3', 'To: Everyone', 'To: Everyone']);
    await expectNoAxeViolations(container);
  });

  it('one request says it too', async () => {
    api.requestsApi.request.mockResolvedValue(
      request({ audience: { kind: 'people', uids: ['gina'] } }),
    );
    api.requestsApi.items.mockResolvedValue(page(ITEMS));
    renderView(RID);
    expect(await screen.findByText('To: Gina Removed')).toBeTruthy();
  });
});

describe('what each answer did (D-121)', () => {
  const answered = (id: string, name: string, movementId: string, quantity: number) => ({
    id,
    item: {
      itemName: name,
      unit: 'box',
      status: 'answered',
      movementId,
      answeredBy: 'bob',
      answeredByName: 'Bob Employee',
      answeredAt: ts(NOW - 3_600_000),
      answeredQuantity: quantity,
    },
  });

  it('"Confirmed" or "Updated from → to", who and when, and the note as plain text', async () => {
    api.requestsApi.request.mockResolvedValue(request());
    api.requestsApi.items.mockResolvedValue(
      page([
        answered('itemAAAAAAAAAAAAAAA1', 'Black ink', 'mv_same', 14),
        answered('itemAAAAAAAAAAAAAAA2', 'Cyan ink', 'mv_changed', 12),
        { id: 'itemAAAAAAAAAAAAAAA3', item: { itemName: 'Old ink', unit: 'box', status: 'open' } },
      ]),
    );
    // Answered a little later than the items arrive, as over the network.
    api.requestsApi.answers.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(movements);
          }, 20);
        }),
    );
    const movements = new Map([
      ['mv_same', { previousQuantity: 14, newQuantity: 14, delta: 0, unit: 'box' }],
      [
        'mv_changed',
        {
          previousQuantity: 10,
          newQuantity: 12,
          delta: 2,
          unit: 'box',
          note: '<b>two</b> more found behind the shelf',
        },
      ],
    ]);
    const { container } = renderView(RID);
    const list = await screen.findByRole('list', { name: 'Items in this request' });
    await screen.findByText(/^Updated 10 → 12 box/);
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toMatch(/^Black inkConfirmed 14 box · Bob Employee, /);
    expect(rows[1]?.textContent).toMatch(
      /^Cyan inkUpdated 10 → 12 box · Bob Employee, .*Note: <b>two<\/b> more found behind the shelf$/,
    );
    // Shown as written, never as markup.
    expect(rows[1]?.querySelector('b')).toBeNull();
    expect(rows[2]?.textContent).toBe('Old inkWaiting');
    // One read for the page's answered items, by their movement IDs only.
    expect(api.requestsApi.answers).toHaveBeenCalledTimes(1);
    expect(api.requestsApi.answers).toHaveBeenCalledWith(C, ['mv_same', 'mv_changed']);
    await expectNoAxeViolations(container);
  });

  it("the movements can't be read: the answer in its plain words", async () => {
    api.requestsApi.request.mockResolvedValue(request());
    api.requestsApi.items.mockResolvedValue(
      page([answered('itemAAAAAAAAAAAAAAA1', 'Black ink', 'mv_x', 14)]),
    );
    api.requestsApi.answers.mockRejectedValue(new Error('offline'));
    renderView(RID);
    const list = await screen.findByRole('list', { name: 'Items in this request' });
    expect(within(list).getByRole('listitem').textContent).toMatch(
      /^Black ink14 box · Bob Employee, /,
    );
    expect(screen.queryByText(/^Note:/)).toBeNull();
  });
});

describe('the bell (D-121)', () => {
  it('opening Requests marks the answers so far seen, once', async () => {
    seen.mockReset();
    api.requestsApi.page.mockResolvedValue(page([]));
    renderView();
    await screen.findByText(/^No requests yet/);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
