import type { CompanyId } from '@pilotbin/shared';
import type { Query } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { db } from '../core/admin';
import { jobCompanyCollection } from '../core/repo';
import type { DeletionReader, MemberRole } from './delete-company';

/** Mirror lookups per `getAll` call in the scan. */
const SCAN_BATCH = 100;

/**
 * The deletion tool's reads through the Admin SDK (D-177). Read-only: every method reads; none
 * writes. Member documents are read with a projection of `role` and `status`, so no email or name
 * is ever fetched; other documents only for the named fields.
 */
export function adminDeletionReader(bucketName: string): DeletionReader {
  const bucket = getStorage().bucket(bucketName);
  return {
    async exists(docPath) {
      return (await db().doc(docPath).get()).exists;
    },
    async fields(docPath, names) {
      const snap = await db().doc(docPath).get();
      if (!snap.exists) return undefined;
      return Object.fromEntries(names.map((name) => [name, snap.get(name) as unknown]));
    },
    async count(collectionPath, filters = []) {
      let query: Query = db().collection(collectionPath);
      for (const f of filters) query = query.where(f.field, f.op, f.value);
      return (await query.count().get()).data().count;
    },
    async listDocIds(collectionPath) {
      return (await db().collection(collectionPath).listDocuments()).map((ref) => ref.id);
    },
    async listCollectionIds(docPath) {
      return (await db().doc(docPath).listCollections()).map((col) => col.id);
    },
    async members(companyId: CompanyId): Promise<MemberRole[]> {
      const snap = await jobCompanyCollection(companyId, 'members').select('role', 'status').get();
      return snap.docs.map((doc) => ({
        uid: doc.id,
        role: String(doc.get('role')),
        status: String(doc.get('status')),
      }));
    },
    async mirrorScan(companyId) {
      const users = await db().collection('users').listDocuments();
      let mirrors = 0;
      for (let i = 0; i < users.length; i += SCAN_BATCH) {
        const refs = users
          .slice(i, i + SCAN_BATCH)
          .map((user) => user.collection('memberships').doc(companyId));
        const snaps = await db().getAll(...refs);
        mirrors += snaps.filter((snap) => snap.exists).length;
      }
      return { users: users.length, mirrors };
    },
    async storage(prefix) {
      let files = 0;
      let bytes = 0;
      let pageToken: string | undefined;
      do {
        const [page, next] = await bucket.getFiles({
          prefix,
          autoPaginate: false,
          maxResults: 1000,
          ...(pageToken === undefined ? {} : { pageToken }),
        });
        files += page.length;
        for (const file of page) bytes += Number(file.metadata.size ?? 0);
        pageToken = (next as { pageToken?: string } | null | undefined)?.pageToken;
      } while (pageToken !== undefined);
      return { files, bytes };
    },
  };
}
