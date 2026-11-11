import { isCompanyId, type CompanyId } from '@pilotbin/shared';
import type { DocumentReference } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { jobCompanyCollection, jobCompanyDoc } from '../../../core/repo';

/**
 * Where billing reads and writes (D-178). The webhook has no caller: it reaches a company only
 * through the server's own map from a Stripe customer (`stripeCustomers`), never from anything in
 * the event, so it uses the job helpers (D-069) like the scheduled sweep does.
 */
export const stripeCustomerRef = (customerId: string): DocumentReference =>
  db().collection('stripeCustomers').doc(customerId);

export const billingEventRef = (eventId: string): DocumentReference =>
  db().collection('billingEvents').doc(eventId);

/** D-177's tombstone: a deleted company's billing is never written again. */
export const deletedCompanyRef = (companyId: CompanyId): DocumentReference =>
  db().collection('deletedCompanies').doc(companyId);

export function companyRefFor(companyId: CompanyId): DocumentReference {
  if (!isCompanyId(companyId)) throw new Error('companyRefFor: not a company ID');
  return jobCompanyDoc(companyId);
}

export function subscriptionRefFor(companyId: CompanyId): DocumentReference {
  if (!isCompanyId(companyId)) throw new Error('subscriptionRefFor: not a company ID');
  return jobCompanyCollection(companyId, 'billing').doc('subscription');
}

/** The company's events (D-178 slice 6: the payment-failed event, for the notifications pipeline). */
export function companyEventRefFor(companyId: CompanyId, eventId: string): DocumentReference {
  if (!isCompanyId(companyId)) throw new Error('companyEventRefFor: not a company ID');
  return jobCompanyCollection(companyId, 'events').doc(eventId);
}
