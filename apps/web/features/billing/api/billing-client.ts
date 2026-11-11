import {
  createCheckoutSessionInputSchema,
  createCheckoutSessionResultSchema,
  createPortalSessionInputSchema,
  createPortalSessionResultSchema,
  getBillingPlansInputSchema,
  getBillingPlansResultSchema,
  type BillingCurrency,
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
  choice: { planId: PaidPlanId; interval: BillingInterval; currency: BillingCurrency },
  requestId: string,
) =>
  invoke(
    'createCheckoutSession',
    createCheckoutSessionInputSchema,
    createCheckoutSessionResultSchema,
    { companyId, requestId, ...choice },
  );

export const createPortalSession = (companyId: CompanyId) =>
  invoke('createPortalSession', createPortalSessionInputSchema, createPortalSessionResultSchema, {
    companyId,
  });

/** Leaves for Stripe's hosted page (a full page load, never an embed). */
export function goToStripe(url: string): void {
  window.location.assign(url);
}
