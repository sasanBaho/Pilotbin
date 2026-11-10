import { isCompanyId, type COLLECTION_REGISTRY, type CompanyId } from '@pilotbin/shared';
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
  return db().doc(jobCompanyPath(companyId));
}

/**
 * The company document's path, for the deletion tool (D-177), which reads through its own
 * read-only port by path. Refuses anything but a company ID, so no path can reach past one
 * company.
 */
export function jobCompanyPath(companyId: CompanyId): string {
  if (!isCompanyId(companyId)) throw new Error('jobCompanyPath: not a company ID');
  return `companies/${companyId}`;
}

export function jobCompanyCollection(
  companyId: CompanyId,
  name: CompanySubcollection,
): CollectionReference {
  return jobCompanyDoc(companyId).collection(name);
}

/**
 * Every company's ID, for a job that visits them all (integrityCheck, D-092). Reads the IDs
 * only (an empty field mask); IDs that aren't company IDs are left out.
 */
export async function jobCompanyIds(): Promise<CompanyId[]> {
  const snapshot = await db().collection('companies').select().get();
  return snapshot.docs.map((d) => d.id).filter((id): id is CompanyId => isCompanyId(id));
}

/**
 * Companies whose name starts at `from` and sorts before `to` (the automatic index on `name`),
 * with their IDs checked as company IDs. For the items check's leftovers sweep only (it finds its
 * own companies by their name, operator scripts only).
 */
export async function jobCompaniesNamed(
  from: string,
  to: string,
): Promise<Array<{ id: CompanyId; name: unknown; createdAt: unknown }>> {
  const snapshot = await db()
    .collection('companies')
    .where('name', '>=', from)
    .where('name', '<', to)
    .get();
  return snapshot.docs.flatMap((d) => {
    const id = d.id;
    if (!isCompanyId(id)) return [];
    const name: unknown = d.get('name');
    const createdAt: unknown = d.get('createdAt');
    return [{ id, name, createdAt }];
  });
}
