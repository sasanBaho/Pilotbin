'use client';

import { previousMonth } from '@pilotbin/shared';
import { Crown } from 'lucide-react';

import { Icon } from '../../../components/ui/icons';
import {
  CARD_MESSAGES,
  RetryButton,
  SectionTitle,
} from '../../dashboard/components/dashboard-card';
import { initials } from '../../dashboard/components/recent-activity';
import type { CardState } from '../../dashboard/queries/use-card-value';
import { LEADERBOARD_MESSAGES as M } from '../leaderboard-messages';
import type { Board } from '../queries/leaderboard-queries';

/**
 * The monthly leaderboard (D-201), on every member's Home: the top 10 employees this month by
 * stock updates, last month's leader with a crown all month, and an employee's own points when
 * they aren't on the board. Names are the ones the board stores, never the member list.
 */
export function LeaderboardCard({
  month,
  state,
  onRetry,
  myUid,
}: {
  month: string;
  state: CardState<Board>;
  onRetry: () => void;
  /** The signed-in employee (their row says "You"); null for a manager. */
  myUid: string | null;
}) {
  return (
    <section aria-labelledby="dashboard-leaderboard" className="flex min-w-0 flex-col gap-3">
      <SectionTitle id="dashboard-leaderboard">{M.title(month)}</SectionTitle>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">{M.loading}</p>
      ) : state.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
          <RetryButton label="Leaderboard" onRetry={onRetry} />
        </div>
      ) : (
        <BoardBody board={state.value} myUid={myUid} />
      )}
    </section>
  );
}

function BoardBody({ board, myUid }: { board: Board; myUid: string | null }) {
  const { entries, lastLeader } = board;
  const onBoard = myUid !== null && entries.some((e) => e.uid === myUid);
  return (
    <div className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3 shadow-sm">
      {lastLeader === null ? null : (
        <p className="flex items-center gap-2 px-1 text-sm text-fg-muted">
          <Icon icon={Crown} className="size-4 flex-none text-attention-tint-fg" />
          <span>
            {M.lastLeader(previousMonth(board.month), lastLeader.name, lastLeader.points)}
          </span>
        </p>
      )}
      {entries.length === 0 ? (
        <p className="px-1 py-2 text-fg">{M.empty}</p>
      ) : (
        <ol aria-label="Top employees this month" className="flex flex-col divide-y divide-border">
          {entries.map((entry, index) => {
            const isMe = entry.uid === myUid;
            const crowned = lastLeader?.uid === entry.uid;
            return (
              <li
                key={entry.uid}
                className={`flex min-h-11 items-center gap-3 px-1 py-2 ${isMe ? 'font-bold' : ''}`}
              >
                <span className="w-6 flex-none text-right text-sm font-extrabold text-fg-muted tabular-nums">
                  {index + 1}
                </span>
                <span
                  aria-hidden="true"
                  className="flex size-8 flex-none items-center justify-center rounded-full bg-tint text-xs font-bold text-tint-fg"
                >
                  {initials(entry.name)}
                </span>
                {/* The badge under the name: in the narrow column beside it, the name would
                    be squeezed to nothing (E2E, 1280 px). */}
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className="max-w-full truncate text-fg">
                    {entry.name}
                    {isMe ? <span className="text-fg-muted"> ({M.you})</span> : null}
                  </span>
                  {crowned ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-attention-tint px-2 py-0.5 text-xs font-bold text-attention-tint-fg">
                      <Icon icon={Crown} className="size-3.5" />
                      {M.lastLeaderBadge}
                    </span>
                  ) : null}
                </span>
                <span className="flex-none text-sm text-fg tabular-nums">
                  {M.updates(entry.points)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {myUid !== null && !onBoard ? (
        <p className="px-1 text-sm text-fg-muted">{M.yourPoints(board.mine)}</p>
      ) : null}
    </div>
  );
}
