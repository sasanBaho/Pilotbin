import { describe, expect, it } from 'vitest';

import { userDocSchema } from './documents';
import { COLLECTION_REGISTRY, type CollectionEntry } from './registry';
import { validDocs } from './test-fixtures';

// Widened so the filter stays meaningful once later-phase entries exist.
const phase1 = (COLLECTION_REGISTRY as readonly CollectionEntry[]).filter(
  (entry) => entry.phase === 1,
);

describe('collection registry', () => {
  it('has unique paths made only of collection/{wildcard} pairs', () => {
    const paths = COLLECTION_REGISTRY.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      const segments = path.split('/');
      expect(segments.length % 2, path).toBe(0);
      segments.forEach((segment, i) => {
        expect(
          i % 2 === 1 ? /^\{[a-zA-Z]+\}$/.test(segment) : /^[a-zA-Z]+$/.test(segment),
          path,
        ).toBe(true);
      });
    }
  });

  it('lists exactly the Phase 1 rules-v1 paths (IMPLEMENTATION_PLAN Phase 1 task 6)', () => {
    expect(phase1.map((entry) => entry.path).sort()).toEqual(
      [
        'companies/{cid}',
        'companies/{cid}/auditLog/{auditId}',
        'companies/{cid}/billing/{docId}',
        'companies/{cid}/members/{uid}',
        'platformConfig/{docId}',
        'plans/{planId}',
        'trialClaims/{claimId}',
        'users/{uid}',
        'users/{uid}/memberships/{cid}',
      ].sort(),
    );
  });

  it('matches the DATABASE_SCHEMA §8 read intent', () => {
    const read = Object.fromEntries(COLLECTION_REGISTRY.map((entry) => [entry.path, entry.read]));
    expect(read).toEqual({
      'users/{uid}': 'self',
      'users/{uid}/memberships/{cid}': 'self',
      'users/{uid}/notificationSettings/{companyId}': 'self',
      'companies/{cid}': 'member',
      'companies/{cid}/members/{uid}': 'managerOrSelf',
      'companies/{cid}/billing/{docId}': 'manager',
      'companies/{cid}/auditLog/{auditId}': 'manager',
      'plans/{planId}': 'none',
      'platformConfig/{docId}': 'none',
      'trialClaims/{claimId}': 'none',
      'rateLimits/{counterId}': 'none',
      'companies/{cid}/invites/{inviteId}': 'manager',
      'companies/{cid}/meta/{docId}': 'manager',
      'companies/{cid}/events/{eventId}': 'none',
      'operatorAuditLog/{auditId}': 'none',
      'companies/{cid}/categories/{categoryId}': 'member',
      'companies/{cid}/suppliers/{supplierId}': 'member',
      'companies/{cid}/locations/{locationId}': 'member',
      'companies/{cid}/customFields/{fieldId}': 'member',
      'companies/{cid}/items/{itemId}': 'member',
      'companies/{cid}/stockMovements/{movementId}': 'member',
      'companies/{cid}/uploadIntents/{intentId}': 'none',
      'companies/{cid}/uniq/{guardId}': 'none',
      'companies/{cid}/confirmRequests/{requestId}': 'audience',
      'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}': 'parentAudience',
      'companies/{cid}/purchaseRequests/{requestId}': 'member',
      'companies/{cid}/purchaseRequests/{requestId}/history/{entryId}': 'member',
      'companies/{cid}/purchaseOrders/{orderId}': 'member',
      // D-136: the first rule that reads a switch; the history is managers only.
      'companies/{cid}/itemCosts/{itemId}': 'managerOrCostSwitch',
      'companies/{cid}/itemCosts/{itemId}/costHistory/{entryId}': 'manager',
      'companies/{cid}/movementCosts/{movementId}': 'manager',
      'companies/{cid}/usageMonths/{monthId}': 'manager',
      // D-201: the board for every member; a thank-you for managers and the person thanked.
      'companies/{cid}/leaderboard/{uid}': 'member',
      'companies/{cid}/thanks/{uid}': 'managerOrSelf',
      // D-143: imports are managers only (import_data).
      'companies/{cid}/importJobs/{jobId}': 'manager',
      'companies/{cid}/importJobs/{jobId}/rows/{docId}': 'manager',
      'companies/{cid}/importTemplates/{templateId}': 'manager',
      // The marketing site's forms: server-only.
      'siteWaitlist/{entryId}': 'none',
      'siteContactMessages/{messageId}': 'none',
      'betaAllowlist/{entryId}': 'none',
      // D-177: the deleted company's tombstone, server-only.
      'deletedCompanies/{companyId}': 'none',
      // D-180: email alerts, server-only.
      'companies/{cid}/notificationDeliveries/{deliveryId}': 'none',
      'notificationWebhookEvents/{eventId}': 'none',
      // D-180 §12: texts, server-only.
      'users/{uid}/private/{docId}': 'none',
      'smsOptOuts/{phone}': 'none',
      // D-178: Stripe billing, server-only.
      'billingEvents/{eventId}': 'none',
      'stripeCustomers/{customerId}': 'none',
    });
  });

  it('no two collections share a name, so no collection group mixes two kinds (D-109)', () => {
    const names = COLLECTION_REGISTRY.map((entry) => entry.path.split('/').at(-2));
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    // A request's items are requestItems, never items (the company items' collection group).
    expect(
      COLLECTION_REGISTRY.filter((entry) =>
        entry.path.startsWith('companies/{cid}/confirmRequests/'),
      ).map((entry) => entry.path),
    ).toEqual([
      'companies/{cid}/confirmRequests/{requestId}',
      'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}',
    ]);
  });

  it('allows no client writes except limited self-updates of users/{uid} (D-002)', () => {
    for (const entry of COLLECTION_REGISTRY) {
      if (entry.path === 'users/{uid}') continue;
      expect(entry.clientWrite, entry.path).toBe('none');
    }
  });

  it('never lets a client self-update a server-owned profile field', () => {
    const users: CollectionEntry | undefined = COLLECTION_REGISTRY.find(
      (entry) => entry.path === 'users/{uid}',
    );
    if (users === undefined || users.clientWrite === 'none') throw new Error('users entry');
    const allowed = users.clientWrite.selfUpdateOnly;
    expect([...allowed].sort()).toEqual(['displayName', 'lastCompanyId', 'locale', 'updatedAt']);
    for (const serverOwned of ['email', 'emailVerified', 'companiesCreatedCount', 'createdAt']) {
      expect(allowed).not.toContain(serverOwned);
    }
    for (const key of allowed) expect(Object.keys(userDocSchema.shape)).toContain(key);
  });

  it('limits readable document IDs only where the schema says so (meta/usage, D-067)', () => {
    const limited = (COLLECTION_REGISTRY as readonly CollectionEntry[])
      .filter((entry) => entry.docIds !== undefined)
      .map((entry) => [entry.path, entry.docIds]);
    expect(limited).toEqual([['companies/{cid}/meta/{docId}', ['usage']]]);
  });

  it.each(
    (COLLECTION_REGISTRY as readonly CollectionEntry[]).map(
      (entry) => [entry.path, entry] as const,
    ),
  )('%s: its schema accepts a valid document and rejects unknown keys', (path, entry) => {
    const doc = (validDocs as Record<string, object | undefined>)[path];
    if (doc === undefined) throw new Error(`No valid fixture for ${path} in test-fixtures.ts`);
    expect(entry.schema.safeParse(doc).success).toBe(true);
    expect(entry.schema.safeParse({ ...doc, injected: true }).success).toBe(false);
  });
});
