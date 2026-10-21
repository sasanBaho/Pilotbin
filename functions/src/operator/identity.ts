import { applicationDefault } from 'firebase-admin/app';

import { Refusal } from './guards';

/**
 * The verified email of the Application Default Credentials (D-069 decision 6), from Google's
 * tokeninfo endpoint. The access token goes in the POST body, never a URL, and is never printed.
 */
export async function adcEmail(fetchImpl: typeof fetch = fetch): Promise<string> {
  let token: string;
  try {
    token = (await applicationDefault().getAccessToken()).access_token;
  } catch {
    throw new Refusal(
      'No Application Default Credentials. Run: gcloud auth application-default login',
    );
  }
  const res = await fetchImpl('https://oauth2.googleapis.com/tokeninfo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ access_token: token }).toString(),
  });
  const info = (await res.json().catch(() => ({}))) as {
    email?: unknown;
    email_verified?: unknown;
  };
  const verified = info.email_verified === true || info.email_verified === 'true';
  if (!res.ok || typeof info.email !== 'string' || !verified) {
    throw new Refusal(
      'Could not verify who is running this (no verified email in the credentials).',
    );
  }
  return info.email;
}
