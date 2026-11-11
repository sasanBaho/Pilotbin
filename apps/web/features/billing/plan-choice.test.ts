import { beforeEach, describe, expect, it } from 'vitest';

import {
  defaultCurrency,
  PLAN_CHOICE_KEY,
  readPlanChoice,
  readPlanChoiceFromQuery,
  savePlanChoice,
} from './plan-choice';

beforeEach(() => {
  sessionStorage.clear();
});

describe('the plan picked on the pricing page (D-178 §15)', () => {
  it('reads the sign-up link’s plan, period and currency', () => {
    expect(
      readPlanChoiceFromQuery(new URLSearchParams('plan=ultra&billing=monthly&currency=cad')),
    ).toEqual({
      planId: 'ultra',
      interval: 'month',
      currency: 'cad',
    });
    expect(readPlanChoiceFromQuery(new URLSearchParams('plan=premium'))).toEqual({
      planId: 'premium',
      interval: 'year',
      currency: 'usd',
    });
  });

  it('no valid plan, no choice; odd values fall back', () => {
    expect(readPlanChoiceFromQuery(new URLSearchParams(''))).toBeNull();
    expect(readPlanChoiceFromQuery(new URLSearchParams('plan=trial'))).toBeNull();
    expect(
      readPlanChoiceFromQuery(new URLSearchParams('plan=starter&currency=eur'))?.currency,
    ).toBe('usd');
  });

  it('kept in this tab, and read back only when valid', () => {
    savePlanChoice({ planId: 'starter', interval: 'month', currency: 'cad' });
    expect(readPlanChoice()).toEqual({ planId: 'starter', interval: 'month', currency: 'cad' });
    sessionStorage.setItem(
      PLAN_CHOICE_KEY,
      JSON.stringify({ planId: 'gold', interval: 'month', currency: 'cad' }),
    );
    expect(readPlanChoice()).toBeNull();
    sessionStorage.setItem(PLAN_CHOICE_KEY, '{');
    expect(readPlanChoice()).toBeNull();
  });

  it('CAD for Canadian English or French browsers, USD for the rest', () => {
    expect(defaultCurrency(['en-CA'])).toBe('cad');
    expect(defaultCurrency(['fr-ca', 'en'])).toBe('cad');
    expect(defaultCurrency(['en-US'])).toBe('usd');
  });
});
