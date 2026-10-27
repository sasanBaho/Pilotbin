import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const state = vi.hoisted(() => ({ search: new URLSearchParams() }));
const member = vi.hoisted(() => ({ openRequests: vi.fn() }));
const manager = vi.hoisted(() => ({ request: vi.fn(), items: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../api/member-requests', () => ({ memberRequestsApi: member }));
vi.mock('../api/requests-page', () => ({ requestsApi: manager, REQUESTS_PAGE_SIZE: 25 }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));
vi.mock('../../company/company-context', () => ({
  useActiveCompany: () => ({ companyId: C, role: 'employee' }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Harbour Signs', timeZone: 'America/Toronto' }),
}));

import { TO_CONFIRM_MESSAGES, ToConfirmView } from './to-confirm-view';

const NOW = Date.now();
const DAY = 86_400_000;
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const request = (fields: Record<string, unknown> = {}) => ({
  message: 'Please confirm quantity. Thanks!',
  scope: { kind: 'items' },
  itemCount: 3,
  remaining: 2,
  status: 'open',
  dueAt: ts(NOW + 2 * DAY),
  createdBy: 'alice',
  createdByName: 'Alice Manager',
  createdAt: ts(NOW - DAY),
  updatedAt: ts(NOW - DAY),
  ...fields,
});
const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  state.search = new URLSearchParams({ company: C });
  member.openRequests.mockReset();
  manager.request.mockReset();
  manager.items.mockReset();
});

describe('To confirm (D-093, D-111)', () => {
  it('each request: Overdue in words, its message, who asked, how many are left, and a link', async () => {
    member.openRequests.mockResolvedValue([
      { id: 'reqLate', request: request({ dueAt: ts(NOW - DAY), remaining: 1 }) },
      { id: 'reqSoon', request: request({ createdByName: 'Mo Manager' }) },
    ]);
    const { container } = render(<ToConfirmView />);
    await settle();
    const list = screen.getByRole('list', { name: 'Requests to confirm, soonest due first' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toMatch(/^Overdue · was due /);
    expect(rows[0]?.textContent).toContain('Please confirm quantity. Thanks!');
    expect(rows[0]?.textContent).toContain('From Alice Manager · 1 item to confirm');
    expect(rows[1]?.textContent).toMatch(/^Due /);
    expect(rows[1]?.textContent).toContain('From Mo Manager · 2 items to confirm');
    const link = within(rows[1] as HTMLElement).getByRole('link', { name: /See the 2 items/ });
    expect(link.getAttribute('href')).toMatch(/request=reqSoon/);
    await expectNoAxeViolations(container);
  });

  it('no message, none shown; nothing to confirm says so; failures say so', async () => {
    member.openRequests.mockResolvedValueOnce([{ id: 'r', request: request({ message: '  ' }) }]);
    const first = render(<ToConfirmView />);
    await settle();
    const card = screen.getByRole('listitem');
    expect(within(card).queryByText(/Please confirm/)).toBeNull();
    // No empty paragraph where the message would be: just the due line, who, and the link.
    expect([...card.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      expect.stringMatching(/^Due /),
      'From Alice Manager · 2 items to confirm',
    ]);
    first.unmount();
    member.openRequests.mockResolvedValueOnce([]);
    const second = render(<ToConfirmView />);
    await settle();
    expect(screen.getByText(TO_CONFIRM_MESSAGES.empty)).toBeTruthy();
    second.unmount();
    member.openRequests.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'permission-denied' }),
    );
    const third = render(<ToConfirmView />);
    await settle();
    expect(screen.getByText(TO_CONFIRM_MESSAGES.denied)).toBeTruthy();
    third.unmount();
    member.openRequests.mockRejectedValueOnce(new Error('offline'));
    render(<ToConfirmView />);
    await settle();
    expect(screen.getByText(TO_CONFIRM_MESSAGES.failed)).toBeTruthy();
  });

  it('one request: its items, each a link to the item', async () => {
    state.search = new URLSearchParams({ company: C, request: 'reqSoon' });
    manager.request.mockResolvedValue(request());
    manager.items.mockResolvedValue({
      entries: [
        {
          id: 'itemAAAAAAAAAAAAAAA1',
          item: { itemName: 'Black ink', unit: 'box', status: 'open' },
        },
      ],
      malformed: 0,
      cursor: null,
    });
    render(<ToConfirmView />);
    await settle();
    const items = screen.getByRole('list', { name: 'Items in this request' });
    const link = within(items).getByRole('link', { name: /Black ink/ });
    expect(link.textContent).toBe('Black inkWaiting');
    expect(link.getAttribute('href')).toMatch(/item=itemAAAAAAAAAAAAAAA1/);
  });

  it("a request they can't read, a closed one or a missing one shows nothing of it", async () => {
    state.search = new URLSearchParams({ company: C, request: 'reqX' });
    for (const outcome of [
      Promise.reject(Object.assign(new Error('x'), { code: 'permission-denied' })),
      Promise.resolve(request({ status: 'done', remaining: 0, doneAt: ts(NOW) })),
      Promise.resolve(null),
    ]) {
      outcome.catch(() => undefined);
      manager.request.mockReturnValueOnce(outcome);
      const view = render(<ToConfirmView />);
      await settle();
      expect(screen.getByText(TO_CONFIRM_MESSAGES.missing)).toBeTruthy();
      expect(screen.queryByText(/Please confirm/)).toBeNull();
      expect(manager.items).not.toHaveBeenCalled();
      view.unmount();
    }
  });
});
