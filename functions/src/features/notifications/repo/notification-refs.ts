import { isCompanyId, type CompanyId } from '@pilotbin/shared';
import type { DocumentReference, Query } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { jobCompanyCollection, jobCompanyDoc } from '../../../core/repo';

/**
 * Where the email dispatcher reads and writes (D-180 §5). It has no caller: it reaches a company
 * only from a collection-group result (an event or a delivery), like the trial sweep (D-069).
 */
function checked(companyId: CompanyId): CompanyId {
  if (!isCompanyId(companyId)) throw new Error('notification refs: not a company ID');
  return companyId;
}

export const companyRef = (cid: CompanyId): DocumentReference => jobCompanyDoc(checked(cid));
export const subscriptionRef = (cid: CompanyId): DocumentReference =>
  jobCompanyCollection(checked(cid), 'billing').doc('subscription');
export const eventRef = (cid: CompanyId, eventId: string): DocumentReference =>
  jobCompanyCollection(checked(cid), 'events').doc(eventId);
export const deliveryRef = (cid: CompanyId, deliveryId: string): DocumentReference =>
  jobCompanyCollection(checked(cid), 'notificationDeliveries').doc(deliveryId);
export const memberRef = (cid: CompanyId, uid: string): DocumentReference =>
  jobCompanyCollection(checked(cid), 'members').doc(uid);
/** The active managers, at most 20 (the members index on status and role). */
export const activeManagers = (cid: CompanyId): Query =>
  jobCompanyCollection(checked(cid), 'members')
    .where('role', '==', 'manager')
    .where('status', '==', 'active')
    .limit(20);

export const userRef = (uid: string): DocumentReference => db().collection('users').doc(uid);
export const settingsRef = (uid: string, cid: CompanyId): DocumentReference =>
  userRef(uid).collection('notificationSettings').doc(checked(cid));
