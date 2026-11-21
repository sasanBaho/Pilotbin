import type { RegisteredPath } from '../schemas/registry';

/**
 * What deleting a company and deleting a user do to each collection (D-177,
 * docs/design/deletion-tools.md §2–§3). Keyed by every registry path, so a collection added to
 * the registry without a decision here fails to compile, and the coverage test in table.test.ts
 * checks the purge's phases against the registry.
 */

/** T = tenant data, P = personal data (design §2). `none`: configuration, neither. */
export type DeletionDataKind = 'tenant' | 'personal' | 'both' | 'none';

/** On deleting a company. */
export type CompanyDeletionAction =
  /** Deleted by the purge phase named after its top-level subcollection (COMPANY_PURGE_PHASES). */
  | 'purge'
  /** Each member's `users/{uid}/memberships/{cid}`: the `mirrors` phase. */
  | 'delete_mirror'
  /** Kept, with the reason in `why`. */
  | 'keep'
  /** Removed by a TTL policy; nothing to do. */
  | 'ttl'
  /** Holds nothing about one company. */
  | 'none';

/** On deleting a user (slice 4 builds these). */
export type UserDeletionAction =
  | 'delete'
  /** A global entry keyed by the person's email (site forms, beta allowlist). */
  | 'delete_by_email'
  /** The member document: marked removed, email and name replaced by placeholders. */
  | 'remove_and_scrub'
  /** Pending invites to the person's email: revoked, email replaced (Q14: found by a scan). */
  | 'revoke_and_scrub'
  /** Kept: the company's record (name snapshots, Q1) or a protection (trial claims, Q2). */
  | 'keep'
  | 'ttl'
  | 'none';

export interface DeletionRule {
  kind: DeletionDataKind;
  company: CompanyDeletionAction;
  user: UserDeletionAction;
  /** Why, in a few words (the design note has the full reasoning). */
  why: string;
}

const PURGED_KEPT_FOR_USER = (kind: DeletionDataKind, why: string): DeletionRule => ({
  kind,
  company: 'purge',
  user: 'keep',
  why,
});
const PURGED_NOTHING_PERSONAL = (why: string): DeletionRule => ({
  kind: 'tenant',
  company: 'purge',
  user: 'none',
  why,
});

export const DELETION_TABLE: Readonly<Record<RegisteredPath, DeletionRule>> = {
  'users/{uid}': {
    kind: 'personal',
    company: 'keep',
    user: 'delete',
    why: 'the person, not the company; the creator’s company slot is returned (Q8)',
  },
  'users/{uid}/memberships/{cid}': {
    kind: 'both',
    company: 'delete_mirror',
    user: 'delete',
    why: 'the company list entry; goes first so the company leaves every list',
  },
  'users/{uid}/notificationSettings/{companyId}': {
    kind: 'personal',
    company: 'keep',
    user: 'delete',
    why: 'a person’s own email choices; goes with their account (D-180)',
  },
  'users/{uid}/private/{docId}': {
    kind: 'personal',
    company: 'keep',
    user: 'delete',
    why: 'the person’s phone number and consent for texts; goes with their account (D-180 §12)',
  },
  'companies/{cid}': PURGED_KEPT_FOR_USER('both', 'deactivation.byName stays (Q1)'),
  'companies/{cid}/members/{uid}': {
    kind: 'both',
    company: 'purge',
    user: 'remove_and_scrub',
    why: 'history keeps the uid as a removed member; the email is not needed',
  },
  'companies/{cid}/billing/{docId}': PURGED_NOTHING_PERSONAL('no personal data today'),
  'companies/{cid}/auditLog/{auditId}': PURGED_KEPT_FOR_USER(
    'both',
    'actor names are the company’s record (Q1); purged last',
  ),
  'plans/{planId}': { kind: 'none', company: 'none', user: 'none', why: 'configuration' },
  'platformConfig/{docId}': { kind: 'none', company: 'none', user: 'none', why: 'configuration' },
  'trialClaims/{claimId}': {
    kind: 'personal',
    company: 'keep',
    user: 'keep',
    why: 'keyed hashes against repeat trials, 3 years (D-057, Q2)',
  },
  'companies/{cid}/invites/{inviteId}': {
    kind: 'both',
    company: 'purge',
    user: 'revoke_and_scrub',
    why: 'the invitee’s email; most personal, purged first',
  },
  'companies/{cid}/meta/{docId}': PURGED_NOTHING_PERSONAL('counters and the import lock'),
  'rateLimits/{counterId}': {
    kind: 'personal',
    company: 'ttl',
    user: 'ttl',
    why: 'counters keyed by uid or company, gone within a day (D-066)',
  },
  'companies/{cid}/events/{eventId}': PURGED_KEPT_FOR_USER('both', 'payload uids (Q1)'),
  'companies/{cid}/notificationDeliveries/{deliveryId}': {
    kind: 'both',
    company: 'purge',
    user: 'ttl',
    why: 'a recipient uid, no address; 30-day TTL (D-180)',
  },
  'operatorAuditLog/{auditId}': {
    kind: 'tenant',
    company: 'keep',
    user: 'keep',
    why: 'the durable record of operator actions; no personal data of customers (Q15)',
  },
  'companies/{cid}/categories/{categoryId}': PURGED_NOTHING_PERSONAL('reference data'),
  'companies/{cid}/suppliers/{supplierId}': PURGED_KEPT_FOR_USER(
    'both',
    'third-party contacts, the company’s content (Q10)',
  ),
  'companies/{cid}/locations/{locationId}': PURGED_NOTHING_PERSONAL('reference data'),
  'companies/{cid}/customFields/{fieldId}': PURGED_NOTHING_PERSONAL('reference data'),
  'companies/{cid}/items/{itemId}': PURGED_KEPT_FOR_USER('both', 'createdByName (Q1)'),
  'companies/{cid}/stockMovements/{movementId}': PURGED_KEPT_FOR_USER(
    'both',
    'performedByName (Q1); S-4’s fenced exception',
  ),
  'companies/{cid}/uploadIntents/{intentId}': PURGED_NOTHING_PERSONAL('upload records'),
  'companies/{cid}/uniq/{guardId}': PURGED_NOTHING_PERSONAL('hashed name guards'),
  'companies/{cid}/confirmRequests/{requestId}': PURGED_KEPT_FOR_USER('both', 'names (Q1)'),
  'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}': PURGED_KEPT_FOR_USER(
    'both',
    'answeredByName (Q1); goes with its request',
  ),
  'companies/{cid}/purchaseRequests/{requestId}': PURGED_KEPT_FOR_USER('both', 'names (Q1)'),
  'companies/{cid}/purchaseRequests/{requestId}/history/{entryId}': PURGED_KEPT_FOR_USER(
    'both',
    'actorName (Q1); goes with its request',
  ),
  'companies/{cid}/itemCosts/{itemId}': PURGED_NOTHING_PERSONAL('unit costs'),
  'companies/{cid}/itemCosts/{itemId}/costHistory/{entryId}': PURGED_NOTHING_PERSONAL(
    'cost changes; goes with its cost',
  ),
  'companies/{cid}/movementCosts/{movementId}': PURGED_NOTHING_PERSONAL(
    'what each stock change cost (D-195)',
  ),
  'companies/{cid}/usageMonths/{monthId}': PURGED_NOTHING_PERSONAL(
    'usage and cost per item and month (D-195)',
  ),
  'companies/{cid}/leaderboard/{uid}': PURGED_KEPT_FOR_USER(
    'both',
    'name snapshot (Q1); removing the member deletes it (D-201)',
  ),
  'companies/{cid}/thanks/{uid}': PURGED_KEPT_FOR_USER(
    'both',
    'names and the message (Q1); removing the member deletes it (D-201)',
  ),
  'companies/{cid}/purchaseOrders/{orderId}': PURGED_KEPT_FOR_USER('both', 'orderedByName (Q1)'),
  'companies/{cid}/importJobs/{jobId}': PURGED_KEPT_FOR_USER('both', 'names (Q1)'),
  'companies/{cid}/importJobs/{jobId}/rows/{docId}': PURGED_KEPT_FOR_USER(
    'both',
    'sheet cells, the company’s content (Q10); goes with its job',
  ),
  'companies/{cid}/importTemplates/{templateId}': PURGED_NOTHING_PERSONAL('column mappings'),
  'siteWaitlist/{entryId}': {
    kind: 'personal',
    company: 'none',
    user: 'delete_by_email',
    why: 'same person, same request (Q9)',
  },
  'siteContactMessages/{messageId}': {
    kind: 'personal',
    company: 'none',
    user: 'delete_by_email',
    why: 'same person, same request (Q9)',
  },
  'betaAllowlist/{entryId}': {
    kind: 'personal',
    company: 'none',
    user: 'delete_by_email',
    why: 'same person, same request (Q9)',
  },
  'deletedCompanies/{companyId}': {
    kind: 'tenant',
    company: 'keep',
    user: 'none',
    why: 'the PII-free tombstone itself; kept for restores (Q15)',
  },
  'notificationWebhookEvents/{eventId}': {
    kind: 'none',
    company: 'ttl',
    user: 'ttl',
    why: 'Resend delivery IDs and outcomes only; 30-day TTL (D-180)',
  },
  'smsOptOuts/{phone}': {
    kind: 'personal',
    company: 'none',
    user: 'keep',
    why: 'a number that replied STOP stays stopped: keeping it is what keeps texts from it (lawyer, D-180 §12)',
  },
  'billingEvents/{eventId}': {
    kind: 'tenant',
    company: 'ttl',
    user: 'none',
    why: 'Stripe event IDs and outcomes, no personal data; 90-day TTL (D-178)',
  },
  'stripeCustomers/{customerId}': {
    kind: 'tenant',
    company: 'keep',
    user: 'none',
    why: 'kept: maps the kept Stripe customer (its invoices are tax records) to the tombstone; delete-company cancels the subscription first and late events are recorded as company_gone (D-178 slice 5)',
  },
};
