import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The operator's identity comes only from a verified email on the credentials (D-069). */
const adc = vi.hoisted(() => ({ token: vi.fn<() => Promise<{ access_token: string }>>() }));
vi.mock('firebase-admin/app', () => ({
  applicationDefault: () => ({ getAccessToken: adc.token }),
}));

import { Refusal } from './guards';
import { adcEmail } from './identity';

const TOKEN = 'ya29.secret-access-token-value';
const reply = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => {
  adc.token.mockReset();
  adc.token.mockResolvedValue({ access_token: TOKEN });
});

describe('adcEmail', () => {
  it('returns the verified email; the token goes in the POST body, never the URL', async () => {
    const fetchImpl = reply(200, { email: 'owner@example.com', email_verified: 'true' });
    expect(await adcEmail(fetchImpl as unknown as typeof fetch)).toBe('owner@example.com');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/tokeninfo');
    expect(url).not.toContain(TOKEN);
    expect(init.method).toBe('POST');
    expect(init.body as string).toContain(TOKEN);
  });

  it.each([
    ['an unverified email', 200, { email: 'owner@example.com', email_verified: 'false' }],
    ['no email', 200, { email_verified: 'true' }],
    ['a rejected token', 400, { error: 'invalid_token' }],
  ])('refuses %s', async (_label, status, body) => {
    await expect(adcEmail(reply(status, body) as unknown as typeof fetch)).rejects.toThrow(Refusal);
  });

  it('refuses when there are no credentials, without the underlying message', async () => {
    adc.token.mockRejectedValue(new Error(`could not load /Users/x/key.json ${TOKEN}`));
    const error = await adcEmail(reply(200, {}) as unknown as typeof fetch).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).toMatch(/gcloud auth application-default login/);
  });
});
