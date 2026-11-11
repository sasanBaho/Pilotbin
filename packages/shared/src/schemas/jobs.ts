import { z } from 'zod';

import { boundedMetadataSchema, requestIdSchema, timestampSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { confirmAudienceSchema } from './confirm-requests';
import { companyPurgeCountsSchema, deletionReasonCodeSchema } from './deletion';
import { SUBSCRIPTION_STATUSES } from './documents';
import { companyIdSchema } from './ids';

/**
 * Documents written only by the scheduled jobs and the operator scripts (D-069): domain events
 * and the operator audit log. No client ever reads or writes them.
 */

// Events ---------------------------------------------------------------------------------------

/** `item.low_stock` is the only stock event: it carries the quantity, so "out of stock" is a
 * dispatcher wording, not a second event (D-083). */
export const EVENT_TYPES = [
  'trial.expired',
  'item.low_stock',
  'stock.confirm_requested',
  /** A manager deactivated or reactivated the company (D-120), for the other managers later. */
  'company.deactivated',
  'company.reactivated',
  /**
   * Restock (D-125): written in the transaction that causes them, for Phase 9's notifications.
   * Payloads are scalars (IDs, the item's name, quantities, dates), never a note.
   */
  'request.created',
  'request.follow_up',
  'request.ordered',
  'request.eta_changed',
  'request.received',
  'request.rejected',
  'request.cancelled',
  /** Reserved for Phase 9 (D-125): no job writes it in Phase 6; overdue is derived at read time. */
  'order.overdue',
  /**
   * One per finished import (D-133 §8, D-153), in place of per-item low-stock events: the counts
   * in `payload`, the items it left low or out (at most 20) in `items`.
   */
  'import.completed',
  /**
   * A payment failed and the company entered its grace period (D-178 slice 6), written by the
   * Stripe webhook once per failure episode. Record only: no alert sends it yet.
   */
  'billing.payment_failed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * The future notification dispatcher (Phase 12) must skip events older than this, so a backlog
 * written before it existed never sends stale messages (D-069 decision 1).
 */
export const EVENT_MAX_AGE_HOURS = 24;

/** companies/{cid}/events/{eventId} — DATABASE_SCHEMA §3.19. Deterministic IDs. */
export const eventDocSchema = z
  .strictObject({
    type: z.enum(EVENT_TYPES),
    dedupeKey: z.string().regex(/^[a-z0-9_]{1,120}$/),
    payload: boundedMetadataSchema,
    /**
     * Who a `stock.confirm_requested` event is for (D-111), so the dispatcher notifies only them
     * (everyone active, or the chosen uids). Only on that type; absent on its events from before
     * D-111. Not in `payload`: its values are single scalars.
     */
    audience: confirmAudienceSchema.optional(),
    /** The items an import left low or out, at most 20 (only on `import.completed`, D-153). */
    items: z
      .array(
        z.strictObject({
          itemId: z.string().regex(/^[A-Za-z0-9]{20}$/),
          itemName: z.string().max(120),
          quantity: z.number(),
          minQuantity: z.number().nullable(),
        }),
      )
      .max(20)
      .optional(),
    createdAt: timestampSchema,
    processing: z.enum(['pending', 'done', 'failed']),
    processedAt: timestampSchema.optional(),
  })
  .refine((e) => e.audience === undefined || e.type === 'stock.confirm_requested', {
    error: 'Only a confirm request event names an audience (D-111).',
  })
  .refine((e) => e.items === undefined || e.type === 'import.completed', {
    error: 'Only an import.completed event lists items (D-153).',
  });
export type EventDoc = z.infer<typeof eventDocSchema>;

/** One event per deactivation or reactivation (D-120), keyed by when it happened. */
export function companyLifecycleEventId(kind: 'deactivated' | 'reactivated', atMs: number): string {
  return `company_${kind}_${String(atMs)}`;
}

/** One event per failed-payment episode (D-178 slice 6), keyed by when it started. */
export function paymentFailedEventId(failedAtMs: number): string {
  return `billing_payment_failed_${String(failedAtMs)}`;
}

/** One event per trial end: a second sweep of the same expiry finds it and writes nothing. */
export function trialExpiredEventId(trialEndsAtMs: number): string {
  return `trial_expired_${String(trialEndsAtMs)}`;
}

/**
 * One event per stock change that makes an item low (D-083): written in the change's own
 * transaction, keyed by its movement, so a retried change can't write a second.
 */
export function lowStockEventId(itemId: string, movementId: string): string {
  return `lowstock_${itemId}_${movementId}`;
}

// Operator audit log ---------------------------------------------------------------------------

export const OPERATOR_ACTIONS = [
  'operator.trial_extended',
  'operator.suspended',
  'operator.unsuspended',
  'operator.settings_migrated',
  /** D-177: a company deleted with the operator tool; no personal data in the entry. */
  'operator.company_deleted',
  /** D-177: a user deleted with the operator tool; no uid and no email in the entry. */
  'operator.user_deleted',
] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];

/** Why the operator acted; kept only in operatorAuditLog, never shown to customers (D-069). */
export const operatorReasonSchema = boundedTextSchema(1, 300);

const subscriptionStateSchema = z.strictObject({
  status: z.enum(SUBSCRIPTION_STATUSES),
  trialEndsAt: timestampSchema,
});

const operatorEntryBase = {
  companyId: companyIdSchema,
  /** The verified IAM principal that ran the script. */
  operatorEmail: z.email().max(254),
  reason: operatorReasonSchema,
  /** Shared with the company audit entry this mirrors. */
  requestId: requestIdSchema,
  companyAuditId: z.string().regex(/^[A-Za-z0-9]{1,128}$/),
  createdAt: timestampSchema,
};

/** The fields the D-070 settings migration changes; names only, never values. */
export const MIGRATED_FIELDS = ['followUp', 'phone', 'address'] as const;

/** An operator entry for a subscription change: extend, suspend, unsuspend (D-069). */
export const subscriptionOperatorEntrySchema = z.strictObject({
  action: z.enum(['operator.trial_extended', 'operator.suspended', 'operator.unsuspended']),
  ...operatorEntryBase,
  before: subscriptionStateSchema,
  after: subscriptionStateSchema,
});

/** An operator entry for the D-070 settings migration: field names only, never values. */
export const migrationOperatorEntrySchema = z.strictObject({
  action: z.literal('operator.settings_migrated'),
  ...operatorEntryBase,
  /** Comma-separated names from MIGRATED_FIELDS. */
  changedFields: z
    .string()
    .refine(
      (value) =>
        value !== '' &&
        value.split(',').every((f) => (MIGRATED_FIELDS as readonly string[]).includes(f)),
    ),
});

/**
 * A company deleted with the operator tool (D-177, design §5.6). The company's own audit log goes
 * with the company, so this entry and `deletedCompanies/{cid}` are the record. A reason code, not
 * a free-text reason (Q11); no name, member or uid; no `companyAuditId` (nothing to mirror into).
 */
export const companyDeletedOperatorEntrySchema = z.strictObject({
  action: z.literal('operator.company_deleted'),
  companyId: companyIdSchema,
  operatorEmail: z.email().max(254),
  reasonCode: deletionReasonCodeSchema,
  requestId: requestIdSchema,
  /** What the dry run counted, per purge phase. */
  counts: companyPurgeCountsSchema,
  createdAt: timestampSchema,
});

/**
 * A user deleted with the operator tool (D-177, design §5.6): **no uid and no email**, so the
 * entry can't be linked back to the person. The companies are named by ID only.
 */
export const userDeletedOperatorEntrySchema = z.strictObject({
  action: z.literal('operator.user_deleted'),
  operatorEmail: z.email().max(254),
  reasonCode: deletionReasonCodeSchema,
  requestId: requestIdSchema,
  /** The companies the person was removed from. */
  companies: z.array(companyIdSchema).max(100),
  /** Companies deleted with them because they were the only member (--delete-sole-companies). */
  soleCompaniesDeleted: z.array(companyIdSchema).max(100),
  counts: z.strictObject({
    memberships: z.int().nonnegative(),
    siteEntries: z.int().nonnegative(),
    allowlist: z.int().nonnegative(),
  }),
  createdAt: timestampSchema,
});

/** operatorAuditLog/{auditId} — DATABASE_SCHEMA §3.26. Server-only, immutable. */
export const operatorAuditEntryDocSchema = z.discriminatedUnion('action', [
  subscriptionOperatorEntrySchema,
  migrationOperatorEntrySchema,
  companyDeletedOperatorEntrySchema,
  userDeletedOperatorEntrySchema,
]);
export type OperatorAuditEntryDoc = z.infer<typeof operatorAuditEntryDocSchema>;
