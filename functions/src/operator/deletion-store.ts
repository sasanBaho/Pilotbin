import {
  companyDeletedOperatorEntrySchema,
  COMPANY_PURGE_EXTRA_PHASES,
  COMPANY_PURGE_PHASES,
  deletedCompanyDocSchema,
  type CompanyId,
} from '@pilotbin/shared';
import { Timestamp, FieldValue, type BulkWriter, type Query } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { db } from '../core/admin';
import { jobCompanyCollection, jobCompanyDoc, type CompanySubcollection } from '../core/repo';
import { planFence, UNENDED_IMPORT_STATUSES } from './company-purge';
import type { DeletionStore, MemberRole } from './delete-company';

/** Lookups per `getAll` call (the mirror scan and the mirrors phase). */
const BATCH = 100;

const SUBCOLLECTIONS: readonly string[] = COMPANY_PURGE_PHASES.filter(
  (phase) => !(COMPANY_PURGE_EXTRA_PHASES as readonly string[]).includes(phase),
);

/** The tombstone's path. Server and operator only (deny-all rule, D-177). */
const tombstonePath = (companyId: CompanyId) => `deletedCompanies/${companyId}`;

/**
 * The deletion tool's store through the Admin SDK (D-177). Reads: member documents with a
 * projection of `role` and `status` only, other documents only for the named fields. Writes: the
 * fence transaction, and the purge's deletes, which run only while the company's tombstone says
 * `purging` (company-purge.ts checks before every phase; design §7.2). **The one place outside
 * the cloud checks' own cleanup that calls `recursiveDelete` or `deleteFiles`** (a source scan
 * test holds it to that).
 */
export function adminDeletionStore(bucketName: string, maxWrites: number): DeletionStore {
  const bucket = getStorage().bucket(bucketName);
  const writer = (): BulkWriter =>
    db().bulkWriter({
      throttling: { initialOpsPerSecond: Math.min(maxWrites, 500), maxOpsPerSecond: maxWrites },
    });

  async function countUnder(companyId: CompanyId, name: string): Promise<number> {
    const col = jobCompanyCollection(companyId, name as CompanySubcollection);
    let total = (await col.count().get()).data().count;
    for (const parent of await col.listDocuments()) {
      for (const child of await parent.listCollections()) {
        total += (await child.count().get()).data().count;
      }
    }
    return total;
  }

  async function filesUnder(prefix: string): Promise<{ files: number; bytes: number }> {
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
  }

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
      for (let i = 0; i < users.length; i += BATCH) {
        const refs = users
          .slice(i, i + BATCH)
          .map((user) => user.collection('memberships').doc(companyId));
        const snaps = await db().getAll(...refs);
        mirrors += snaps.filter((snap) => snap.exists).length;
      }
      return { users: users.length, mirrors };
    },
    storage: filesUnder,

    async fence(input) {
      const cid = input.companyId;
      const companyRef = jobCompanyDoc(cid);
      const tombRef = db().doc(tombstonePath(cid));
      return db().runTransaction(async (tx) => {
        const [company, tomb] = await tx.getAll(companyRef, tombRef);
        const jobs = await tx.get(
          jobCompanyCollection(cid, 'importJobs').where('status', 'in', [
            ...UNENDED_IMPORT_STATUSES,
          ]),
        );
        const createdBy: unknown = company?.exists === true ? company.get('createdBy') : undefined;
        const creator =
          typeof createdBy === 'string' && createdBy !== ''
            ? await tx.get(db().doc(`users/${createdBy}`))
            : undefined;
        const millis = (value: unknown) =>
          value instanceof Timestamp ? value.toMillis() : Number.NEGATIVE_INFINITY;
        const plan = planFence(
          {
            company:
              company?.exists === true
                ? {
                    status: String(company.get('status')),
                    createdBy: typeof createdBy === 'string' ? createdBy : undefined,
                  }
                : undefined,
            tombstone:
              tomb?.exists === true
                ? { status: String(tomb.get('status')), phase: String(tomb.get('phase')) }
                : undefined,
            jobs: jobs.docs.map((doc) => ({
              id: doc.id,
              status: String(doc.get('status')),
              lastMovedMs: Math.max(
                millis(doc.get('progressAt')),
                millis(doc.get('committedAt')),
                millis(doc.get('updatedAt')),
              ),
            })),
            creatorCount:
              creator?.exists === true && typeof creator.get('companiesCreatedCount') === 'number'
                ? (creator.get('companiesCreatedCount') as number)
                : undefined,
          },
          input.nowMs,
        );
        if (plan.kind !== 'fence') return plan;
        const now = Timestamp.fromMillis(input.nowMs);
        tx.update(companyRef, {
          status: 'deletion_pending',
          deletion: { requestedBy: 'operator', requestedAt: now, scheduledFor: now },
          accessMode: 'blocked',
          accessModeUpdatedAt: now,
          updatedAt: now,
          version: FieldValue.increment(1),
        });
        for (const id of plan.cancelJobs) {
          tx.update(jobCompanyCollection(cid, 'importJobs').doc(id), {
            status: 'cancelled',
            cancelledBy: 'operator',
            cancelledAt: now,
            updatedAt: now,
          });
        }
        if (plan.creatorCount !== undefined && creator !== undefined) {
          tx.update(creator.ref, { companiesCreatedCount: plan.creatorCount });
        }
        tx.create(
          tombRef,
          deletedCompanyDocSchema.parse({
            status: 'purging',
            requestedBy: 'operator',
            reasonCode: input.reasonCode,
            requestId: input.requestId,
            deletedAt: now,
            phase: COMPANY_PURGE_PHASES[0],
            counts: {},
            lastProgressAt: now,
          }),
        );
        tx.create(
          db().collection('operatorAuditLog').doc(),
          companyDeletedOperatorEntrySchema.parse({
            action: 'operator.company_deleted',
            companyId: cid,
            operatorEmail: input.operatorEmail,
            reasonCode: input.reasonCode,
            requestId: input.requestId,
            counts: input.counts,
            createdAt: now,
          }),
        );
        return plan;
      });
    },

    async tombstone(companyId) {
      const snap = await db().doc(tombstonePath(companyId)).get();
      return snap.exists
        ? { status: String(snap.get('status')), phase: String(snap.get('phase')) }
        : undefined;
    },
    async deleteMirrors(companyId) {
      const members = await jobCompanyCollection(companyId, 'members').listDocuments();
      const bulk = writer();
      let deleted = 0;
      for (let i = 0; i < members.length; i += BATCH) {
        const refs = members
          .slice(i, i + BATCH)
          .map((member) => db().doc(`users/${member.id}/memberships/${companyId}`));
        for (const snap of await db().getAll(...refs)) {
          if (!snap.exists) continue;
          void bulk.delete(snap.ref);
          deleted += 1;
        }
      }
      await bulk.close();
      return deleted;
    },
    async deleteSubcollection(companyId, name) {
      if (!SUBCOLLECTIONS.includes(name)) throw new Error('not a company subcollection');
      const count = await countUnder(companyId, name);
      const bulk = writer();
      await db().recursiveDelete(
        jobCompanyCollection(companyId, name as CompanySubcollection),
        bulk,
      );
      await bulk.close();
      return count;
    },
    async deleteCompanyDoc(companyId) {
      const ref = jobCompanyDoc(companyId);
      const existed = (await ref.get()).exists;
      if (existed) await ref.delete();
      return existed ? 1 : 0;
    },
    async deleteStorage(prefix) {
      const { files } = await filesUnder(prefix);
      if (files > 0) await bucket.deleteFiles({ prefix, force: true });
      return files;
    },
    async checkpoint(companyId, next) {
      const now = Timestamp.fromMillis(next.nowMs);
      await db()
        .doc(tombstonePath(companyId))
        .update({
          phase: next.phase,
          ...Object.fromEntries(
            Object.entries(next.counts).map(([phase, n]) => [`counts.${phase}`, n]),
          ),
          lastProgressAt: now,
          ...(next.done ? { status: 'done', finishedAt: now } : {}),
        });
    },
  };
}
