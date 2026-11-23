import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  DELETED_MEMBER_EMAIL,
  DELETED_MEMBER_NAME,
  memberDocSchema,
  operatorAuditEntryDocSchema,
} from '@pilotbin/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../functions/src/core/admin';
import { betaAllowlistDocId } from '../../functions/src/features/company/service/beta-allowlist-id';
import { waitlistDocId } from '../../functions/src/features/site-forms/service/waitlist-id';
import { connectAdmin } from '../../functions/src/operator/connect';
import {
  runDeleteUser,
  type DeleteUserIo,
  type UserDeletionStore,
} from '../../functions/src/operator/delete-user';
import {
  adminDeletionStore,
  adminUserDeletionStore,
} from '../../functions/src/operator/deletion-store';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  DISPLAY_NAMES,
  seedMember,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * delete-user (D-177 slice 4) against the test emulators, in-process with scripted confirmations:
 * the real per-company transactions, Auth, the site entries, and --delete-sole-companies through
 * the company tool. Every document outside what the person had is the same after as before.
 *
 * Tenants (support/actors): A has Alice (manager), Bob (employee), Eve (removed manager);
 * B has Carol (manager, the only member).
 */
let env: RulesTestEnvironment;
let actors: Actors;
const BUCKET = `${PROJECT_ID}.appspot.com`;
/** The Auth account, through the tool's own store (the tests package has no firebase-admin). */
const account = (uid: string) => adminUserDeletionStore(BUCKET).account({ uid });

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  connectAdmin({ mode: 'emulator', project: PROJECT_ID });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  printed = [];
  await clearAuth();
  actors = await createActors();
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  for (const key of ['alice', 'bob', 'carol'] as const) {
    await db().doc(`users/${actors[key].uid}`).set({
      displayName: DISPLAY_NAMES[key],
      email: actors[key].email,
      companiesCreatedCount: 1,
    });
  }
});

let printed: string[];
function io(userStore?: () => UserDeletionStore): DeleteUserIo {
  return {
    env: {
      FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
    },
    isTty: true,
    print: (line) => printed.push(line),
    prompt: (question) => Promise.resolve(`delete ${/"delete ([^"]+)"/.exec(question)?.[1] ?? ''}`),
    connect: connectAdmin,
    identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
    // Overridden where a company has Stripe IDs (D-178 slice 5).
    stripe: () => Promise.reject(new Error('Stripe was not expected here')),
    userStore: userStore ?? (() => adminUserDeletionStore(BUCKET)),
    store: adminDeletionStore,
    webApps: {},
    now: () => Date.now(),
    requestId: () => crypto.randomUUID(),
  };
}
const apply = (uid: string, ...extra: string[]) => [
  '--project',
  PROJECT_ID,
  '--uid',
  uid,
  '--apply',
  '--reason',
  'user_request',
  ...extra,
];

/** Every document, by path, as JSON. */
async function allDocs(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (cols: Awaited<ReturnType<ReturnType<typeof db>['listCollections']>>) => {
    for (const col of cols) {
      for (const ref of await col.listDocuments()) {
        const snap = await ref.get();
        if (snap.exists) out.set(ref.path, JSON.stringify(snap.data()));
        await walk(await ref.listCollections());
      }
    }
  };
  await walk(await db().listCollections());
  return out;
}
const except = (docs: Map<string, string>, changed: (path: string) => boolean) =>
  JSON.stringify([...docs].filter(([path]) => !changed(path)).sort());

describe('delete-user --apply on the emulator (D-177 slice 4)', () => {
  it('§4.1 one company: removed and scrubbed, invites and site entries gone, then the account and profile', async () => {
    const bob = actors.bob;
    await db()
      .doc(`companies/${COMPANY_A}/invites/inv1`)
      .set({ email: bob.email, status: 'pending' });
    await db().doc(`companies/${COMPANY_A}/meta/usage`).update({ pendingInviteCount: 1 });
    await db()
      .doc(`siteWaitlist/${waitlistDocId(bob.email)}`)
      .set({ email: bob.email });
    await db()
      .doc(`betaAllowlist/${betaAllowlistDocId(bob.email)}`)
      .set({ email: bob.email });
    await db().collection('siteContactMessages').doc('m1').set({ email: bob.email });
    await db().collection('siteContactMessages').doc('m2').set({ email: 'someone@example.com' });
    await db().collection('siteBookingRequests').doc('b1').set({ email: bob.email });
    await db().collection('siteBookingRequests').doc('b2').set({ email: 'someone@example.com' });
    const before = await allDocs();

    expect(await runDeleteUser(apply(bob.uid), io())).toBe(0);

    const member = (await db().doc(`companies/${COMPANY_A}/members/${bob.uid}`).get()).data();
    expect(memberDocSchema.parse(member)).toMatchObject({
      status: 'removed',
      email: DELETED_MEMBER_EMAIL,
      displayName: DELETED_MEMBER_NAME,
      removedBy: 'operator',
    });
    expect((await db().doc(`users/${bob.uid}`).get()).exists).toBe(false);
    expect((await db().doc(`users/${bob.uid}`).listCollections()).length).toBe(0);
    expect(await account(bob.uid)).toBeUndefined();
    expect((await db().doc(`companies/${COMPANY_A}/invites/inv1`).get()).data()).toMatchObject({
      email: DELETED_MEMBER_EMAIL,
      status: 'revoked',
    });
    expect((await db().doc(`companies/${COMPANY_A}/meta/usage`).get()).data()).toMatchObject({
      activeMemberCount: 1,
      pendingInviteCount: 0,
    });
    expect(
      (
        await db()
          .doc(`siteWaitlist/${waitlistDocId(bob.email)}`)
          .get()
      ).exists,
    ).toBe(false);
    expect(
      (
        await db()
          .doc(`betaAllowlist/${betaAllowlistDocId(bob.email)}`)
          .get()
      ).exists,
    ).toBe(false);
    expect((await db().doc('siteContactMessages/m1').get()).exists).toBe(false);
    expect((await db().doc('siteBookingRequests/b1').get()).exists).toBe(false);
    // A's audit log says who was removed, by uid and role only.
    const audits = await db()
      .collection(`companies/${COMPANY_A}/auditLog`)
      .where('action', '==', 'member.removed')
      .get();
    expect(audits.size).toBe(1);
    const audit = auditEntryDocSchema.parse(audits.docs[0]?.data());
    expect(audit).toMatchObject({
      actorType: 'operator',
      targetId: bob.uid,
      metadata: { role: 'employee' },
    });
    expect(JSON.stringify(audit)).not.toContain(bob.email);
    // The operator entry: no uid, no email.
    const [entry] = (await db().collection('operatorAuditLog').get()).docs.map((d) => d.data());
    expect(operatorAuditEntryDocSchema.parse(entry)).toMatchObject({
      action: 'operator.user_deleted',
      companies: [COMPANY_A],
      // siteEntries is waitlist + contact messages + booking requests (deletion-tools.md §5.6,
      // D-203): Bob's waitlist entry, m1 and b1 above; the allowlist is counted on its own.
      counts: { memberships: 1, siteEntries: 3, allowlist: 1 },
    });
    expect(JSON.stringify(entry)).not.toContain(bob.uid);
    expect(JSON.stringify(entry)).not.toContain(bob.email);
    // Nothing else changed: other members, other people's site entries, company B.
    const changed = (path: string) =>
      path.includes(bob.uid) ||
      path.startsWith(`siteWaitlist/`) ||
      path.startsWith('betaAllowlist/') ||
      path === 'siteContactMessages/m1' ||
      path === 'siteBookingRequests/b1' ||
      path === `companies/${COMPANY_A}/invites/inv1` ||
      path === `companies/${COMPANY_A}/meta/usage` ||
      path.startsWith(`companies/${COMPANY_A}/auditLog/`) ||
      path.startsWith('operatorAuditLog/');
    expect(except(await allDocs(), changed)).toBe(except(before, changed));
    expect(await account(actors.alice.uid)).toBeDefined();

    printed = [];
    expect(
      await runDeleteUser(
        ['--project', PROJECT_ID, '--uid', bob.uid, '--email', bob.email, '--verify'],
        io(),
      ),
    ).toBe(0);
  });

  it('§4.2 several companies, with a crash halfway: the same command finishes', async () => {
    const bob = actors.bob;
    await asAdmin(env, async (adminDb) => {
      await seedMember(adminDb, COMPANY_B, bob, DISPLAY_NAMES.bob, 'employee');
    });
    let failures = 1;
    const crashing = () => {
      const real = adminUserDeletionStore(BUCKET);
      return {
        ...real,
        removeMember: (cid: string, uid: string, at: { nowMs: number; requestId: string }) => {
          if (cid === COMPANY_B && failures > 0) {
            failures -= 1;
            return Promise.reject(Object.assign(new Error('injected'), { code: 10 }));
          }
          return real.removeMember(cid, uid, at);
        },
      };
    };
    expect(await runDeleteUser(apply(bob.uid), io(crashing))).toBe(1);
    expect(await account(bob.uid)).toBeDefined();
    printed = [];
    expect(await runDeleteUser(apply(bob.uid), io(crashing))).toBe(0);
    for (const cid of [COMPANY_A, COMPANY_B]) {
      expect((await db().doc(`companies/${cid}/members/${bob.uid}`).get()).data()).toMatchObject({
        status: 'removed',
        email: DELETED_MEMBER_EMAIL,
      });
    }
    // One member.removed per company: the resume found A already done.
    const removed = await db()
      .collection(`companies/${COMPANY_A}/auditLog`)
      .where('action', '==', 'member.removed')
      .get();
    expect(removed.size).toBe(1);
    expect(await account(bob.uid)).toBeUndefined();
  });

  it('§4.3 the last manager with other members: refused, nothing changed', async () => {
    const before = await allDocs();
    expect(await runDeleteUser(apply(actors.alice.uid), io())).toBe(1);
    expect(printed.join('\n')).toContain('the last manager of 1 company with other active members');
    expect([...(await allDocs())].sort()).toEqual([...before].sort());
    expect(await account(actors.alice.uid)).toBeDefined();
  });

  it('§4.3 the only member: refused without the flag; with it, the company is deleted first', async () => {
    const carol = actors.carol;
    expect(await runDeleteUser(apply(carol.uid), io())).toBe(1);
    expect(printed.join('\n')).toContain('add --delete-sole-companies');
    printed = [];
    expect(await runDeleteUser(apply(carol.uid, '--delete-sole-companies'), io())).toBe(0);
    expect((await db().doc(`companies/${COMPANY_B}`).get()).exists).toBe(false);
    expect((await db().doc(`deletedCompanies/${COMPANY_B}`).get()).get('status')).toBe('done');
    expect(await account(carol.uid)).toBeUndefined();
    // Company A, which Carol never belonged to, is untouched.
    expect((await db().doc(`companies/${COMPANY_A}`).get()).get('status')).toBe('active');
    const entries = (await db().collection('operatorAuditLog').get()).docs.map((d) => d.data());
    expect(entries.map((e) => String(e['action'])).sort()).toEqual([
      'operator.company_deleted',
      'operator.user_deleted',
    ]);
    expect(entries.find((e) => e['action'] === 'operator.user_deleted')).toMatchObject({
      companies: [],
      soleCompaniesDeleted: [COMPANY_B],
    });
  });
});
