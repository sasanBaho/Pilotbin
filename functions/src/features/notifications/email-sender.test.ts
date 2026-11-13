import { createHmac } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  classifyResponse,
  RESEND_EMAILS_URL,
  resendSender,
  type OutgoingEmail,
} from './email-sender';
import { EMULATOR_NOTIFY_LINK_KEY, validateLinkKey, validateResendKey } from './notify-config';
import { makeUnsubscribeToken, readUnsubscribeToken } from './unsubscribe-token';

const EMAIL: OutgoingEmail = {
  from: 'Pilotbin <alerts@pilotbin.com>',
  replyTo: 'support@pilotbin.com',
  to: 'sam@example.com',
  subject: 'Low stock',
  html: '<p>x</p>',
  text: 'x',
  headers: { 'List-Unsubscribe': '<https://app.pilotbin.com/u/?t=a.b>' },
  tags: [{ name: 'delivery', value: 'email_a_item_x_1' }],
};

describe('Resend over fetch (D-180 §5)', () => {
  it('POSTs the email with our key and the delivery ID as the idempotency key', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 })),
    );
    const result = await resendSender('re_test_0000000000', fetchMock).send(
      EMAIL,
      'email_a_item_x_1',
    );
    expect(result).toEqual({ kind: 'sent', messageId: 'msg_1' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_EMAILS_URL);
    expect(init.headers).toMatchObject({
      authorization: 'Bearer re_test_0000000000',
      'idempotency-key': 'email_a_item_x_1',
    });
    expect(JSON.parse(init.body as string)).toMatchObject({
      to: ['sam@example.com'],
      reply_to: 'support@pilotbin.com',
      headers: { 'List-Unsubscribe': '<https://app.pilotbin.com/u/?t=a.b>' },
      tags: [{ name: 'delivery', value: 'email_a_item_x_1' }],
    });
  });

  it('no tracking options and the body as given (D-182): Resend tracking is per domain, kept off', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 })),
    );
    const html =
      '<a href="https://shop.example.com/p?id=1&amp;s=2">Order from shop.example.com</a>';
    await resendSender('re_test_0000000000', fetchMock).send({ ...EMAIL, html }, 'k');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ['from', 'headers', 'html', 'reply_to', 'subject', 'tags', 'text', 'to'].sort(),
    );
    expect(body['html']).toBe(html);
  });

  it('a network failure or timeout is a retry, never an error', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('timeout')));
    expect(
      await resendSender('re_test_0000000000', failing as unknown as typeof fetch).send(EMAIL, 'k'),
    ).toEqual({
      kind: 'retry',
    });
  });

  it.each([
    [200, { id: 'm' }, 'sent'],
    [200, {}, 'retry'],
    [429, null, 'retry'],
    [500, null, 'retry'],
    [503, null, 'retry'],
    [401, null, 'unauthorized'],
    [403, null, 'unauthorized'],
    [422, null, 'rejected'],
    [400, null, 'rejected'],
  ])('%s → %s', (status, body, kind) => {
    expect(classifyResponse(status, body).kind).toBe(kind);
  });
});

describe('the keys', () => {
  it('a Resend key starts re_; the emulator’s placeholder never does', () => {
    expect(validateResendKey('re_live_abcdefghijk')).toBe('re_live_abcdefghijk');
    expect(() => validateResendKey('emulator-no-resend')).toThrow();
    expect(() => validateResendKey(undefined)).toThrow();
  });

  it('the link key: long enough, and the emulator’s only in the emulator', () => {
    expect(() => validateLinkKey('short', {})).toThrow();
    expect(() => validateLinkKey(EMULATOR_NOTIFY_LINK_KEY, {})).toThrow();
    expect(validateLinkKey(EMULATOR_NOTIFY_LINK_KEY, { FUNCTIONS_EMULATOR: 'true' })).toBe(
      EMULATOR_NOTIFY_LINK_KEY,
    );
  });
});

describe('the unsubscribe token (D-180 §8)', () => {
  const KEY = 'k'.repeat(40);
  const CID = 'a'.repeat(32);

  it('round trip: the person and company, and nothing else in it', () => {
    const token = makeUnsubscribeToken(KEY, 'aliceUid01', CID);
    expect(readUnsubscribeToken(KEY, token)).toEqual({ uid: 'aliceUid01', companyId: CID });
    expect(token).not.toContain('@');
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  });

  it('forged, altered, another key, or malformed: null', () => {
    const token = makeUnsubscribeToken(KEY, 'aliceUid01', CID);
    const [payload, mac] = token.split('.') as [string, string];
    const other = Buffer.from(`v1|bob|${CID}|stock`).toString('base64url');
    expect(readUnsubscribeToken(KEY, `${other}.${mac}`)).toBeNull();
    expect(readUnsubscribeToken('x'.repeat(40), token)).toBeNull();
    expect(readUnsubscribeToken(KEY, `${payload}.${mac.slice(1)}A`)).toBeNull();
    expect(readUnsubscribeToken(KEY, 'nonsense')).toBeNull();
    expect(readUnsubscribeToken(KEY, `${payload}.${mac}.x`)).toBeNull();
    const badCompany = Buffer.from('v1|alice|nope|stock').toString('base64url');
    const signed = createHmac('sha256', KEY).update('v1|alice|nope|stock').digest('base64url');
    expect(readUnsubscribeToken(KEY, `${badCompany}.${signed}`)).toBeNull();
  });
});
