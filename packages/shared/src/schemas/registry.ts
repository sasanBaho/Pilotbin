import type { z } from 'zod';

import { rateLimitCounterDocSchema } from '../entitlement/rate-limits';
import { confirmRequestDocSchema, confirmRequestItemDocSchema } from './confirm-requests';
import { stockMovementDocSchema } from './movements';
import {
  purchaseOrderDocSchema,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
} from './purchase-requests';

import {
  auditEntryDocSchema,
  companyDocSchema,
  inviteDocSchema,
  memberDocSchema,
  membershipMirrorDocSchema,
  planDocSchema,
  platformConfigDocSchema,
  subscriptionDocSchema,
  trialClaimDocSchema,
  usageDocSchema,
  userDocSchema,
} from './documents';
import {
  categoryDocSchema,
  customFieldDocSchema,
  itemDocSchema,
  locationDocSchema,
  supplierDocSchema,
  uniqGuardDocSchema,
} from './inventory';
import { itemCostDocSchema, itemCostHistoryDocSchema } from './item-costs';
import { movementCostDocSchema, usageMonthDocSchema } from './analytics';
import { leaderboardDocSchema, thanksDocSchema } from './leaderboard';
import { importJobDocSchema, importJobRowsDocSchema, importTemplateDocSchema } from './imports';
import { eventDocSchema, operatorAuditEntryDocSchema } from './jobs';
import { uploadIntentDocSchema } from './photos';
import { betaAllowlistDocSchema } from './beta-allowlist';
import { siteContactMessageDocSchema, siteWaitlistDocSchema } from './site-forms';
import { deletedCompanyDocSchema } from './deletion';
import { billingEventDocSchema, stripeCustomerDocSchema } from './billing';
import {
  notificationDeliveryDocSchema,
  notificationSettingsDocSchema,
  notificationWebhookEventDocSchema,
} from './notifications';
import { smsOptOutDocSchema, smsPhoneDocSchema } from './sms';

/** Who may read via Security Rules (DATABASE_SCHEMA §8). Every client read also needs a verified email (D-050). */
export type ReadAccess =
  | 'self' // request.auth.uid == {uid}
  | 'member' // active member of {cid}
  | 'manager' // active manager of {cid}
  /** Active managers of {cid} read all; another active member only their own (`{uid}`), D-096. */
  | 'managerOrSelf'
  /**
   * Active managers read all; another active member only a document whose `audienceKeys` hold
   * 'everyone' or their uid (D-111).
   */
  | 'audience'
  /** As 'audience', judged on the parent document (a request's items, D-111). */
  | 'parentAudience'
  /**
   * Active managers; another active member only while the company's `settings.employees.
   * seeItemCosts` is exactly true (D-136): the first rule that reads a switch.
   */
  | 'managerOrCostSwitch'
  | 'none';

/** What a client may write directly. Business data is always 'none' (D-002). */
export type ClientWriteAccess =
  | 'none'
  /** Update only, of the listed keys, on the caller's own document. */
  | { selfUpdateOnly: readonly string[] };

export interface CollectionEntry {
  /** Firestore path pattern; `{name}` marks a wildcard segment. */
  path: string;
  schema: z.ZodType;
  read: ReadAccess;
  /**
   * When set, only these document IDs are readable (with `read`); every other ID, and listing
   * the collection, is denied. E.g. managers read meta/usage but not meta/counters.
   */
  docIds?: readonly string[];
  clientWrite: ClientWriteAccess;
  /** Phase in which the collection (and its rules + rules tests) appears. */
  phase: number;
}

/**
 * Every collection the app uses, with its schema and access intent. Phase 1 task 7's coverage
 * test fails if an entry here has no rules test; new collections are added here first
 * (IMPLEMENTATION_PLAN §0 rule 4).
 */
export const COLLECTION_REGISTRY = [
  {
    path: 'users/{uid}',
    schema: userDocSchema,
    read: 'self',
    clientWrite: { selfUpdateOnly: ['displayName', 'lastCompanyId', 'locale', 'updatedAt'] },
    phase: 1,
  },
  {
    path: 'users/{uid}/memberships/{cid}',
    schema: membershipMirrorDocSchema,
    read: 'self',
    clientWrite: 'none',
    phase: 1,
  },
  {
    // D-180: a person's own email choices per company; written by callables only.
    path: 'users/{uid}/notificationSettings/{companyId}',
    schema: notificationSettingsDocSchema,
    read: 'self',
    clientWrite: 'none',
    phase: 9,
  },
  {
    // D-180 §12: the person's verified number, consent and a pending code (only `sms`).
    // Server-only: the pending code's hash must never be readable.
    path: 'users/{uid}/private/{docId}',
    schema: smsPhoneDocSchema,
    read: 'none',
    clientWrite: 'none',
    phase: 9,
  },
  {
    path: 'companies/{cid}',
    schema: companyDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'companies/{cid}/members/{uid}',
    schema: memberDocSchema,
    read: 'managerOrSelf', // employees read only their own (role and status), D-096
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'companies/{cid}/billing/{docId}',
    schema: subscriptionDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'companies/{cid}/auditLog/{auditId}',
    schema: auditEntryDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'plans/{planId}',
    schema: planDocSchema,
    read: 'none', // server-only (D-050)
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'platformConfig/{docId}',
    schema: platformConfigDocSchema,
    read: 'none', // server-only (D-040)
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'trialClaims/{claimId}',
    schema: trialClaimDocSchema,
    read: 'none', // server-only; keyed hashes, never the email (D-057)
    clientWrite: 'none',
    phase: 1,
  },
  {
    path: 'companies/{cid}/invites/{inviteId}',
    schema: inviteDocSchema,
    read: 'manager', // tokenHash is readable by managers; a SHA-256 preimage cannot be found (D-067)
    clientWrite: 'none',
    phase: 2,
  },
  {
    path: 'companies/{cid}/meta/{docId}',
    schema: usageDocSchema,
    read: 'manager',
    docIds: ['usage'], // meta/counters stays server-only (DATABASE_SCHEMA §3.6)
    clientWrite: 'none',
    phase: 2,
  },
  {
    path: 'rateLimits/{counterId}',
    schema: rateLimitCounterDocSchema,
    read: 'none', // server-only counters (D-066)
    clientWrite: 'none',
    phase: 2,
  },
  {
    path: 'companies/{cid}/events/{eventId}',
    schema: eventDocSchema,
    read: 'none', // server-only domain events (D-069)
    clientWrite: 'none',
    phase: 2,
  },
  {
    path: 'operatorAuditLog/{auditId}',
    schema: operatorAuditEntryDocSchema,
    read: 'none', // operator scripts only; mirrored to the company auditLog (D-024, D-069)
    clientWrite: 'none',
    phase: 2,
  },
  // Phase 3 (D-072): reference data and items, read by members; guards server-only.
  {
    path: 'companies/{cid}/categories/{categoryId}',
    schema: categoryDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/suppliers/{supplierId}',
    schema: supplierDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/locations/{locationId}',
    schema: locationDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/customFields/{fieldId}',
    schema: customFieldDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/items/{itemId}',
    schema: itemDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/stockMovements/{movementId}',
    schema: stockMovementDocSchema,
    read: 'member',
    clientWrite: 'none', // immutable, server create-only (D-008, D-075)
    phase: 3,
  },
  {
    path: 'companies/{cid}/uploadIntents/{intentId}',
    schema: uploadIntentDocSchema,
    read: 'none', // server-only; Storage rules read it for the upload (D-023, D-094)
    clientWrite: 'none',
    phase: 3,
  },
  {
    path: 'companies/{cid}/uniq/{guardId}',
    schema: uniqGuardDocSchema,
    read: 'none', // uniqueness guards, server-only (D-072)
    clientWrite: 'none',
    phase: 3,
  },
  // D-093, D-109: "please confirm quantity" requests and their items; members read, the server
  // writes.
  {
    path: 'companies/{cid}/confirmRequests/{requestId}',
    schema: confirmRequestDocSchema,
    read: 'audience', // D-111: managers all; members only requests meant for them
    clientWrite: 'none',
    phase: 4,
  },
  {
    path: 'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}',
    schema: confirmRequestItemDocSchema,
    read: 'parentAudience', // D-111: as their request
    clientWrite: 'none',
    phase: 4,
  },
  // D-125 (Phase 6): low-stock reports, their history and order groups. Every active member
  // reads them (transparency, D-026); only the server writes.
  {
    path: 'companies/{cid}/purchaseRequests/{requestId}',
    schema: purchaseRequestDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 6,
  },
  {
    path: 'companies/{cid}/purchaseRequests/{requestId}/history/{entryId}',
    schema: purchaseRequestHistoryDocSchema,
    read: 'member', // append-only (FR-PUR-07)
    clientWrite: 'none',
    phase: 6,
  },
  // Unit costs (D-136): managers, and members while "See item costs" is on; history managers only.
  {
    path: 'companies/{cid}/itemCosts/{itemId}',
    schema: itemCostDocSchema,
    read: 'managerOrCostSwitch',
    clientWrite: 'none',
    phase: 7,
  },
  {
    path: 'companies/{cid}/itemCosts/{itemId}/costHistory/{entryId}',
    schema: itemCostHistoryDocSchema,
    read: 'manager', // append-only
    clientWrite: 'none',
    phase: 7,
  },
  // Usage analytics (D-195): managers only, whatever "See item costs" says; server-written in the
  // stock transactions.
  {
    path: 'companies/{cid}/movementCosts/{movementId}',
    schema: movementCostDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 11,
  },
  {
    path: 'companies/{cid}/usageMonths/{monthId}',
    schema: usageMonthDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 11,
  },
  // D-201: the monthly leaderboard (members read) and the leader's thank-you (managers, and the
  // person thanked); server-written in the stock transactions and by sendThanks.
  {
    path: 'companies/{cid}/leaderboard/{uid}',
    schema: leaderboardDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 11,
  },
  {
    path: 'companies/{cid}/thanks/{uid}',
    schema: thanksDocSchema,
    read: 'managerOrSelf',
    clientWrite: 'none',
    phase: 11,
  },
  {
    path: 'companies/{cid}/purchaseOrders/{orderId}',
    schema: purchaseOrderDocSchema,
    read: 'member',
    clientWrite: 'none',
    phase: 6,
  },
  // Import (D-133 §10, D-143): managers read jobs, their row documents and templates; the server
  // writes. The file itself is in Storage, which no client reads.
  {
    path: 'companies/{cid}/importJobs/{jobId}',
    schema: importJobDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 7,
  },
  {
    path: 'companies/{cid}/importJobs/{jobId}/rows/{docId}',
    schema: importJobRowsDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 7,
  },
  {
    path: 'companies/{cid}/importTemplates/{templateId}',
    schema: importTemplateDocSchema,
    read: 'manager',
    clientWrite: 'none',
    phase: 7,
  },
  // The marketing site's forms (marketing-site.md §4): server-only; the functions and the
  // operator script read them, no client does.
  {
    path: 'siteWaitlist/{entryId}',
    schema: siteWaitlistDocSchema,
    read: 'none',
    clientWrite: 'none',
    phase: 7,
  },
  {
    path: 'siteContactMessages/{messageId}',
    schema: siteContactMessageDocSchema,
    read: 'none',
    clientWrite: 'none',
    phase: 7,
  },
  // The closed beta (D-169): createCompany and the beta-access operator command only.
  {
    path: 'betaAllowlist/{entryId}',
    schema: betaAllowlistDocSchema,
    read: 'none',
    clientWrite: 'none',
    phase: 10,
  },
  // The PII-free tombstone of a deleted company (D-177): the operator tool only; no client reads
  // or writes it.
  {
    path: 'deletedCompanies/{companyId}',
    schema: deletedCompanyDocSchema,
    read: 'none',
    clientWrite: 'none',
    phase: 8,
  },
  // D-180 (Phase 9): email alerts, server-only.
  {
    path: 'companies/{cid}/notificationDeliveries/{deliveryId}',
    schema: notificationDeliveryDocSchema,
    read: 'none', // one email to one person; no address, no content; 30-day TTL
    clientWrite: 'none',
    phase: 9,
  },
  {
    path: 'notificationWebhookEvents/{eventId}',
    schema: notificationWebhookEventDocSchema,
    read: 'none', // Resend's webhook deliveries, 30-day TTL
    clientWrite: 'none',
    phase: 9,
  },
  {
    path: 'smsOptOuts/{phone}',
    schema: smsOptOutDocSchema,
    read: 'none', // STOP and START per number (D-180 §12), checked at every send
    clientWrite: 'none',
    phase: 9,
  },
  // D-178 (Phase 11): Stripe billing, server-only.
  {
    path: 'billingEvents/{eventId}',
    schema: billingEventDocSchema,
    read: 'none', // the webhook's record of each Stripe event, 90-day TTL (D-017)
    clientWrite: 'none',
    phase: 11,
  },
  {
    path: 'stripeCustomers/{customerId}',
    schema: stripeCustomerDocSchema,
    read: 'none', // the server's own map from a Stripe customer to its company
    clientWrite: 'none',
    phase: 11,
  },
] as const satisfies readonly CollectionEntry[];

export type RegisteredPath = (typeof COLLECTION_REGISTRY)[number]['path'];
