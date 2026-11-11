import { fixedClock } from '@pilotbin/shared';
import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const processed = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('./stripe-events', () => ({ processStripeEvent: processed.fn }));

import { stripeGateway } from '../stripe-gateway';
import { handleStripeWebhook, MAX_WEBHOOK_BYTES } from './webhook-request';

const SECRET = 'whsec_test0000000000000000000000';
const KEY = 'sk_test_0000000000000000000000';
const signer = new Stripe(KEY);
const payload = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'invoice.paid',
  data: {
    object: { object: 'invoice', parent: { subscription_details: { subscription: 'sub_1' } } },
  },
});
const signed = (body = payload, secret = SECRET, timestamp?: number) =>
  signer.webhooks.generateTestHeaderString({
    payload: body,
    secret,
    ...(timestamp === undefined ? {} : { timestamp }),
  });

const deps = (over: Partial<Parameters<typeof handleStripeWebhook>[1]> = {}) => ({
  webhookSecret: () => SECRET,
  gateway: () => stripeGateway(KEY),
  clock: fixedClock(new Date()),
  ...over,
});
const post = (body: string, signature: string | null) => ({
  method: 'POST',
  rawBody: Buffer.from(body),
  signature,
});

beforeEach(() => {
  processed.fn.mockReset();
  processed.fn.mockResolvedValue({ outcome: 'applied', companyId: 'a'.repeat(32) });
});

describe('the Stripe webhook endpoint (D-178 §8)', () => {
  it('a signed event: verified on the raw bytes, its subscription found, 200', async () => {
    expect(await handleStripeWebhook(post(payload, signed()), deps())).toEqual({
      status: 200,
      body: 'ok',
    });
    expect(processed.fn).toHaveBeenCalledWith(
      { id: 'evt_1', type: 'invoice.paid', subscriptionId: 'sub_1' },
      expect.anything(),
    );
  });

  it.each([
    ['no signature', () => post(payload, null)],
    ['another secret', () => post(payload, signed(payload, 'whsec_other000000000000000000000'))],
    ['a changed body', () => post(payload.replace('sub_1', 'sub_2'), signed())],
    ['re-serialised JSON', () => post(JSON.stringify(JSON.parse(payload), null, 2), signed())],
    [
      'older than 5 minutes',
      () => post(payload, signed(payload, SECRET, Math.floor(Date.now() / 1000) - 600)),
    ],
  ])('%s: 400, nothing processed', async (_label, request) => {
    expect((await handleStripeWebhook(request(), deps())).status).toBe(400);
    expect(processed.fn).not.toHaveBeenCalled();
  });

  it('not POST: 405; too large: 413', async () => {
    expect(
      (await handleStripeWebhook({ method: 'GET', rawBody: undefined, signature: null }, deps()))
        .status,
    ).toBe(405);
    const big = 'x'.repeat(MAX_WEBHOOK_BYTES + 1);
    expect((await handleStripeWebhook(post(big, signed(big)), deps())).status).toBe(413);
  });

  it('the placeholder secret, or a key we refuse: 500, so Stripe keeps retrying', async () => {
    for (const secret of ['whsec_placeholder', undefined]) {
      const result = await handleStripeWebhook(
        post(payload, signed()),
        deps({ webhookSecret: () => secret }),
      );
      expect(result.status).toBe(500);
    }
    const live = await handleStripeWebhook(
      post(payload, signed()),
      deps({
        gateway: () => {
          throw new Error('stripe_live_key_refused');
        },
      }),
    );
    expect(live.status).toBe(500);
    expect(processed.fn).not.toHaveBeenCalled();
  });

  it('a processing failure: 500 (Stripe retries); duplicates and ignored events: 200', async () => {
    processed.fn.mockRejectedValueOnce(new Error('contention'));
    expect((await handleStripeWebhook(post(payload, signed()), deps())).status).toBe(500);
    for (const outcome of ['duplicate', 'ignored', 'company_gone', 'unknown_customer']) {
      processed.fn.mockResolvedValueOnce({ outcome });
      expect((await handleStripeWebhook(post(payload, signed()), deps())).status).toBe(200);
    }
  });
});
