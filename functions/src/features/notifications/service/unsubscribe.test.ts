import { readFileSync } from 'node:fs';

import { fixedClock, type CompanyId } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { AppError } from '../../../core/errors';
import { makeUnsubscribeToken } from '../unsubscribe-token';
import { unsubscribeEmail } from './unsubscribe';

const CID: CompanyId = 'a'.repeat(32);
const KEY = 'k'.repeat(40);
const deps = { clock: fixedClock(new Date('2026-11-10T15:00:00Z')), linkKey: () => KEY };
const SEED = JSON.parse(
  readFileSync(new URL('../../../../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;
const settings = () => store.docs.get(`users/alice/notificationSettings/${CID}`);
const audits = () => [...store.docs.keys()].filter((p) => p.includes('/auditLog/'));

beforeEach(() => {
  store.docs.clear();
  store.docs.set('platformConfig/global', {
    ...SEED['platformConfig/global'],
    updatedAt: Timestamp.fromMillis(0),
    updatedBy: 'seed',
  });
  store.docs.set(`companies/${CID}`, { name: 'Bakery Co' });
});

describe('unsubscribeEmail (D-180 §8)', () => {
  it('turns that person’s low-stock emails for that company off, and the audit log says so', async () => {
    expect(await unsubscribeEmail(makeUnsubscribeToken(KEY, 'alice', CID), deps)).toEqual({
      done: true,
    });
    expect(settings()).toMatchObject({ email: { stockAlerts: 'off' }, version: 1 });
    expect(store.docs.get(audits()[0] ?? '')).toMatchObject({
      action: 'notifications.unsubscribed',
      actorType: 'system',
      targetId: 'alice',
    });
  });

  it('a second press: the same answer, nothing written again', async () => {
    const token = makeUnsubscribeToken(KEY, 'alice', CID);
    await unsubscribeEmail(token, deps);
    const writes = store.committed.length;
    expect(await unsubscribeEmail(token, deps)).toEqual({ done: true });
    expect(store.committed.length).toBe(writes);
  });

  it('turned back on before: the version moves on', async () => {
    store.docs.set(`users/alice/notificationSettings/${CID}`, {
      email: { stockAlerts: 'immediate' },
      updatedAt: Timestamp.fromMillis(0),
      version: 3,
    });
    await unsubscribeEmail(makeUnsubscribeToken(KEY, 'alice', CID), deps);
    expect(settings()).toMatchObject({ email: { stockAlerts: 'off' }, version: 4 });
  });

  it('a forged or altered token: INVALID_INPUT, nothing written', async () => {
    const forged = makeUnsubscribeToken('x'.repeat(40), 'alice', CID);
    await expect(unsubscribeEmail(forged, deps)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(unsubscribeEmail('abc.def', deps)).rejects.toBeInstanceOf(AppError);
    expect(settings()).toBeUndefined();
  });

  it('a deleted company: still off for the person, no audit entry', async () => {
    store.docs.delete(`companies/${CID}`);
    await unsubscribeEmail(makeUnsubscribeToken(KEY, 'alice', CID), deps);
    expect(settings()).toMatchObject({ email: { stockAlerts: 'off' } });
    expect(audits()).toEqual([]);
  });
});
