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

import * as functions from '../../../index';
import { signSvix, verifySvix } from '../svix';
import { readTags } from './resend-events';
import { handleResendWebhook } from './resend-webhook';

const NOW = new Date('2026-11-10T15:00:00Z');
const SECRET = `whsec_${Buffer.from('a-test-signing-key-of-some-length').toString('base64')}`;
const CID: CompanyId = 'a'.repeat(32);
const B: CompanyId = 'b'.repeat(32);
const DELIVERY = 'email_alice_item_itemAAAAAAAAAAAAAAA1_4100';
const ts = (ms: number) => Timestamp.fromMillis(ms);
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const body = (type: string, tags: unknown = { delivery: DELIVERY, company: CID }) =>
  JSON.stringify({ type, created_at: NOW.toISOString(), data: { email_id: 'e1', tags } });
const request = (raw: string, id = 'msg_1', at = nowSeconds) => ({
  method: 'POST',
  rawBody: Buffer.from(raw),
  headers: { id, timestamp: String(at), signature: signSvix(SECRET, id, at, raw) },
});
const deps = { secret: () => SECRET, clock: fixedClock(NOW) };

beforeEach(() => {
  store.docs.clear();
  store.docs.set(`companies/${CID}/notificationDeliveries/${DELIVERY}`, {
    eventId: 'lowstock_1',
    recipientUid: 'alice',
    channel: 'email',
    status: 'sent',
    attempts: 1,
    nextAttemptAt: ts(0),
    createdAt: ts(0),
    expiresAt: ts(NOW.getTime() + 1e9),
  });
  store.docs.set('users/alice', { email: 'alice@example.com', emailVerified: true });
  for (const cid of [CID, B]) {
    store.docs.set(`users/alice/memberships/${cid}`, {
      companyId: cid,
      companyName: 'Co',
      role: 'manager',
      status: 'active',
      joinedAt: ts(0),
    });
  }
});

describe('the Svix signature (D-180 §10)', () => {
  it('ours verifies; another key, a changed body or an old timestamp doesn’t', () => {
    const raw = body('email.bounced');
    const { headers } = request(raw);
    expect(verifySvix(SECRET, headers, Buffer.from(raw), NOW.getTime())).toBe(true);
    const other = `whsec_${Buffer.from('another-key-entirely-here').toString('base64')}`;
    expect(verifySvix(other, headers, Buffer.from(raw), NOW.getTime())).toBe(false);
    expect(verifySvix(SECRET, headers, Buffer.from(`${raw} `), NOW.getTime())).toBe(false);
    expect(verifySvix(SECRET, headers, Buffer.from(raw), NOW.getTime() + 10 * 60_000)).toBe(false);
    expect(
      verifySvix(SECRET, { ...headers, signature: null }, Buffer.from(raw), NOW.getTime()),
    ).toBe(false);
  });

  it('accepts any one of several listed signatures', () => {
    const raw = body('email.bounced');
    const { headers } = request(raw);
    const several = { ...headers, signature: `v1,bm9wZQ== ${headers.signature}` };
    expect(verifySvix(SECRET, several, Buffer.from(raw), NOW.getTime())).toBe(true);
  });
});

describe('resendWebhook (D-180 §10)', () => {
  it('a bounce: the delivery failed, the address marked bouncing, recorded once', async () => {
    expect(await handleResendWebhook(request(body('email.bounced')), deps)).toEqual({
      status: 200,
      body: 'ok',
    });
    expect(store.docs.get(`companies/${CID}/notificationDeliveries/${DELIVERY}`)).toMatchObject({
      status: 'failed',
      errorCode: 'bounced',
    });
    expect(store.docs.get('users/alice')).toMatchObject({ emailStatus: 'bounced' });
    expect(store.docs.get('notificationWebhookEvents/msg_1')).toMatchObject({
      type: 'email.bounced',
      outcome: 'applied',
    });
    const writes = store.committed.length;
    await handleResendWebhook(request(body('email.bounced')), deps);
    expect(store.committed.length).toBe(writes);
  });

  it('a complaint: low-stock emails off in every company the person belongs to', async () => {
    await handleResendWebhook(request(body('email.complained')), deps);
    for (const cid of [CID, B]) {
      expect(store.docs.get(`users/alice/notificationSettings/${cid}`)).toMatchObject({
        email: { stockAlerts: 'off' },
      });
    }
    expect(store.docs.get('users/alice')).toMatchObject({ emailStatus: 'complained' });
  });

  it('tags as a list work too; unknown tags, or other event types, change nothing', async () => {
    expect(readTags({ tags: [{ name: 'delivery', value: 'x' }] })).toEqual({ delivery: 'x' });
    await handleResendWebhook(
      request(body('email.bounced', { delivery: 'nope', company: CID }), 'msg_2'),
      deps,
    );
    expect(store.docs.get('notificationWebhookEvents/msg_2')).toMatchObject({
      outcome: 'unknown_delivery',
    });
    await handleResendWebhook(request(body('email.delivered'), 'msg_3'), deps);
    expect(store.docs.get('notificationWebhookEvents/msg_3')).toMatchObject({ outcome: 'ignored' });
    expect(store.docs.get('users/alice')).not.toHaveProperty('emailStatus');
  });

  it('refusals: bad signature 400, not POST 405, too big 413, no secret 500', async () => {
    const raw = body('email.bounced');
    expect(
      (await handleResendWebhook({ ...request(raw), rawBody: Buffer.from(`${raw}x`) }, deps))
        .status,
    ).toBe(400);
    expect((await handleResendWebhook({ ...request(raw), method: 'GET' }, deps)).status).toBe(405);
    expect((await handleResendWebhook(request('x'.repeat(300 * 1024)), deps)).status).toBe(413);
    expect(
      (await handleResendWebhook(request(raw), { ...deps, secret: () => 'emulator-no-resend' }))
        .status,
    ).toBe(500);
    expect(store.docs.get('users/alice')).not.toHaveProperty('emailStatus');
  });

  it('resendWebhook: public, in Toronto, with only its signing secret', () => {
    const endpoint = (
      functions.resendWebhook as unknown as {
        __endpoint: {
          httpsTrigger?: { invoker?: string[] };
          region?: string[];
          secretEnvironmentVariables?: Array<{ key: string }>;
        };
      }
    ).__endpoint;
    expect(endpoint.httpsTrigger?.invoker).toEqual(['public']);
    expect(endpoint.region).toEqual(['northamerica-northeast2']);
    expect(endpoint.secretEnvironmentVariables?.map((s) => s.key)).toEqual([
      'RESEND_WEBHOOK_SECRET',
    ]);
  });
});
