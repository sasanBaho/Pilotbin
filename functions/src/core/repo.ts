import type { COLLECTION_REGISTRY } from '@pilotbin/shared';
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
