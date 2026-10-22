import type { COLLECTION_REGISTRY, CompanyId } from '@pilotbin/shared';
import type { CollectionReference, DocumentReference } from 'firebase-admin/firestore';

import { db } from './admin';
import type { CompanyContext } from './company-context';

type RegisteredPath = (typeof COLLECTION_REGISTRY)[number]['path'];

/** Company subcollections that exist in the collection registry (D-046), e.g. 'auditLog'. */
export type CompanySubcollection = RegisteredPath extends infer Path
  ? Path extends `companies/{cid}/${infer Name}/${string}`
    ? Name
    : never
  : never;

/**
 * Repository base helpers. Tenant paths are built only from a verified CompanyContext, never
 * from an ID in the request (SECURITY §3.2); ESLint rejects `companies/…` paths elsewhere.
 */
export function companyDoc(context: CompanyContext): DocumentReference {
  return db().doc(`companies/${context.companyId}`);
}

export function companyCollection(
  context: CompanyContext,
  name: CompanySubcollection,
): CollectionReference {
  return companyDoc(context).collection(name);
}

/**
 * For trusted jobs that have no caller (D-069): the scheduled `sweepTrials` and the operator
 * scripts. They act on a company they found themselves (a collection-group query result, or an
 * operator's input checked as a company ID), never on an ID from a request. ESLint allows
 * importing these only from features/trials and operator.
 */
export function jobCompanyDoc(companyId: CompanyId): DocumentReference {
  return db().doc(`companies/${companyId}`);
}

export function jobCompanyCollection(
  companyId: CompanyId,
  name: CompanySubcollection,
): CollectionReference {
  return jobCompanyDoc(companyId).collection(name);
}

/** Every company, for a trusted job that must visit them all (the D-070 settings migration). */
export function jobCompanyList(): CollectionReference {
  return db().collection('companies');
}
