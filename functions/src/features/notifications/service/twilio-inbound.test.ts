import { fixedClock } from '@pilotbin/shared';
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
import { twilioSignature, verifyTwilioSignature } from '../twilio-signature';
import { handleTwilioInbound, HELP_TEXT } from './twilio-inbound';

/** Texts to our number (D-180 §12, slice S3): STOP, START, HELP, signed by Twilio. */
const TOKEN = 'f'.repeat(32);
const URL_ = 'https://northamerica-northeast2-pilotbin-dev.cloudfunctions.net/twilioInbound';
const PHONE = '+14165550123';
const NOW = new Date('2026-11-10T15:00:00Z');
let token: string | null;
const deps = () => ({ authToken: () => Promise.resolve(token), clock: fixedClock(NOW) });

function request(fields: Record<string, string>, sign = TOKEN, method = 'POST') {
  const params = new URLSearchParams({
    MessageSid: `SM${'0'.repeat(32)}`,
    From: PHONE,
    To: '+18885550100',
    ...fields,
  });
  return {
    method,
    rawBody: Buffer.from(params.toString()),
    signature: twilioSignature(sign, URL_, [...params.entries()]),
  };
}
const optOut = () => store.docs.get(`smsOptOuts/${PHONE}`);

beforeEach(() => {
  store.docs.clear();
  token = TOKEN;
  store.docs.set('platformConfig/global', {
    sms: { fromNumber: '+18885550100', inboundUrl: URL_ },
    updatedAt: Timestamp.fromMillis(0),
  });
});

describe('Twilio’s signature', () => {
  it('matches Twilio’s documented example', () => {
    const params = [
      ['CallSid', 'CA1234567890ABCDE'],
      ['Caller', '+12349013030'],
      ['Digits', '1234'],
      ['From', '+12349013030'],
      ['To', '+18005551212'],
    ] as const;
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
    expect(twilioSignature('12345', url, params)).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
    expect(verifyTwilioSignature('12345', url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(true);
    expect(verifyTwilioSignature('12346', url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
    expect(
      verifyTwilioSignature('12345', `${url}&x=1`, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='),
    ).toBe(false);
    expect(verifyTwilioSignature('12345', url, params, null)).toBe(false);
  });
});

describe('twilioInbound (D-180 §12)', () => {
  it('STOP and its synonyms: the number is recorded as opted out; Twilio answers it itself', async () => {
    for (const word of ['STOP', 'stop please', 'Unsubscribe', 'CANCEL']) {
      store.docs.delete(`smsOptOuts/${PHONE}`);
      const result = await handleTwilioInbound(request({ Body: word }), deps());
      expect(result).toMatchObject({ status: 200, contentType: 'text/xml', outcome: 'opted_out' });
      expect(result.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
      expect(optOut(), word).toMatchObject({ status: 'opted_out' });
    }
  });

  it('START: a fresh opt-in, recorded with its time', async () => {
    await handleTwilioInbound(request({ Body: 'STOP' }), deps());
    expect(await handleTwilioInbound(request({ Body: 'START' }), deps())).toMatchObject({
      outcome: 'opted_in',
    });
    expect(optOut()).toMatchObject({ status: 'opted_in', keyword: 'start' });
    expect((optOut() as { changedAt: Timestamp }).changedAt.toMillis()).toBe(NOW.getTime());
  });

  it('Twilio’s OptOutType wins over the words', async () => {
    await handleTwilioInbound(request({ Body: 'arrête', OptOutType: 'STOP' }), deps());
    expect(optOut()).toMatchObject({ status: 'opted_out', keyword: 'stop' });
  });

  it('HELP: answered with how to manage texts; nothing recorded', async () => {
    const result = await handleTwilioInbound(request({ Body: 'help' }), deps());
    expect(result).toMatchObject({ status: 200, outcome: 'help' });
    expect(result.body).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${HELP_TEXT}</Message></Response>`,
    );
    expect(optOut()).toBeUndefined();
    // Twilio's Advanced Opt-Out answered it already: no second text.
    const handled = await handleTwilioInbound(
      request({ Body: 'HELP', OptOutType: 'HELP' }),
      deps(),
    );
    expect(handled.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });

  it('anything else is ignored: we don’t read replies', async () => {
    expect(await handleTwilioInbound(request({ Body: 'thanks!' }), deps())).toMatchObject({
      status: 200,
      outcome: 'ignored',
    });
    expect(optOut()).toBeUndefined();
  });

  it('refusals: a bad signature 403, not POST 405, too big 413; nothing written', async () => {
    expect(
      (await handleTwilioInbound(request({ Body: 'STOP' }, 'e'.repeat(32)), deps())).status,
    ).toBe(403);
    const tampered = request({ Body: 'START' });
    tampered.rawBody = Buffer.from(tampered.rawBody.toString().replace('START', 'STOP'));
    expect((await handleTwilioInbound(tampered, deps())).status).toBe(403);
    expect(
      (await handleTwilioInbound(request({ Body: 'STOP' }, TOKEN, 'GET'), deps())).status,
    ).toBe(405);
    const big = { ...request({ Body: 'STOP' }), rawBody: Buffer.alloc(70 * 1024) };
    expect((await handleTwilioInbound(big, deps())).status).toBe(413);
    expect(optOut()).toBeUndefined();
  });

  it('not set up (no inbound URL, or no auth token yet): 503, nothing written', async () => {
    token = null;
    expect(await handleTwilioInbound(request({ Body: 'STOP' }), deps())).toMatchObject({
      status: 503,
      outcome: 'not_configured',
    });
    token = TOKEN;
    store.docs.set('platformConfig/global', { updatedAt: Timestamp.fromMillis(0) });
    expect((await handleTwilioInbound(request({ Body: 'STOP' }), deps())).status).toBe(503);
    expect(optOut()).toBeUndefined();
  });

  it('twilioInbound: public, in Toronto, with no secret bound (read at run time)', () => {
    const endpoint = (
      functions.twilioInbound as unknown as {
        __endpoint: {
          httpsTrigger?: { invoker?: string[] };
          region?: string[];
          secretEnvironmentVariables?: Array<{ key: string }>;
        };
      }
    ).__endpoint;
    expect(endpoint.httpsTrigger?.invoker).toEqual(['public']);
    expect(endpoint.region).toEqual(['northamerica-northeast2']);
    expect(endpoint.secretEnvironmentVariables ?? []).toEqual([]);
  });
});
