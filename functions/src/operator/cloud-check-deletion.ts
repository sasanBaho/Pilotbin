#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

import { companyStoragePrefixes, DELETED_MEMBER_EMAIL, type CompanyId } from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { db } from '../core/admin';
import { withCompanyContext } from '../core/company-context';
import { jobCompanyDoc } from '../core/repo';
import { createMovement } from '../features/items/repo/movement-repo';
import { say } from './cloud-check-common';
import { connectAdmin } from './connect';
import { resolveBucket, runDeleteCompany, type WebApps } from './delete-company';
import { runDeleteUser } from './delete-user';
import { adminDeletionStore, adminUserDeletionStore } from './deletion-store';
import { checkTarget, DELETION_PROJECTS, Refusal } from './guards';
import { adcEmail } from './identity';
import { stripeKeyFromSecretManager, stripeRest } from './stripe-rest';

/**
 * cloud-check-deletion (D-177, CLOUD_DEV_RUNBOOK §66): the deletion tools against `pilotbin-dev`,
 * on throwaway data only.
 *
 *   node scripts/operator/dist/cloud-check-deletion.mjs --project pilotbin-dev
 *
 * Creates three throwaway accounts and two throwaway companies (A and B) that share a member, with
 * documents in every kind of collection and a file under each Storage prefix; deletes A with
 * delete-company's own code (`--apply`, then `--verify`); checks that B, its files and the
 * accounts are untouched; then deletes B's employee with delete-user's own code and checks B
 * kept its manager and the other accounts; then cleans up B and the accounts. Every ID it makes is new and
 * checked unused first; it reads and deletes nothing it didn't make. A's tombstone and operator
 * entry stay (Q15: no personal data). Prints IDs and counts, never a password.
 *
 * Since D-178 slice 5, company A also has a Stripe **sandbox** subscription (the test key is read
 * from Secret Manager with your credentials): deleting A must cancel it and keep the customer
 * without our company ID. The check's own sandbox customer is deleted afterwards.
 */
const PROJECT = 'pilotbin-dev';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** Every document under one reference, by path, hashed: the isolation check. */
async function fingerprint(ref: DocumentReference): Promise<string> {
  const lines: string[] = [];
  const walk = async (doc: DocumentReference) => {
    const snap = await doc.get();
    if (snap.exists) lines.push(`${doc.path} ${JSON.stringify(snap.data())}`);
    for (const col of await doc.listCollections()) {
      for (const child of await col.listDocuments()) await walk(child);
    }
  };
  await walk(ref);
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length !== 2 || argv[0] !== '--project') {
    throw new Refusal(
      `Usage: node scripts/operator/dist/cloud-check-deletion.mjs --project ${PROJECT}`,
    );
  }
  const target = checkTarget(argv[1], process.env, DELETION_PROJECTS);
  if (target.mode !== 'cloud' || target.project !== PROJECT) {
    throw new Refusal(`Refusing: this check only runs against ${PROJECT}.`);
  }
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Refusal('Refusing: run this in an interactive terminal (it asks to confirm).');
  }
  const webApps = JSON.parse(
    readFileSync(new URL('../../../firebase/web-apps.json', import.meta.url), 'utf8'),
  ) as WebApps;
  const bucketName = resolveBucket(target, undefined, webApps);

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const operator = await adcEmail();
  say(`cloud-check-deletion → project ${PROJECT}, bucket ${bucketName}`);
  say(`Running as ${operator}`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    'Type "run" to create throwaway data on pilotbin-dev, delete it with delete-company, and check: ',
  );
  rl.close();
  if (answer.trim() !== 'run') {
    say('Not confirmed. Nothing was created.');
    return 1;
  }

  const auth = getAuth();
  const bucket = getStorage().bucket(bucketName);
  const run = hex(4);
  const A: CompanyId = hex(16);
  const B: CompanyId = hex(16);
  const created: { uids: string[]; companies: CompanyId[]; customers: string[] } = {
    uids: [],
    companies: [],
    customers: [],
  };
  // D-178 slice 5: the sandbox's own test key, from Secret Manager with your credentials.
  const stripe = stripeRest(PROJECT, await stripeKeyFromSecretManager(PROJECT));
  const results: Array<[string, boolean]> = [];
  const check = (label: string, pass: boolean) => {
    results.push([label, pass]);
    say(`  ${pass ? 'ok  ' : 'FAIL'} ${String(results.length)}. ${label}`);
  };

  try {
    // Both IDs unused: no company document, nothing under it, no tombstone.
    for (const cid of [A, B]) {
      const ref = jobCompanyDoc(cid);
      const used =
        (await ref.get()).exists ||
        (await ref.listCollections()).length > 0 ||
        (await db().doc(`deletedCompanies/${cid}`).get()).exists;
      if (used) throw new Refusal('Refusing: a generated company ID is already used. Run again.');
    }
    say(`Run ${run}: company A ${A} (to delete), company B ${B} (to keep).`);

    const account = async (role: string) => {
      const user = await auth.createUser({
        email: `cloud-check-${run}-deletion-${role}@example.com`,
        password: randomBytes(24).toString('base64url'),
        emailVerified: true,
        displayName: `Check ${role}`,
      });
      created.uids.push(user.uid);
      return user;
    };
    const manager = await account('manager');
    const shared = await account('shared');
    const employee = await account('employee');
    const now = new Date();
    await db().doc(`users/${manager.uid}`).set({
      displayName: 'Check manager',
      email: manager.email,
      companiesCreatedCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    await db().doc(`users/${employee.uid}`).set({
      displayName: 'Check employee',
      email: employee.email,
      companiesCreatedCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await db().doc(`users/${shared.uid}`).set({
      displayName: 'Check shared',
      email: shared.email,
      companiesCreatedCount: 1,
      createdAt: now,
      updatedAt: now,
    });

    const firstItem = new Map<CompanyId, string>();
    const seedCompany = async (cid: CompanyId, label: string, creator: string) => {
      created.companies.push(cid);
      const ref = jobCompanyDoc(cid);
      await ref.set({
        name: `Cloud check deletion ${run} ${label}`,
        status: 'active',
        accessMode: 'full',
        createdBy: creator,
        createdAt: now,
        updatedAt: now,
        version: 1,
      });
      const member = async (uid: string, email: string | undefined, role: string) => {
        await ref.collection('members').doc(uid).set({ uid, email, role, status: 'active' });
        await db()
          .doc(`users/${uid}/memberships/${cid}`)
          .set({ companyId: cid, role, status: 'active' });
      };
      await member(creator, creator === manager.uid ? manager.email : shared.email, 'manager');
      if (creator === manager.uid) await member(shared.uid, shared.email, 'employee');
      else await member(employee.uid, employee.email, 'employee');
      await ref.collection('billing').doc('subscription').set({ status: 'trialing' });
      await ref.collection('meta').doc('usage').set({ itemCount: 3 });
      await ref.collection('invites').doc('inv1').set({ status: 'pending' });
      // Items with real auto IDs, and their movements through the one writer of movements
      // (movement-repo's createMovement, D-008), in a context verified from the seeded manager's
      // member document, like any stock change.
      const itemIds = [0, 1, 2].map(() => ref.collection('items').doc().id);
      for (const [i, itemId] of itemIds.entries()) {
        await ref
          .collection('items')
          .doc(itemId)
          .set({ name: `Item ${String(i)}` });
      }
      const context = await withCompanyContext(
        { uid: creator, email: null, emailVerified: true, name: null, authTime: null },
        cid,
        'adjust_stock',
      );
      const at = Timestamp.now();
      await db().runTransaction((tx) => {
        for (const [i, itemId] of itemIds.entries()) {
          createMovement(tx, context, `check_${run}_${String(i)}`, {
            itemId,
            itemName: `Item ${String(i)}`,
            unit: 'each',
            previousQuantity: 5,
            newQuantity: 4,
            delta: -1,
            source: { type: 'manual' },
            mode: 'delta',
            performedBy: creator,
            performedByName: 'Check',
            requestId: randomUUID(),
            usage: { at, used: 1, received: 0, countedLower: 0, countedHigher: 0 },
            createdAt: at,
          });
        }
        return Promise.resolve();
      });
      firstItem.set(cid, itemIds[0] ?? '');
      await ref.collection('purchaseRequests').doc('r1').set({ status: 'pending' });
      await ref.collection('purchaseRequests').doc('r1').collection('history').doc('0001').set({});
      await ref.collection('importJobs').doc('j1').set({ status: 'completed' });
      await ref.collection('importJobs').doc('j1').collection('rows').doc('sheet_0001').set({});
      await ref.collection('auditLog').doc('a1').set({ action: 'company.created' });
      const [files, staging, imports] = companyStoragePrefixes(cid);
      await bucket
        .file(`${files}items/${firstItem.get(cid) ?? ''}/photos/p1/photo.jpg`)
        .save(Buffer.from('jpeg'));
      await bucket.file(`${staging}p2/photo.jpg`).save(Buffer.from('jpeg'));
      await bucket.file(`${imports}j1/source`).save(Buffer.from('csv'));
    };
    await seedCompany(A, 'a', manager.uid);
    await seedCompany(B, 'b', shared.uid);
    say('Seeded both companies (documents in every kind of collection, a file per prefix).');

    // D-178 slice 5: A pays through the Stripe sandbox (Stripe's test card token), so deleting it
    // must cancel the subscription and keep the customer.
    const price = await stripe.call('GET', '/prices?lookup_keys[]=starter_monthly&active=true');
    const priceId = ((price.body['data'] as Array<{ id?: unknown }> | undefined) ?? [])[0]?.id;
    if (typeof priceId !== 'string') {
      throw new Refusal(
        'Refusing: the sandbox has no active starter_monthly price (CLOUD_DEV_RUNBOOK §70 step 3).',
      );
    }
    const customer = await stripe.call('POST', '/customers', {
      name: `cloud-check ${run}`,
      'metadata[companyId]': A,
    });
    const customerId = String(customer.body['id']);
    created.customers.push(customerId);
    const card = await stripe.call('POST', '/payment_methods/pm_card_visa/attach', {
      customer: customerId,
    });
    const subscription = await stripe.call('POST', '/subscriptions', {
      customer: customerId,
      'items[0][price]': priceId,
      default_payment_method: String(card.body['id']),
    });
    const subscriptionId = String(subscription.body['id']);
    check('A has a live Stripe sandbox subscription', subscription.body['status'] === 'active');
    // The webhook finds A through this map, and records A's later events as company_gone.
    await db()
      .doc(`stripeCustomers/${customerId}`)
      .set({ companyId: A, createdAt: Timestamp.now() });
    await jobCompanyDoc(A).collection('billing').doc('subscription').set(
      {
        provider: 'stripe',
        providerCustomerId: customerId,
        providerSubscriptionId: subscriptionId,
      },
      { merge: true },
    );

    const bBefore = await fingerprint(jobCompanyDoc(B));
    const bFiles = async () => {
      let n = 0;
      for (const prefix of companyStoragePrefixes(B))
        n += (await bucket.getFiles({ prefix }))[0].length;
      return n;
    };
    const bFilesBefore = await bFiles();
    const tool = (extra: string[]) =>
      runDeleteCompany(['--project', PROJECT, '--company', A, ...extra], {
        env: process.env,
        isTty: true,
        print: (line) => {
          say(`    | ${line}`);
        },
        prompt: () => Promise.resolve(`delete ${A.slice(0, 8)}`),
        connect: connectAdmin,
        identity: () => Promise.resolve(operator),
        store: adminDeletionStore,
        stripe: () => Promise.resolve(stripe),
        webApps,
        now: () => Date.now(),
        requestId: () => randomUUID(),
      });

    check('the dry run of A exits 0', (await tool(['--reason', 'test_data'])) === 0);
    check(
      '--apply deletes A and exits 0',
      (await tool(['--apply', '--reason', 'test_data'])) === 0,
    );
    check('--verify finds nothing of A and exits 0', (await tool(['--verify'])) === 0);
    const after = await stripe.call('GET', `/subscriptions/${subscriptionId}`);
    check('A’s Stripe subscription is cancelled', after.body['status'] === 'canceled');
    const kept = await stripe.call('GET', `/customers/${customerId}`);
    const metadata = (kept.body['metadata'] ?? {}) as Record<string, unknown>;
    check(
      'A’s Stripe customer is kept (its invoices are tax records), without our company ID',
      kept.status === 200 && kept.body['deleted'] !== true && metadata['companyId'] === undefined,
    );
    check(
      'B’s documents are byte for byte the same',
      (await fingerprint(jobCompanyDoc(B))) === bBefore,
    );
    check('B’s three files are all still there', bFilesBefore === 3 && (await bFiles()) === 3);
    const sharedA = await db().doc(`users/${shared.uid}/memberships/${A}`).get();
    const sharedB = await db().doc(`users/${shared.uid}/memberships/${B}`).get();
    check('the shared member lost A’s mirror and kept B’s', !sharedA.exists && sharedB.exists);
    const accountsKept = (await Promise.all(created.uids.map((uid) => auth.getUser(uid)))).length;
    check('all three accounts are untouched', accountsKept === 3);
    const creator = await db().doc(`users/${manager.uid}`).get();
    check(
      'the creator’s company slot came back (1 → 0, Q8)',
      creator.get('companiesCreatedCount') === 0,
    );
    const tomb = await db().doc(`deletedCompanies/${A}`).get();
    const entries = await db().collection('operatorAuditLog').where('companyId', '==', A).get();
    const noEmails = ![
      JSON.stringify(tomb.data()),
      ...entries.docs.map((d) => JSON.stringify(d.data())),
    ].some((text) => text.includes('@example.com'));
    check(
      'a done tombstone and one operator entry for A, with no email in either',
      tomb.get('status') === 'done' && entries.size === 1 && noEmails,
    );

    // The user half (slice 4): delete B's employee with delete-user's own code.
    const userRequestId = randomUUID();
    const userTool = (extra: string[]) =>
      runDeleteUser(['--project', PROJECT, ...extra], {
        env: process.env,
        isTty: true,
        print: (line) => {
          say(`    | ${line}`);
        },
        prompt: () => Promise.resolve(`delete ${employee.uid.slice(0, 8)}`),
        connect: connectAdmin,
        identity: () => Promise.resolve(operator),
        userStore: () => adminUserDeletionStore(bucketName),
        store: adminDeletionStore,
        stripe: () => Promise.resolve(stripe),
        webApps,
        now: () => Date.now(),
        requestId: () => userRequestId,
      });
    check(
      'delete-user --apply deletes B’s employee and exits 0',
      (await userTool(['--uid', employee.uid, '--apply', '--reason', 'test_data'])) === 0,
    );
    check(
      'delete-user --verify finds nothing of the employee and exits 0',
      (await userTool(['--uid', employee.uid, '--email', employee.email ?? '', '--verify'])) === 0,
    );
    const bEmployee = await jobCompanyDoc(B).collection('members').doc(employee.uid).get();
    const bManager = await jobCompanyDoc(B).collection('members').doc(shared.uid).get();
    check(
      'in B the employee is removed with placeholders; B’s manager is still active',
      bEmployee.get('status') === 'removed' &&
        bEmployee.get('email') === DELETED_MEMBER_EMAIL &&
        bManager.get('status') === 'active',
    );
    const employeeGone = await auth.getUser(employee.uid).then(
      () => false,
      () => true,
    );
    const othersKept = (
      await Promise.all([manager.uid, shared.uid].map((uid) => auth.getUser(uid)))
    ).length;
    check(
      'the employee’s account and profile are gone; the other two accounts are not',
      employeeGone && !(await db().doc(`users/${employee.uid}`).get()).exists && othersKept === 2,
    );
    const userEntries = await db()
      .collection('operatorAuditLog')
      .where('requestId', '==', userRequestId)
      .get();
    const userEntryText = JSON.stringify(userEntries.docs[0]?.data() ?? {});
    check(
      'one operator.user_deleted entry, with neither the uid nor the email',
      userEntries.size === 1 &&
        !userEntryText.includes(employee.uid) &&
        !userEntryText.includes('@example.com'),
    );
  } finally {
    // The check's own cleanup: only what this run made (B, anything of A left, the accounts).
    for (const cid of created.companies) {
      await db().recursiveDelete(jobCompanyDoc(cid));
      for (const prefix of companyStoragePrefixes(cid)) {
        await bucket.deleteFiles({ prefix, force: true });
      }
    }
    for (const uid of created.uids) {
      await db().recursiveDelete(db().doc(`users/${uid}`));
      await auth.deleteUser(uid).catch(() => undefined);
    }
    // The check's own sandbox customer: removed after the check (a real company's is kept).
    for (const customerId of created.customers) {
      await stripe.call('DELETE', `/customers/${customerId}`).catch(() => undefined);
      await db()
        .doc(`stripeCustomers/${customerId}`)
        .delete()
        .catch(() => undefined);
    }
    say(
      `Cleaned up run ${run}: ${String(created.companies.length)} companies, ${String(created.uids.length)} accounts. A's tombstone and operator entry stay (Q15).`,
    );
  }
  const passed = results.filter(([, pass]) => pass).length;
  say(`cloud-check-deletion: ${String(passed)} of ${String(results.length)} checks passed.`);
  return passed === results.length && results.length > 0 ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof Refusal) {
    say(error.message);
  } else {
    const code = (error as { code?: unknown } | null)?.code;
    say(
      `cloud-check-deletion failed${typeof code === 'string' || typeof code === 'number' ? ` (${String(code)})` : ''}.`,
    );
  }
  process.exitCode = 1;
}
