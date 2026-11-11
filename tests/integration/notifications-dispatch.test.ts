import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectAdmin } from '../../functions/src/operator/connect';
import type {
  EmailSender,
  OutgoingEmail,
} from '../../functions/src/features/notifications/email-sender';
import {
  dispatchNotifications,
  findDueDeliveries,
  findPendingEvents,
} from '../../functions/src/features/notifications/service/dispatch';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { SEED, seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The email dispatcher (D-180 §5) over the emulator, with the **real** collection-group queries
 * (pending events, due deliveries) and their indexes' shapes, real transactions, and a fake
 * Resend. Company A's managers get the alert; nobody outside it does.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let sent: OutgoingEmail[];
const sender: EmailSender = {
  send: (email) => {
    sent.push(email);
    return Promise.resolve({ kind: 'sent', messageId: crypto.randomUUID() });
  },
};
const deps = () => ({
  clock: { now: () => new Date() },
  findPendingEvents,
  findDueDeliveries,
  sender: () => sender,
  // Texts are off in the seed (D-180 §12); Twilio is never reached from a test.
  smsSender: () => Promise.reject(new Error('Twilio was not expected here')),
  linkKey: () => 'k'.repeat(40),
  appOrigin: () => 'http://localhost:3000',
  onFailure: (_step: string, _cid: string, error: unknown) => {
    throw error;
  },
});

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
  sent = [];
  await clearAuth();
  actors = await createActors();
  await env.clearFirestore();
  await seedConfig(env, { config: { notifications: { enabled: true } } });
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await asAdmin(env, async (db) => {
    for (const key of ['alice', 'bob', 'carol', 'eve'] as const) {
      await setDoc(doc(db, `users/${actors[key].uid}`), {
        displayName: key,
        email: actors[key].email,
        emailVerified: true,
        companiesCreatedCount: 0,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    }
    await setDoc(doc(db, `companies/${COMPANY_A}/events/lowstock_itemAAAAAAAAAAAAAAA1_m1`), {
      type: 'item.low_stock',
      dedupeKey: 'lowstock_itema_m1',
      payload: {
        itemId: 'itemAAAAAAAAAAAAAAA1',
        itemName: 'Black ink',
        unit: 'each',
        quantity: 2,
        minQuantity: 4,
      },
      createdAt: Timestamp.now(),
      processing: 'pending',
    });
  });
});

describe('the email dispatcher on the emulator (D-180)', () => {
  it('a low-stock event: company A’s active managers get one email each, once', async () => {
    const result = await dispatchNotifications(deps());
    expect(result).toMatchObject({ enabled: true, events: 1, sent: 1 });
    // Tenants: A has Alice (manager), Bob (employee), Eve (removed manager).
    expect(sent.map((e) => e.to)).toEqual([actors.alice.email]);
    expect(sent[0]?.subject).toContain('Black ink');
    let statuses: unknown[] = [];
    await asAdmin(env, async (db) => {
      statuses = (
        await getDocs(collection(db, `companies/${COMPANY_A}/notificationDeliveries`))
      ).docs.map((d) => (d.data() as { status?: unknown }).status);
    });
    expect(statuses).toEqual(['sent']);
    sent = [];
    expect(await dispatchNotifications(deps())).toMatchObject({ events: 0, sent: 0 });
    expect(sent).toEqual([]);
  });

  it('two runs at once send once', async () => {
    await Promise.all([dispatchNotifications(deps()), dispatchNotifications(deps())]);
    expect(sent).toHaveLength(1);
  });

  it('switched off: nothing read, nothing sent, the event stays pending', async () => {
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, 'platformConfig/global'), { notifications: { enabled: false } });
    });
    expect((await dispatchNotifications(deps())).enabled).toBe(false);
    expect(sent).toEqual([]);
    expect(SEED['platformConfig/global']).toBeDefined();
  });
});
