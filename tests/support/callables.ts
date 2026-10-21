import { FUNCTIONS_REGION } from '@pilotbin/shared';

import { emulators, PROJECT_ID } from './emulators';

const REGION = FUNCTIONS_REGION;
const BASE = `http://${emulators.functions.host}:${String(emulators.functions.port)}/${PROJECT_ID}/${REGION}`;

export interface CallResult {
  status: number;
  body: {
    result?: unknown;
    /** `details` is only ever sent with RATE_LIMITED (D-066). */
    error?: { status: string; message: string; details?: unknown };
  };
}

/** Calls a callable over the real wire protocol, optionally as a signed-in user. */
export async function call(name: string, data: unknown, idToken?: string): Promise<CallResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken !== undefined) headers['Authorization'] = `Bearer ${idToken}`;
  const res = await fetch(`${BASE}/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  });
  return { status: res.status, body: (await res.json()) as CallResult['body'] };
}
