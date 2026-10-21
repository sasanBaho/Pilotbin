import { z } from 'zod';

import { boundedMetadataSchema, requestIdSchema, timestampSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { SUBSCRIPTION_STATUSES } from './documents';
import { companyIdSchema } from './ids';

/**
 * Documents written only by the scheduled jobs and the operator scripts (D-069): domain events
 * and the operator audit log. No client ever reads or writes them.
 */

// Events ---------------------------------------------------------------------------------------

export const EVENT_TYPES = ['trial.expired'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * The future notification dispatcher (Phase 12) must skip events older than this, so a backlog
 * written before it existed never sends stale messages (D-069 decision 1).
 */
export const EVENT_MAX_AGE_HOURS = 24;

/** companies/{cid}/events/{eventId} — DATABASE_SCHEMA §3.19. Deterministic IDs. */
export const eventDocSchema = z.strictObject({
  type: z.enum(EVENT_TYPES),
  dedupeKey: z.string().regex(/^[a-z0-9_]{1,120}$/),
  payload: boundedMetadataSchema,
  createdAt: timestampSchema,
  processing: z.enum(['pending', 'done', 'failed']),
  processedAt: timestampSchema.optional(),
});
export type EventDoc = z.infer<typeof eventDocSchema>;

/** One event per trial end: a second sweep of the same expiry finds it and writes nothing. */
export function trialExpiredEventId(trialEndsAtMs: number): string {
  return `trial_expired_${String(trialEndsAtMs)}`;
}

// Operator audit log ---------------------------------------------------------------------------

export const OPERATOR_ACTIONS = [
  'operator.trial_extended',
  'operator.suspended',
  'operator.unsuspended',
] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];

/** Why the operator acted; kept only in operatorAuditLog, never shown to customers (D-069). */
export const operatorReasonSchema = boundedTextSchema(1, 300);

const subscriptionStateSchema = z.strictObject({
  status: z.enum(SUBSCRIPTION_STATUSES),
  trialEndsAt: timestampSchema,
});

/** operatorAuditLog/{auditId} — DATABASE_SCHEMA §3.26. Server-only, immutable. */
export const operatorAuditEntryDocSchema = z.strictObject({
  action: z.enum(OPERATOR_ACTIONS),
  companyId: companyIdSchema,
  /** The verified IAM principal that ran the script. */
  operatorEmail: z.email().max(254),
  reason: operatorReasonSchema,
  before: subscriptionStateSchema,
  after: subscriptionStateSchema,
  /** Shared with the company audit entry this mirrors. */
  requestId: requestIdSchema,
  companyAuditId: z.string().regex(/^[A-Za-z0-9]{1,128}$/),
  createdAt: timestampSchema,
});
export type OperatorAuditEntryDoc = z.infer<typeof operatorAuditEntryDocSchema>;
