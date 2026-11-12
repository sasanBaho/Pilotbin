import { describe, expect, it } from 'vitest';

import {
  billingCurrencyForTimeZone,
  CANADIAN_TIME_ZONES,
  effectiveBillingCurrency,
} from './currency';

describe('automatic currency (D-178 follow-up)', () => {
  it('CAD for every Canadian zone the owner named, USD for anything else', () => {
    for (const zone of [
      'America/Toronto',
      'America/Vancouver',
      'America/Edmonton',
      'America/Winnipeg',
      'America/Halifax',
      'America/St_Johns',
      'America/Regina',
      'America/Moncton',
      'America/Glace_Bay',
      'America/Whitehorse',
      'America/Iqaluit',
      'America/Yellowknife',
    ]) {
      expect(billingCurrencyForTimeZone(zone), zone).toBe('cad');
    }
    for (const zone of ['America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Tokyo']) {
      expect(billingCurrencyForTimeZone(zone), zone).toBe('usd');
    }
    expect(billingCurrencyForTimeZone(null)).toBe('usd');
    expect(billingCurrencyForTimeZone('america/toronto')).toBe('usd');
  });

  it('every Canadian zone is a real zone this runtime knows', () => {
    for (const zone of CANADIAN_TIME_ZONES) {
      expect(() => new Intl.DateTimeFormat('en-CA', { timeZone: zone }), zone).not.toThrow();
    }
  });

  it('a currency Stripe already fixed wins over the time zone', () => {
    expect(effectiveBillingCurrency('usd', 'America/Toronto')).toBe('usd');
    expect(effectiveBillingCurrency(null, 'America/Toronto')).toBe('cad');
  });
});
