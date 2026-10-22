import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, setDoc, Timestamp, updateDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ACTIVITY_PAGE_SIZE,
  fetchActivityPage,
  fetchInviteEmails,
} from '../../apps/web/features/activity/api/audit-page';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_UNKNOWN,
  createActors,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The Activity page's own query (D-069 task 6), run against the emulator with the real rules:
 * newest first, document-ID tie-break, cursor paging with no repeats or gaps, and one
 * permission-denied for everyone who is not an active manager of the company.
 */
let env: RulesTestEnvironment;
let actors: Actors;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
});

/** The rules-testing context hands out the compat type; the modular calls accept it. */
const as = (who: keyof Actors): Firestore =>
  env
    .authenticatedContext(actors[who].uid, { email_verified: true })
    .firestore() as unknown as Firestore;

const BASE = Date.UTC(2026, 9, 21, 12, 0);
/** IDs that sort differently from the order they are written in. */
const idOf = (n: number) => `e${((n * 7919) % 1000).toString().padStart(3, '0')}n${String(n)}`;

/**
 * 30 entries. Entries 18–29 share one timestamp, so the 25-entry page boundary falls inside a
 * tie: only the document-ID tie-break and a document cursor keep paging exact.
 */
async function seedEntries(): Promise<Array<{ id: string; ms: number }>> {
  const seeded: Array<{ id: string; ms: number }> = [];
  await asAdmin(env, async (db) => {
    for (let n = 0; n < 30; n += 1) {
      const ms = n < 18 ? BASE + (30 - n) * 60_000 : BASE;
      const id = idOf(n);
      seeded.push({ id, ms });
      await setDoc(doc(db, `companies/${COMPANY_A}/auditLog/${id}`), {
        action: 'test.seeded',
        actorType: 'user',
        actorUid: actors.alice.uid,
        actorName: 'Alice Manager',
        summary: `Seeded entry ${String(n)}`,
        metadata: {},
        requestId: '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
        createdAt: Timestamp.fromMillis(ms),
      });
    }
  });
  return seeded;
}

/** Newest first; equal times by document ID, descending. */
const expectedOrder = (seeded: Array<{ id: string; ms: number }>) =>
  [...seeded]
    .sort((a, b) => b.ms - a.ms || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .map((e) => e.id);

describe('paging', () => {
  it('25, then the rest: newest first, ties by document ID, no repeats or gaps', async () => {
    const seeded = await seedEntries();
    const db = as('alice');
    const first = await fetchActivityPage(db, COMPANY_A, null);
    expect(first.entries).toHaveLength(ACTIVITY_PAGE_SIZE);
    expect(first.cursor).not.toBeNull();
    const second = await fetchActivityPage(db, COMPANY_A, first.cursor);
    expect(second.entries).toHaveLength(5);
    expect(second.cursor).toBeNull();
    const ids = [...first.entries, ...second.entries].map((e) => e.id);
    expect(ids).toEqual(expectedOrder(seeded));
    expect(new Set(ids).size).toBe(30);
  });

  it('exactly 25 entries: the first page offers more; the next is empty and ends', async () => {
    const seeded = await seedEntries();
    await asAdmin(env, async (db) => {
      for (const { id } of seeded.slice(25))
        await deleteDoc(doc(db, `companies/${COMPANY_A}/auditLog/${id}`));
    });
    const db = as('alice');
    const first = await fetchActivityPage(db, COMPANY_A, null);
    expect([first.entries.length, first.cursor === null]).toEqual([25, false]);
    const next = await fetchActivityPage(db, COMPANY_A, first.cursor);
    expect([next.entries.length, next.malformed, next.cursor]).toEqual([0, 0, null]);
  });

  it('malformed entries are read in order, counted, and never returned', async () => {
    const seeded = await seedEntries();
    await asAdmin(env, async (db) => {
      for (const { id } of seeded.slice(25)) {
        await updateDoc(doc(db, `companies/${COMPANY_A}/auditLog/${id}`), { action: 'NOT VALID' });
      }
    });
    const db = as('alice');
    const first = await fetchActivityPage(db, COMPANY_A, null);
    const second = await fetchActivityPage(db, COMPANY_A, first.cursor);
    expect(first.entries.length + second.entries.length).toBe(25);
    expect(first.malformed + second.malformed).toBe(5);
    const shown = [...first.entries, ...second.entries].map((e) => e.id);
    for (const { id } of seeded.slice(25)) expect(shown).not.toContain(id);
  });
});

describe('who can read it', () => {
  it.each(['bob', 'carol', 'dave', 'eve', 'mallory'] as const)(
    '%s (not an active manager of A) gets permission-denied',
    async (who) => {
      await seedEntries();
      await expect(fetchActivityPage(as(who), COMPANY_A, null)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    },
  );

  it('a company that does not exist: the same permission-denied, even for a manager', async () => {
    await expect(fetchActivityPage(as('alice'), COMPANY_UNKNOWN, null)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});

describe('invite emails', () => {
  it('a manager reads them; anyone else gets none (the page falls back)', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `companies/${COMPANY_A}/invites/inviteAAAAAAAAAAAAAAA1`), {
        email: 'pat@example.com',
      });
    });
    const ids = ['inviteAAAAAAAAAAAAAAA1', 'goneBBBBBBBBBBBBBBBB2'];
    expect([...(await fetchInviteEmails(as('alice'), COMPANY_A, ids))]).toEqual([
      ['inviteAAAAAAAAAAAAAAA1', 'pat@example.com'],
    ]);
    expect((await fetchInviteEmails(as('bob'), COMPANY_A, ids)).size).toBe(0);
  });
});
