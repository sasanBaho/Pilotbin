import {
  companyDeletedOperatorEntrySchema,
  DELETED_MEMBER_EMAIL,
  DELETED_MEMBER_NAME,
  userDeletedOperatorEntrySchema,
  COMPANY_PURGE_EXTRA_PHASES,
  COMPANY_PURGE_PHASES,
  deletedCompanyDocSchema,
  COMPANY_STATUSES,
  coveredCopy,
  isCompanyId,
  PREMIUM_PLAN_ID,
  resolveCompanyAccess,
  subscriptionDocSchema,
  type CompanyId,
  type CompanyStatus,
  type SubscriptionDoc,
} from '@pilotbin/shared';
import { Timestamp, FieldValue, type BulkWriter, type Query } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';

import { db } from '../core/admin';
import { writeJobAudit } from '../core/audit';
import {
  jobCompanyCollection,
  jobCompanyDoc,
  jobCompanyIds,
  type CompanySubcollection,
} from '../core/repo';
import { accessInputOf, coveredCopyUpdate } from '../features/billing/service/covered-copy';
import { betaAllowlistDocId } from '../features/company/service/beta-allowlist-id';
import { waitlistDocId } from '../features/site-forms/service/waitlist-id';
import { planFence, UNENDED_IMPORT_STATUSES } from './company-purge';
import type { DeletionReader, DeletionStore, MemberRole } from './delete-company';
import type { AuthAccount, UserDeletionStore } from './delete-user';

/** Lookups per `getAll` call (the mirror scan and the mirrors phase). */
const BATCH = 100;

const SUBCOLLECTIONS: readonly string[] = COMPANY_PURGE_PHASES.filter(
  (phase) => !(COMPANY_PURGE_EXTRA_PHASES as readonly string[]).includes(phase),
);

/** A stored company status, or `active` when it isn't one we know (D-200's read-only copy). */
const companyStatusOf = (value: unknown): CompanyStatus =>
  COMPANY_STATUSES.find((status) => status === value) ?? 'active';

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
        const [company, tomb, subscription] = await tx.getAll(
          companyRef,
          tombRef,
          jobCompanyCollection(cid, 'billing').doc('subscription'),
        );
        // D-200: the Premium links, read before any write. A covered company leaves its sponsor
        // (its place is free); a sponsor's covered companies become read-only, data kept.
        const sub = subscriptionDocSchema.safeParse(subscription?.data());
        const ownSub: SubscriptionDoc | undefined = sub.success ? sub.data : undefined;
        const sponsorId = ownSub?.coveredBy?.companyId;
        const sponsorSnap =
          sponsorId !== undefined && isCompanyId(sponsorId)
            ? await tx.get(jobCompanyCollection(sponsorId, 'billing').doc('subscription'))
            : undefined;
        const coveredIds = (ownSub?.covers ?? []).map((c) => c.companyId).filter(isCompanyId);
        const coveredSnaps =
          coveredIds.length === 0
            ? []
            : await tx.getAll(
                ...coveredIds.flatMap((id) => [
                  jobCompanyDoc(id),
                  jobCompanyCollection(id, 'billing').doc('subscription'),
                ]),
              );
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
        const sponsorSub = subscriptionDocSchema.safeParse(sponsorSnap?.data());
        if (sponsorSnap !== undefined && sponsorSub.success) {
          tx.update(sponsorSnap.ref, {
            covers: (sponsorSub.data.covers ?? []).filter((c) => c.companyId !== cid),
            updatedAt: now,
            version: sponsorSub.data.version + 1,
          });
        }
        coveredIds.forEach((id, i) => {
          const coveredCompany = coveredSnaps[i * 2];
          const coveredSubSnap = coveredSnaps[i * 2 + 1];
          const coveredSub = subscriptionDocSchema.safeParse(coveredSubSnap?.data());
          if (coveredCompany?.exists !== true || coveredSubSnap === undefined) return;
          if (!coveredSub.success) return;
          if (coveredSub.data.coveredBy?.companyId !== cid) return;
          const copy = coveredCopy(
            {
              status: 'canceled',
              planId: PREMIUM_PLAN_ID,
              planInterval: null,
              currency: null,
              currentPeriodStartMs: null,
              currentPeriodEndMs: input.nowMs,
              cancelAtPeriodEnd: false,
              canceledAtMs: input.nowMs,
              graceEndsAtMs: null,
              lastPaymentFailureAtMs: null,
            },
            input.nowMs,
          );
          tx.update(
            coveredSubSnap.ref,
            coveredCopyUpdate(copy, coveredSub.data, coveredSub.data.coveredBy, input.nowMs),
          );
          const access = resolveCompanyAccess(
            companyStatusOf(coveredCompany.get('status')),
            accessInputOf(copy, {
              status: coveredSub.data.status,
              trialEndsAtMs: coveredSub.data.trialEndsAt.toMillis(),
            }),
            input.nowMs,
          );
          tx.update(coveredCompany.ref, { accessMode: access.mode, accessModeUpdatedAt: now });
        });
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

const isNotFound = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'auth/user-not-found';

/**
 * The user deletion's store (D-177 slice 4): the company store's reads, Auth, and the per-company
 * transactions of design §4.1. Member and invite emails are read only to compare them; nothing
 * here prints.
 */
export function adminUserDeletionStore(bucketName: string): UserDeletionStore {
  const reader: DeletionReader = adminDeletionStore(bucketName, 500);
  const auth = getAuth();
  const toAccount = (user: {
    uid: string;
    email?: string | undefined;
    providerData: ReadonlyArray<{ providerId: string }>;
  }): AuthAccount => ({
    uid: user.uid,
    email: user.email === undefined ? undefined : user.email.toLowerCase(),
    providers: user.providerData.map((p) => p.providerId),
  });
  return {
    ...reader,

    async account(lookup) {
      try {
        const user =
          'uid' in lookup
            ? await auth.getUser(lookup.uid)
            : await auth.getUserByEmail(lookup.email);
        return toAccount(user);
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    companyIds: () => jobCompanyIds(),
    async membership(companyId, uid) {
      const snap = await jobCompanyCollection(companyId, 'members').doc(uid).get();
      if (!snap.exists) return undefined;
      return {
        role: String(snap.get('role')),
        status: String(snap.get('status')),
        scrubbed:
          snap.get('email') === DELETED_MEMBER_EMAIL &&
          snap.get('displayName') === DELETED_MEMBER_NAME,
      };
    },
    async invitesTo(companyId, email) {
      const snap = await jobCompanyCollection(companyId, 'invites')
        .where('email', '==', email)
        .get();
      return {
        total: snap.size,
        pending: snap.docs.filter((d) => d.get('status') === 'pending').length,
      };
    },
    async siteEntries(email) {
      const [waitlist, allowlist, contact, booking] = await Promise.all([
        db()
          .doc(`siteWaitlist/${waitlistDocId(email)}`)
          .get(),
        db()
          .doc(`betaAllowlist/${betaAllowlistDocId(email)}`)
          .get(),
        db().collection('siteContactMessages').where('email', '==', email).count().get(),
        db().collection('siteBookingRequests').where('email', '==', email).count().get(),
      ]);
      return {
        waitlist: waitlist.exists ? 1 : 0,
        contact: contact.data().count,
        booking: booking.data().count,
        allowlist: allowlist.exists ? 1 : 0,
      };
    },

    async removeMember(companyId, uid, at) {
      const memberRef = jobCompanyCollection(companyId, 'members').doc(uid);
      const mirrorRef = db().doc(`users/${uid}/memberships/${companyId}`);
      const usageRef = jobCompanyCollection(companyId, 'meta').doc('usage');
      return db().runTransaction(async (tx) => {
        const [member, mirror, usage] = await tx.getAll(memberRef, mirrorRef, usageRef);
        if (member?.exists !== true) {
          if (mirror?.exists === true) tx.delete(mirrorRef);
          return mirror?.exists === true ? 'scrubbed' : 'unchanged';
        }
        const active = member.get('status') === 'active';
        const role = String(member.get('role'));
        if (active && role === 'manager') {
          const managers = await tx.get(
            jobCompanyCollection(companyId, 'members')
              .where('status', '==', 'active')
              .where('role', '==', 'manager'),
          );
          if (managers.size <= 1) return 'last_manager';
        }
        const scrubbed =
          member.get('email') === DELETED_MEMBER_EMAIL &&
          member.get('displayName') === DELETED_MEMBER_NAME;
        if (!active && scrubbed && mirror?.exists !== true) return 'unchanged';
        const now = Timestamp.fromMillis(at.nowMs);
        tx.update(memberRef, {
          status: 'removed',
          email: DELETED_MEMBER_EMAIL,
          displayName: DELETED_MEMBER_NAME,
          ...(active ? { removedAt: now, removedBy: 'operator' } : {}),
        });
        if (mirror?.exists === true) tx.delete(mirrorRef);
        if (active) {
          const count: unknown =
            usage?.exists === true ? usage.get('activeMemberCount') : undefined;
          if (typeof count === 'number') {
            tx.update(usageRef, { activeMemberCount: Math.max(0, count - 1) });
          }
          writeJobAudit(tx, companyId, 'operator', {
            action: 'member.removed',
            summary: 'Removed a member (account deleted)',
            targetType: 'member',
            targetId: uid,
            metadata: { role },
            requestId: at.requestId,
          });
        }
        return active ? 'removed' : 'scrubbed';
      });
    },
    async scrubInvites(companyId, email, nowMs) {
      const query = jobCompanyCollection(companyId, 'invites').where('email', '==', email);
      const usageRef = jobCompanyCollection(companyId, 'meta').doc('usage');
      return db().runTransaction(async (tx) => {
        const [found, usage] = [await tx.get(query), await tx.get(usageRef)];
        const now = Timestamp.fromMillis(nowMs);
        let pending = 0;
        for (const invite of found.docs) {
          const isPending = invite.get('status') === 'pending';
          if (isPending) pending += 1;
          tx.update(invite.ref, {
            email: DELETED_MEMBER_EMAIL,
            ...(isPending ? { status: 'revoked', revokedBy: 'operator', revokedAt: now } : {}),
          });
        }
        const count: unknown = usage.exists ? usage.get('pendingInviteCount') : undefined;
        if (pending > 0 && typeof count === 'number') {
          tx.update(usageRef, { pendingInviteCount: Math.max(0, count - pending) });
        }
        return found.size;
      });
    },
    async deleteSiteEntries(email) {
      const waitlistRef = db().doc(`siteWaitlist/${waitlistDocId(email)}`);
      const allowlistRef = db().doc(`betaAllowlist/${betaAllowlistDocId(email)}`);
      const messages = db().collection('siteContactMessages').where('email', '==', email);
      const bookings = db().collection('siteBookingRequests').where('email', '==', email);
      return db().runTransaction(async (tx) => {
        const [waitlist, allowlist] = await tx.getAll(waitlistRef, allowlistRef);
        const contact = await tx.get(messages);
        const booking = await tx.get(bookings);
        if (waitlist?.exists === true) tx.delete(waitlistRef);
        if (allowlist?.exists === true) tx.delete(allowlistRef);
        for (const doc of [...contact.docs, ...booking.docs]) tx.delete(doc.ref);
        return {
          waitlist: waitlist?.exists === true ? 1 : 0,
          contact: contact.size,
          booking: booking.size,
          allowlist: allowlist?.exists === true ? 1 : 0,
        };
      });
    },
    async writeUserDeletedEntry(entry) {
      const { nowMs, ...rest } = entry;
      await db()
        .collection('operatorAuditLog')
        .doc()
        .create(
          userDeletedOperatorEntrySchema.parse({
            action: 'operator.user_deleted',
            ...rest,
            createdAt: Timestamp.fromMillis(nowMs),
          }),
        );
    },
    async deleteAccount(uid) {
      try {
        await auth.deleteUser(uid);
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    },
    async deleteProfile(uid) {
      const ref = db().doc(`users/${uid}`);
      let count = (await ref.get()).exists ? 1 : 0;
      for (const col of await ref.listCollections())
        count += (await col.count().get()).data().count;
      await db().recursiveDelete(ref);
      return count;
    },
  };
}
