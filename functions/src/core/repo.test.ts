import { describe, expect, expectTypeOf, it } from 'vitest';

import type { CompanyContext } from './company-context';
import { companyCollection, companyDoc, type CompanySubcollection } from './repo';

const context = { companyId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', uid: 'alice' } as CompanyContext;

describe('repository base helpers', () => {
  it('build tenant paths only from the verified context', () => {
    expect(companyDoc(context).path).toBe(`companies/${context.companyId}`);
    expect(companyCollection(context, 'auditLog').path).toBe(
      `companies/${context.companyId}/auditLog`,
    );
  });

  it('accept only company subcollections registered in the collection registry', () => {
    expectTypeOf<CompanySubcollection>().toEqualTypeOf<
      | 'members'
      | 'billing'
      | 'auditLog'
      | 'invites'
      | 'meta'
      | 'events'
      | 'notificationDeliveries'
      | 'categories'
      | 'suppliers'
      | 'locations'
      | 'customFields'
      | 'items'
      | 'stockMovements'
      | 'purchaseRequests'
      | 'purchaseOrders'
      | 'itemCosts'
      | 'movementCosts'
      | 'usageMonths'
      | 'leaderboard'
      | 'thanks'
      | 'uniq'
      | 'uploadIntents'
      | 'confirmRequests'
      | 'importJobs'
      | 'importTemplates'
    >();
  });
});
