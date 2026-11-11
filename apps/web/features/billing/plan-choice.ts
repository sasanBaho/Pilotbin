import {
  isBillingCurrency,
  isPaidPlanId,
  type BillingCurrency,
  type BillingInterval,
  type PaidPlanId,
} from '@pilotbin/shared';

/**
 * The plan someone picked on the pricing page (D-178 §15): www.pilotbin.com sends them to
 * `/signup/?plan=ultra&billing=yearly&currency=cad`. It's kept in this tab while they sign up
 * and create their company, then the billing page starts from it. Only valid values are kept.
 */
export interface PlanChoice {
  planId: PaidPlanId;
  interval: BillingInterval;
  currency: BillingCurrency;
}

export const PLAN_CHOICE_KEY = 'pilotbin.planChoice';

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** The choice in a sign-up or sign-in link, or null when it has no valid plan. */
export function readPlanChoiceFromQuery(search: URLSearchParams): PlanChoice | null {
  const planId = search.get('plan');
  if (!isPaidPlanId(planId)) return null;
  const billing = search.get('billing');
  const currency = search.get('currency');
  return {
    planId,
    interval: billing === 'monthly' ? 'month' : 'year',
    currency: isBillingCurrency(currency) ? currency : 'usd',
  };
}

export function savePlanChoice(choice: PlanChoice): void {
  try {
    storage()?.setItem(PLAN_CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // Storage blocked: the billing page simply starts from its defaults.
  }
}

export function readPlanChoice(): PlanChoice | null {
  try {
    const raw = storage()?.getItem(PLAN_CHOICE_KEY);
    if (raw === null || raw === undefined) return null;
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      isPaidPlanId(value?.['planId']) &&
      (value['interval'] === 'month' || value['interval'] === 'year') &&
      isBillingCurrency(value['currency'])
    ) {
      return { planId: value['planId'], interval: value['interval'], currency: value['currency'] };
    }
  } catch {
    // Unreadable: ignored.
  }
  return null;
}

/**
 * CAD for a browser set to Canadian English or French (owner, D-178), USD for everyone else. The
 * browser's own languages only: no IP lookup.
 */
export function defaultCurrency(languages: readonly string[]): BillingCurrency {
  return languages.some((l) => /^(en|fr)-CA$/i.test(l)) ? 'cad' : 'usd';
}

export function browserLanguages(): readonly string[] {
  try {
    return navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  } catch {
    return [];
  }
}
