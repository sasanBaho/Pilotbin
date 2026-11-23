import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// The deploy keeps a TTL policy only for a field override that declares `ttl` (D-164). An
// override with no `ttl` leaves the policy as it is; a TTL field missing from the file is a
// field override the CLI offers to delete, and deleting it removes the policy.
describe('TTL policies in firestore.indexes.json (D-164)', () => {
  const file = JSON.parse(
    readFileSync(new URL('../../../../firebase/firestore.indexes.json', import.meta.url), 'utf8'),
  ) as {
    fieldOverrides: Array<{
      collectionGroup: string;
      fieldPath: string;
      ttl?: boolean;
      indexes: unknown[];
    }>;
  };

  it('declares exactly the seven TTL fields, each exempt from indexing', () => {
    expect(file.fieldOverrides.filter((override) => override.ttl !== undefined)).toEqual([
      // Counters, a day after their window ends (D-066).
      { collectionGroup: 'rateLimits', fieldPath: 'expiresAt', ttl: true, indexes: [] },
      // The site's contact messages, 12 months on.
      { collectionGroup: 'siteContactMessages', fieldPath: 'deleteAt', ttl: true, indexes: [] },
      // D-203: the Book page's requests, 12 months on.
      { collectionGroup: 'siteBookingRequests', fieldPath: 'deleteAt', ttl: true, indexes: [] },
      // Stripe events the webhook handled, 90 days on (D-178).
      { collectionGroup: 'billingEvents', fieldPath: 'expiresAt', ttl: true, indexes: [] },
      // Email deliveries and Resend's webhook deliveries, 30 days on (D-180).
      { collectionGroup: 'notificationDeliveries', fieldPath: 'expiresAt', ttl: true, indexes: [] },
      {
        collectionGroup: 'notificationWebhookEvents',
        fieldPath: 'expiresAt',
        ttl: true,
        indexes: [],
      },
      // Trial claims, 3 years after the last trial (D-188).
      { collectionGroup: 'trialClaims', fieldPath: 'expiresAt', ttl: true, indexes: [] },
    ]);
  });

  it('keeps every rateLimits field exempt from indexing (D-066)', () => {
    expect(
      file.fieldOverrides
        .filter((override) => override.collectionGroup === 'rateLimits')
        .map(({ fieldPath, indexes }) => [fieldPath, indexes]),
    ).toEqual([
      ['limit', []],
      ['subject', []],
      ['windowStart', []],
      ['count', []],
      ['expiresAt', []],
    ]);
  });
});
