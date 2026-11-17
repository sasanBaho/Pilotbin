import { applicationDefault } from 'firebase-admin/app';

import { STRIPE_API_VERSION, stripeKeyProblem } from '../features/billing/stripe-version';
import { Refusal, type Target } from './guards';

/**
 * What delete-company does in Stripe (D-178 slice 5): Stripe's REST API over `fetch` (no SDK in
 * the operator bundle), with the project's own key read from Secret Manager by the operator's
 * credentials, never a file. Live keys in pilotbin-prod only, test keys elsewhere (D-199).
 */
export interface OperatorStripe {
  /** Ends the subscription now, no proration, no refund. Already ended or gone is fine. */
  cancelSubscriptionNow(subscriptionId: string): Promise<'canceled' | 'already_ended' | 'missing'>;
  /**
   * Keeps the customer (its invoices are tax records) but clears our company ID from it, so
   * nothing in Stripe points back to a deleted company.
   */
  detachCustomer(customerId: string): Promise<'detached' | 'missing'>;
}

/** Stripe answered something other than success or "no such object". */
export class StripeOperatorError extends Error {
  override readonly name = 'StripeOperatorError';
  constructor(readonly status: number) {
    super(`stripe_${String(status)}`);
  }
}

const API = 'https://api.stripe.com/v1';
const ID = /^(sub|cus)_[A-Za-z0-9_]{1,250}$/;

export function stripeRest(
  project: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
): OperatorStripe & {
  /** For the cloud check only: one call, its status and JSON body. */
  call: (
    method: string,
    path: string,
    form?: Record<string, string>,
  ) => Promise<{ status: number; body: Record<string, unknown> }>;
} {
  const problem = stripeKeyProblem(project, key);
  if (problem !== null) {
    throw new Refusal(
      problem === 'stripe_live_key_refused'
        ? `Refusing: a live Stripe key in ${project}. Live keys are for pilotbin-prod only.`
        : problem === 'stripe_test_key_refused'
          ? `Refusing: a test Stripe key in ${project}, which takes live keys only.`
          : `Refusing: STRIPE_SECRET_KEY in ${project} is not a Stripe key for this project.`,
    );
  }
  const call = async (method: string, path: string, form?: Record<string, string>) => {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        'stripe-version': STRIPE_API_VERSION,
        ...(form === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
      },
      ...(form === undefined ? {} : { body: new URLSearchParams(form).toString() }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, body };
  };
  const checked = (id: string) => {
    if (!ID.test(id)) throw new Refusal('Refusing: not a Stripe ID.');
    return encodeURIComponent(id);
  };
  return {
    call,
    async cancelSubscriptionNow(subscriptionId) {
      const path = `/subscriptions/${checked(subscriptionId)}`;
      const current = await call('GET', path);
      if (current.status === 404) return 'missing';
      if (current.status !== 200) throw new StripeOperatorError(current.status);
      if (
        current.body['status'] === 'canceled' ||
        current.body['status'] === 'incomplete_expired'
      ) {
        return 'already_ended';
      }
      const ended = await call('DELETE', path);
      if (ended.status === 404) return 'missing';
      if (ended.status !== 200) throw new StripeOperatorError(ended.status);
      return 'canceled';
    },
    async detachCustomer(customerId) {
      const res = await call('POST', `/customers/${checked(customerId)}`, {
        'metadata[companyId]': '',
      });
      if (res.status === 404) return 'missing';
      if (res.status !== 200) throw new StripeOperatorError(res.status);
      return 'detached';
    },
  };
}

/**
 * The project's STRIPE_SECRET_KEY, read from Secret Manager with the operator's Application
 * Default Credentials (secretmanager.versions.access on that one secret). Never printed, never
 * written anywhere.
 */
export async function stripeKeyFromSecretManager(
  project: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  let token: string;
  try {
    token = (await applicationDefault().getAccessToken()).access_token;
  } catch {
    throw new Refusal(
      'No Application Default Credentials. Run: gcloud auth application-default login',
    );
  }
  const res = await fetchImpl(
    `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(project)}/secrets/STRIPE_SECRET_KEY/versions/latest:access`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  const body = (await res.json().catch(() => ({}))) as { payload?: { data?: unknown } };
  if (!res.ok || typeof body.payload?.data !== 'string') {
    throw new Refusal(
      `Could not read STRIPE_SECRET_KEY from Secret Manager (${String(res.status)}): your account needs secretmanager.versions.access on it.`,
    );
  }
  return Buffer.from(body.payload.data, 'base64').toString('utf8').trim();
}

/** The bins' Stripe (D-178 slice 5): the project's own key; the emulator has none. */
export async function operatorStripeFor(target: Target): Promise<OperatorStripe> {
  if (target.mode !== 'cloud') {
    throw new Refusal('This company has Stripe IDs, and the emulator has no Stripe.');
  }
  return stripeRest(target.project, await stripeKeyFromSecretManager(target.project));
}
