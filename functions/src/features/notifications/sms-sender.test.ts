import { describe, expect, it } from 'vitest';

import { secretManagerReader } from '../../core/runtime-secrets';
import { readTwilioCredentials } from './sms-config';
import { classifyTwilioResponse, twilioCredentials, twilioSender } from './sms-sender';

/** Twilio over fetch (D-180 §12), always against a fake fetch: nothing is ever texted. */
const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const reply = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('Twilio’s answers (D-180 §12)', () => {
  it('maps each answer to what the caller does', () => {
    expect(classifyTwilioResponse(201, { sid: `SM${'0'.repeat(32)}` })).toEqual({
      kind: 'sent',
      messageId: `SM${'0'.repeat(32)}`,
    });
    expect(classifyTwilioResponse(201, {})).toEqual({ kind: 'unknown' });
    expect(classifyTwilioResponse(400, { code: 21610 })).toEqual({ kind: 'opted_out' });
    expect(classifyTwilioResponse(400, { code: 21211 })).toEqual({ kind: 'rejected' });
    expect(classifyTwilioResponse(401, { code: 20003 })).toEqual({ kind: 'unauthorized' });
    expect(classifyTwilioResponse(429, {})).toEqual({ kind: 'retry' });
    expect(classifyTwilioResponse(503, null)).toEqual({ kind: 'retry' });
  });

  it('posts the form to the account’s Messages endpoint with basic auth', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return reply(201, { sid: `SM${'1'.repeat(32)}` });
    }) as unknown as typeof fetch;
    const sender = twilioSender({ accountSid: SID, authToken: TOKEN }, fetchImpl);
    expect(await sender.send({ to: '+14165550123', from: '+18885550100', body: 'Hi' })).toEqual({
      kind: 'sent',
      messageId: `SM${'1'.repeat(32)}`,
    });
    expect(calls[0]?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
    expect(calls[0]?.init.body).toBe('To=%2B14165550123&From=%2B18885550100&Body=Hi');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe(
      `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`,
    );
  });

  it('a timeout is "unknown", never retried (no idempotency key at Twilio)', async () => {
    const fetchImpl = (() => Promise.reject(new Error('timeout'))) as unknown as typeof fetch;
    const sender = twilioSender({ accountSid: SID, authToken: TOKEN }, fetchImpl);
    expect(await sender.send({ to: '+14165550123', from: '+18885550100', body: 'x' })).toEqual({
      kind: 'unknown',
    });
  });

  it('credentials only in Twilio’s formats', () => {
    expect(twilioCredentials(SID, TOKEN)).toEqual({ accountSid: SID, authToken: TOKEN });
    expect(twilioCredentials(null, TOKEN)).toBeNull();
    expect(twilioCredentials('SK123', TOKEN)).toBeNull();
    expect(twilioCredentials(SID, 'short')).toBeNull();
  });
});

describe('secrets read at run time, not bound at deploy', () => {
  const secretAnswer = (values: Record<string, string>) => {
    const asked: string[] = [];
    const fetchImpl = ((url: string) => {
      const name = /secrets\/([A-Z_]+)\//.exec(url)?.[1] ?? '';
      asked.push(name);
      const value = values[name];
      return value === undefined
        ? reply(404, { error: {} })
        : reply(200, { payload: { data: Buffer.from(value).toString('base64') } });
    }) as unknown as typeof fetch;
    return { asked, fetchImpl };
  };

  it('reads both credentials; a missing one means no texts', async () => {
    const both = secretAnswer({ TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN });
    const reader = secretManagerReader({
      project: 'pilotbin-dev',
      env: {},
      fetchImpl: both.fetchImpl,
      token: () => Promise.resolve('t'),
    });
    expect(await readTwilioCredentials(reader)).toEqual({ accountSid: SID, authToken: TOKEN });
    // Cached for a few minutes: a second read asks nothing.
    await readTwilioCredentials(reader);
    expect(both.asked).toHaveLength(2);

    const one = secretAnswer({ TWILIO_ACCOUNT_SID: SID });
    expect(
      await readTwilioCredentials(
        secretManagerReader({
          project: 'pilotbin-dev',
          env: {},
          fetchImpl: one.fetchImpl,
          token: () => Promise.resolve('t'),
        }),
      ),
    ).toBeNull();
  });

  it('the emulators never read a secret', async () => {
    const any = secretAnswer({ TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN });
    const reader = secretManagerReader({
      project: 'demo-pilotbin',
      env: { FUNCTIONS_EMULATOR: 'true' },
      fetchImpl: any.fetchImpl,
      token: () => Promise.resolve('t'),
    });
    expect(await reader.read('TWILIO_AUTH_TOKEN')).toBeNull();
    expect(any.asked).toEqual([]);
  });
});
