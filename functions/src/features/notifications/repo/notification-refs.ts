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
/** D-182: the item an alert is about, read at send time for its current order link. */
export const itemRef = (cid: CompanyId, itemId: string): DocumentReference =>
  jobCompanyCollection(checked(cid), 'items').doc(itemId);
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
/** D-180 §12: the person's number, consent and pending code (server-only). */
export const smsPhoneRef = (uid: string): DocumentReference =>
  userRef(uid).collection('private').doc('sms');
/** D-180 §12: what a number last said (STOP or START), keyed by the number in E.164. */
export const smsOptOutRef = (phone: string): DocumentReference => {
  if (!/^\+1[0-9]{10}$/.test(phone)) throw new Error('smsOptOutRef: not a phone number');
  return db().collection('smsOptOuts').doc(phone);
};
export const planRef = (planId: string): DocumentReference => {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(planId)) throw new Error('planRef: not a plan ID');
  return db().collection('plans').doc(planId);
};
