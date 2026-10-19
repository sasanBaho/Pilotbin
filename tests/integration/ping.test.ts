import { buildPong, FUNCTIONS_REGION, SHARED_CONTRACT_VERSION } from '@pilotbin/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { assertProjectIsDemo, emulators, PROJECT_ID } from '../support/emulators';

const REGION = FUNCTIONS_REGION;
const { host, port } = emulators.functions;
const PING_URL = `http://${host}:${String(port)}/${PROJECT_ID}/${REGION}/ping`;

/** Speaks the callable wire protocol directly: POST {data} → {result} | {error}. */
async function callPing(data: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(PING_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
  return { status: res.status, body: await res.json() };
}

describe('ping callable (functions emulator)', () => {
  beforeAll(() => {
    assertProjectIsDemo();
  });

  it('returns the value computed by packages/shared', async () => {
    const { status, body } = await callPing({ echo: '  hello  ' });
    expect(status).toBe(200);
    expect(body).toEqual({ result: buildPong({ echo: 'hello' }) });
    expect(body).toMatchObject({ result: { sharedVersion: SHARED_CONTRACT_VERSION } });
  });

  it('accepts a call with no data', async () => {
    const { status, body } = await callPing(null);
    expect(status).toBe(200);
    expect(body).toEqual({ result: buildPong({}) });
  });

  it('rejects unknown keys with invalid-argument', async () => {
    const { status, body } = await callPing({ echo: 'hi', role: 'manager' });
    expect(status).toBe(400);
    expect(body).toEqual({ error: { status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' } });
  });
});
