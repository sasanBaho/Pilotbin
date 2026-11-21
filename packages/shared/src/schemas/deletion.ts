import { z } from 'zod';

import { requestIdSchema, timestampSchema } from './common';

/**
 * Deleting a company or a user (D-177, docs/design/deletion-tools.md): the reason codes, the
 * company purge's phases in their order, and the PII-free tombstone `deletedCompanies/{cid}`.
 */

/** Why the operator deleted something (Q11): a code only; the request stays outside Pilotbin. */
export const DELETION_REASON_CODES = [
  'owner_request',
  'user_request',
  'test_data',
  'abuse',
] as const;
export const deletionReasonCodeSchema = z.enum(DELETION_REASON_CODES);
export type DeletionReasonCode = z.infer<typeof deletionReasonCodeSchema>;

/**
 * The company purge, in order (design §5.5). `mirrors` goes first, while the member list still
 * says whose mirrors to delete (so no uid list is ever stored); then every subcollection under
 * `companies/{cid}`, the most personal first and the audit log last; then the company document,
 * then its Storage prefixes. The coverage test in `deletion/table.test.ts` keeps the
 * subcollection names equal to the registry's.
 */
export const COMPANY_PURGE_PHASES = [
  'mirrors',
  'invites',
  'members',
  'thanks',
  'leaderboard',
  'confirmRequests',
  'purchaseRequests',
  'purchaseOrders',
  'importJobs',
  'importTemplates',
  'uploadIntents',
  'notificationDeliveries',
  'events',
  'itemCosts',
  'movementCosts',
  'usageMonths',
  'stockMovements',
  'items',
  'suppliers',
  'categories',
  'locations',
  'customFields',
  'uniq',
  'meta',
  'billing',
  'auditLog',
  'company',
  'storage',
] as const;
export type CompanyPurgePhase = (typeof COMPANY_PURGE_PHASES)[number];

/** The phases that are not a subcollection of the company document. */
export const COMPANY_PURGE_EXTRA_PHASES = ['mirrors', 'company', 'storage'] as const;

/** Documents (or Storage files) deleted per phase. */
export const companyPurgeCountsSchema = z.partialRecord(
  z.enum(COMPANY_PURGE_PHASES),
  z.int().nonnegative(),
);

/**
 * `deletedCompanies/{companyId}`: no name, no member, no uid. It blocks reuse of the ID, says
 * how far a purge got (a re-run resumes from `phase`), and is the list a backup restore must
 * re-apply (design §3.3). Kept indefinitely (Q15). Server and operator only.
 */
export const deletedCompanyDocSchema = z
  .strictObject({
    status: z.enum(['purging', 'done']),
    /** The operator tool; a later self-serve flow (FR-LIFE-03) adds the manager's uid. */
    requestedBy: z.literal('operator'),
    reasonCode: deletionReasonCodeSchema,
    requestId: requestIdSchema,
    deletedAt: timestampSchema,
    /** The phase to run next (`done`: the last one that ran). */
    phase: z.enum(COMPANY_PURGE_PHASES),
    /** Documents (or, for `storage`, files) deleted per phase so far. */
    counts: companyPurgeCountsSchema,
    lastProgressAt: timestampSchema,
    finishedAt: timestampSchema.optional(),
  })
  .refine((doc) => (doc.status === 'done') === (doc.finishedAt !== undefined), {
    message: 'finishedAt is set exactly when the purge is done',
  });
export type DeletedCompanyDoc = z.infer<typeof deletedCompanyDocSchema>;

/**
 * What a deleted user's member document and invites say instead of their email and name (D-177,
 * design §3.2): the history keeps the uid as a removed member, and the email isn't needed. The
 * `.invalid` domain can never be verified, so no one can sign in or be invited as it.
 */
export const DELETED_MEMBER_EMAIL = 'deleted-member@deleted.invalid';
export const DELETED_MEMBER_NAME = 'Former member';
