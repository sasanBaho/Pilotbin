import type { BoardEntry, ThanksDoc } from '@pilotbin/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type { Board } from '../queries/leaderboard-queries';

const client = vi.hoisted(() => ({
  sendThanks: vi.fn<(...args: unknown[]) => Promise<{ sent: boolean }>>(),
  dismissThanks: vi.fn<(companyId: string) => Promise<{ changed: boolean }>>(),
}));
vi.mock('../api/leaderboard-client', () => client);

import { LEADERBOARD_MESSAGES as M } from '../leaderboard-messages';
import { LeaderThanksCard } from './leader-thanks-card';
import { LeaderboardCard } from './leaderboard-card';
import { ThanksReceivedCard } from './thanks-received-card';

/** The monthly leaderboard's cards (D-201). */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const entry = (uid: string, name: string, points: number): BoardEntry => ({
  uid,
  name,
  points,
  lastPointAtMs: 1,
});
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
const ready = (board: Board) => ({ status: 'ready' as const, value: board });

beforeEach(() => {
  client.sendThanks.mockReset();
  client.dismissThanks.mockReset();
  window.localStorage.clear();
});
afterEach(cleanup);

describe('the board', () => {
  const board: Board = {
    month: '2026-11',
    entries: [entry('sam', 'Sam Lee', 14), entry('bob', 'Bob Ray', 1)],
    lastLeader: entry('sam', 'Sam Lee', 142),
    mine: 1,
  };

  it("the top employees in order with their updates; last month's leader crowned", async () => {
    const { container } = render(
      <LeaderboardCard month="2026-11" state={ready(board)} onRetry={vi.fn()} myUid={null} />,
    );
    expect(screen.getByRole('heading', { name: 'Leaderboard · November' })).toBeTruthy();
    const rows = within(
      screen.getByRole('list', { name: 'Top employees this month' }),
    ).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      `1SLSam Lee${M.lastLeaderBadge}14 updates`,
      '2BRBob Ray1 update',
    ]);
    expect(screen.getByText("October's leader: Sam Lee · 142 updates")).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('an employee sees "You" on their row, or their points under the board', () => {
    render(<LeaderboardCard month="2026-11" state={ready(board)} onRetry={vi.fn()} myUid="bob" />);
    expect(screen.getByText('(You)')).toBeTruthy();
    expect(screen.queryByText(/^You: /)).toBeNull();
    cleanup();
    render(
      <LeaderboardCard
        month="2026-11"
        state={ready({ ...board, entries: [entry('sam', 'Sam Lee', 14)], mine: 3 })}
        onRetry={vi.fn()}
        myUid="bob"
      />,
    );
    expect(screen.getByText('You: 3 updates this month.')).toBeTruthy();
  });

  it('nobody yet: says how to score; a failure offers Try again', () => {
    render(
      <LeaderboardCard
        month="2026-11"
        state={ready({ month: '2026-11', entries: [], lastLeader: null, mine: null })}
        onRetry={vi.fn()}
        myUid={null}
      />,
    );
    expect(screen.getByText(M.empty)).toBeTruthy();
    cleanup();
    const onRetry = vi.fn();
    render(
      <LeaderboardCard
        month="2026-11"
        state={{ status: 'error' }}
        onRetry={onRetry}
        myUid={null}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again (Leaderboard)' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("the manager's card for last month's leader", () => {
  const leader = entry('sam', 'Sam Lee', 142);
  const renderCard = () =>
    render(<LeaderThanksCard companyId={C} month="2026-10" leader={leader} />);

  it('Send thanks: the message, a suggested reward, sent to the leader', async () => {
    client.sendThanks.mockResolvedValue({ sent: true });
    renderCard();
    expect(screen.getByRole('heading', { name: "October's leader" })).toBeTruthy();
    expect(screen.getByText('Sam Lee · 142 updates')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.sendThanks }));
    const dialog = within(screen.getByRole('dialog', { name: 'Thank Sam Lee' }));
    expect(dialog.getByLabelText<HTMLTextAreaElement>(M.messageLabel).value).toBe(
      M.defaultMessage('2026-10'),
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Lunch on us' }));
    expect(dialog.getByRole('button', { name: 'Lunch on us' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    fireEvent.click(dialog.getByRole('button', { name: M.send }));
    await settle();
    const [companyId, requestId, toUid, message, reward] = client.sendThanks.mock.calls[0] ?? [];
    expect([companyId, toUid, message, reward]).toEqual([
      C,
      'sam',
      M.defaultMessage('2026-10'),
      'Lunch on us',
    ]);
    expect(typeof requestId).toBe('string');
    expect(screen.getByRole('status').textContent).toBe('Thanks sent to Sam Lee.');
  });

  it('no reward: none is sent; an empty message is refused before sending', async () => {
    client.sendThanks.mockResolvedValue({ sent: true });
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: M.sendThanks }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(M.messageLabel), { target: { value: '  ' } });
    fireEvent.click(dialog.getByRole('button', { name: M.send }));
    await settle();
    expect(client.sendThanks).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText(M.messageLabel), { target: { value: 'Great work!' } });
    fireEvent.click(dialog.getByRole('button', { name: M.send }));
    await settle();
    expect(client.sendThanks.mock.calls[0]?.slice(3)).toEqual(['Great work!', null]);
  });

  it('the leader changed: says so in the dialog', async () => {
    client.sendThanks.mockRejectedValue(new Error('NOT_MONTHLY_LEADER [400]'));
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: M.sendThanks }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: M.send }));
    await settle();
    expect(screen.getByText(M.notLeader)).toBeTruthy();
  });

  it('Not now hides it on this device for that month only', () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: M.notNow }));
    expect(screen.queryByRole('heading', { name: "October's leader" })).toBeNull();
    cleanup();
    renderCard();
    expect(screen.queryByRole('heading', { name: "October's leader" })).toBeNull();
    cleanup();
    render(<LeaderThanksCard companyId={C} month="2026-11" leader={leader} />);
    expect(screen.getByRole('heading', { name: "November's leader" })).toBeTruthy();
  });
});

describe("the leader's thank-you", () => {
  const thanks = {
    toUid: 'sam',
    toName: 'Sam Lee',
    month: '2026-10',
    points: 142,
    fromUid: 'alex',
    fromName: 'Alex Kim',
    message: 'Thank you for keeping the shelves right!',
    reward: 'Lunch on us',
    sentAt: { toMillis: () => 1 },
    dismissedAt: null,
  } as unknown as ThanksDoc;

  it('who, why, the message as text and the reward; Close dismisses it', async () => {
    client.dismissThanks.mockResolvedValue({ changed: true });
    const { container } = render(<ThanksReceivedCard companyId={C} thanks={thanks} />);
    expect(screen.getByRole('heading', { name: 'Thank you from Alex Kim' })).toBeTruthy();
    expect(screen.getByText('You led October with 142 updates.')).toBeTruthy();
    expect(screen.getByText('Thank you for keeping the shelves right!')).toBeTruthy();
    expect(screen.getByText('Reward: Lunch on us')).toBeTruthy();
    await expectNoAxeViolations(container);
    fireEvent.click(screen.getByRole('button', { name: M.close }));
    await settle();
    expect(client.dismissThanks).toHaveBeenCalledWith(C);
    expect(screen.queryByRole('heading', { name: 'Thank you from Alex Kim' })).toBeNull();
  });

  it('a failed close keeps the card and says so', async () => {
    client.dismissThanks.mockRejectedValue(new Error('offline'));
    render(<ThanksReceivedCard companyId={C} thanks={{ ...thanks, reward: null }} />);
    expect(screen.queryByText(/^Reward:/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: M.close }));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(M.closeFailed);
  });
});
