import { z } from 'zod';

import { usageMonthKeySchema } from './analytics';
import { requestIdSchema, timestampSchema, uidSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { companyIdSchema } from './ids';

/**
 * The monthly leaderboard and the leader's thank-you (D-201). Server-written only; members read
 * the board, a thank-you is read by managers and the person it thanks (Security Rules).
 */

const points = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const nameSchema = z.string().max(80);

/**
 * `companies/{cid}/leaderboard/{uid}`: an employee's points this month (`month`) and, while it is
 * the month just before, last month's (`prev…`). Written whole by the stock transactions.
 */
export const leaderboardDocSchema = z.strictObject({
  uid: uidSchema,
  /** The member's name when they last scored (a snapshot, as on movements). */
  name: nameSchema,
  month: usageMonthKeySchema,
  points,
  lastPointAt: timestampSchema,
  /** Last month's figures; null when the person scored nothing then. */
  prevMonth: usageMonthKeySchema.nullable(),
  prevPoints: points,
  prevLastPointAt: timestampSchema.nullable(),
  updatedAt: timestampSchema,
});
export type LeaderboardDoc = z.infer<typeof leaderboardDocSchema>;

/** The manager's message: plain single-line text, 1–300 characters (the note's rules, D-086). */
export const THANKS_MESSAGE_MAX = 300;
export const thanksMessageSchema = boundedTextSchema(1, THANKS_MESSAGE_MAX);

/** The reward's name ("Gift card"): what it is, never an amount the app pays. */
export const THANKS_REWARD_MAX = 60;
export const thanksRewardSchema = boundedTextSchema(1, THANKS_REWARD_MAX);

/** Suggestions under the reward field; the manager may write anything else. */
export const THANKS_REWARD_SUGGESTIONS = ['Gift card', 'Lunch on us', 'Early finish'] as const;

/**
 * `companies/{cid}/thanks/{uid}`: the thank-you to a month's leader, at the leader's uid. One per
 * company and month; a later month's replaces the person's earlier one.
 */
export const thanksDocSchema = z.strictObject({
  toUid: uidSchema,
  toName: nameSchema,
  /** The month they led ("2026-10") and their points in it. */
  month: usageMonthKeySchema,
  points,
  fromUid: uidSchema,
  fromName: nameSchema,
  message: thanksMessageSchema,
  reward: thanksRewardSchema.nullable(),
  sentAt: timestampSchema,
  /** The person closed the card on their Home. */
  dismissedAt: timestampSchema.nullable(),
});
export type ThanksDoc = z.infer<typeof thanksDocSchema>;

/**
 * sendThanks (D-201): managers; thanks last month's leader. The server works out the leader
 * again: `toUid` must be them (NOT_MONTHLY_LEADER otherwise). Once per company and month: a
 * second one changes nothing (`sent: false`).
 */
export const sendThanksInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  toUid: uidSchema,
  message: thanksMessageSchema,
  reward: thanksRewardSchema.optional(),
});
export type SendThanksInput = z.input<typeof sendThanksInputSchema>;

export const sendThanksResultSchema = z.strictObject({ sent: z.boolean() });
export type SendThanksResult = z.infer<typeof sendThanksResultSchema>;

/** dismissThanks (D-201): the person thanked closes the card on their Home. */
export const dismissThanksInputSchema = z.strictObject({ companyId: companyIdSchema });
export type DismissThanksInput = z.input<typeof dismissThanksInputSchema>;

export const dismissThanksResultSchema = z.strictObject({ changed: z.boolean() });
export type DismissThanksResult = z.infer<typeof dismissThanksResultSchema>;
