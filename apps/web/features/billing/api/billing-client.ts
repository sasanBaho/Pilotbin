import {
  createCheckoutSessionInputSchema,
  createCheckoutSessionResultSchema,
  createPortalSessionInputSchema,
  createPortalSessionResultSchema,
  getBillingPlansInputSchema,
  getBillingPlansResultSchema,
  type BillingInterval,
  type CompanyId,
  type PaidPlanId,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** The billing callables (D-178). Results are schema-checked: only Stripe's own pages come back. */
export const getBillingPlans = (companyId: CompanyId) =>
  invoke('getBillingPlans', getBillingPlansInputSchema, getBillingPlansResultSchema, {
    companyId,
  });

export const createCheckoutSession = (
  companyId: CompanyId,
  // No currency: the server decides it (automatic currency, D-178 follow-up).
  choice: { planId: PaidPlanId; interval: BillingInterval },
  requestId: string,
) =>
  invoke(
    'createCheckoutSession',
    createCheckoutSessionInputSchema,
    createCheckoutSessionResultSchema,
    { companyId, requestId, ...choice },
  );

/** `change_plan`: the portal opens straight on changing the plan (the page's Change plan). */
export const createPortalSession = (companyId: CompanyId, flow?: 'change_plan') =>
  invoke('createPortalSession', createPortalSessionInputSchema, createPortalSessionResultSchema, {
    companyId,
    ...(flow === undefined ? {} : { flow }),
  });

/** Leaves for Stripe's hosted page (a full page load, never an embed). */
export function goToStripe(url: string): void {
  window.location.assign(url);
}
