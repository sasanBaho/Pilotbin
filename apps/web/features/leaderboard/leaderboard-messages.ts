import { callableErrorCode, rateLimitedMessage } from '../../lib/errors/callable-error';
import { READ_ONLY_REFUSAL } from '../company/read-only-text';
import { MEMBER_MESSAGES } from '../members/member-errors';

/** "2026-11" → "November" (the month's own name; no time zone involved). */
export function monthName(month: string): string {
  const [year, number] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-CA', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1, 1)),
  );
}

const updates = (n: number) => (n === 1 ? '1 update' : `${String(n)} updates`);

/** The monthly leaderboard (D-201). */
export const LEADERBOARD_MESSAGES = {
  title: (month: string) => `Leaderboard · ${monthName(month)}`,
  loading: 'Loading the leaderboard…',
  empty: 'No stock updates yet this month. Every stock change an employee saves is 1 point.',
  updates,
  lastLeader: (month: string, name: string, points: number) =>
    `${monthName(month)}'s leader: ${name} · ${updates(points)}`,
  lastLeaderBadge: "Last month's leader",
  you: 'You',
  yourPoints: (points: number | null) =>
    points === null ? 'You have no updates yet this month.' : `You: ${updates(points)} this month.`,
  // The manager's card on the 1st.
  leaderTitle: (month: string) => `${monthName(month)}'s leader`,
  leaderLine: (name: string, points: number) => `${name} · ${updates(points)}`,
  sendThanks: 'Send thanks',
  notNow: 'Not now',
  sent: (name: string) => `Thanks sent to ${name}.`,
  alreadySent: "Last month's leader has already been thanked.",
  dialogTitle: (name: string) => `Thank ${name}`,
  messageLabel: 'Message',
  defaultMessage: (month: string) =>
    `Thank you for keeping our stock up to date in ${monthName(month)}!`,
  rewardLabel: 'Reward (optional)',
  rewardHint: 'What it is, for example a gift card. Pilotbin only shows it.',
  send: 'Send',
  sending: 'Sending…',
  cancel: 'Cancel',
  // The employee's card.
  thanksTitle: (fromName: string) => `Thank you from ${fromName || 'your manager'}`,
  thanksLead: (month: string, points: number) =>
    `You led ${monthName(month)} with ${updates(points)}.`,
  reward: (reward: string) => `Reward: ${reward}`,
  close: 'Close',
  closeFailed: "Couldn't close it. Try again.",
  // Errors.
  notLeader: "The leaderboard changed. Reload the page to see last month's leader.",
  failed: "Couldn't send the thanks. Try again.",
} as const;

export function sendThanksErrorText(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'NOT_MONTHLY_LEADER':
      return LEADERBOARD_MESSAGES.notLeader;
    case 'ENTITLEMENT_READ_ONLY':
      return READ_ONLY_REFUSAL;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    default:
      return LEADERBOARD_MESSAGES.failed;
  }
}
