import { describe, expect, it } from 'vitest';

import { companyDocSchema } from '../schemas/documents';
import { itemCostDocSchema, itemCostHistoryDocSchema } from '../schemas/item-costs';
import { employeeSwitches, EMPLOYEE_SWITCH_DEFAULTS } from '../permissions/switches';
import {
  CURRENCIES,
  CURRENCY_NAMES,
  currencyLabel,
  currencyOf,
  currencySymbol,
  DEFAULT_CURRENCY,
  formatMoney,
  moneyInputText,
  parseMoney,
  UNIT_COST_MAX_MINOR,
} from './money';

describe('parseMoney (D-136): whole minor units, never floats, never rounded', () => {
  it.each([
    ['12', '.', 1200],
    ['12.5', '.', 1250],
    ['12.50', '.', 1250],
    ['0.10', '.', 10],
    ['.5', '.', 50],
    ['1,234.56', '.', 123_456],
    ['12,5', ',', 1250],
    ['1.234,56', ',', 123_456],
    ['0', '.', 0],
    ['1,000,000.00', '.', 100_000_000],
    ['  7.05 ', '.', 705],
  ] as const)('%s with "%s" → %d', (text, decimal, minor) => {
    expect(parseMoney(text, decimal)).toEqual({ ok: true, minor });
  });

  it('0.1 + 0.2 never meets a float: 0.30 is exactly 30', () => {
    expect(parseMoney('0.30')).toEqual({ ok: true, minor: 30 });
    expect(parseMoney('1.15')).toEqual({ ok: true, minor: 115 });
  });

  it.each([
    ['', 'empty'],
    ['12.505', 'too_many_decimals'],
    ['-3', 'negative'],
    ['1,000,000.01', 'too_large'],
    ['99999999999999999999', 'too_large'],
    ['12a', 'not_a_number'],
    ['1,23.4', 'not_a_number'],
    ['1.2.3', 'not_a_number'],
  ] as const)('%j is refused: %s', (text, problem) => {
    expect(parseMoney(text)).toEqual({ ok: false, problem });
  });

  it('a decimal comma is read only when chosen', () => {
    expect(parseMoney('12,5', '.')).toEqual({ ok: false, problem: 'not_a_number' });
    expect(parseMoney('1,234.56', ',')).toEqual({ ok: false, problem: 'not_a_number' });
  });
});

describe('formatMoney (D-136)', () => {
  it('every currency shows exactly two decimals', () => {
    for (const currency of CURRENCIES) {
      expect(formatMoney(1250, currency), currency).toMatch(/12[.,]50/);
    }
    expect(formatMoney(1250, 'USD', 'en-US')).toBe('$12.50');
  });

  it('refuses anything but whole minor units', () => {
    expect(() => formatMoney(12.5, 'USD')).toThrow();
  });

  it('USD is "$" and CAD "CA$", so the two never look the same (D-136 §5)', () => {
    expect(formatMoney(1250, 'USD')).toBe('$12.50');
    expect(formatMoney(1250, 'CAD')).toBe('CA$12.50');
    expect(formatMoney(123_456, 'EUR')).toBe('€1,234.56');
    expect(currencySymbol('USD')).toBe('$');
    expect(currencySymbol('CAD')).toBe('CA$');
    expect(currencySymbol('GBP')).toBe('£');
    expect(currencySymbol('CHF')).toBe('CHF');
  });

  it('every currency has a name: "Canadian dollar (CAD)"', () => {
    expect(currencyLabel('CAD')).toBe('Canadian dollar (CAD)');
    for (const currency of CURRENCIES) expect(CURRENCY_NAMES[currency]).not.toBe('');
  });

  it('a field starts from minor units as text parseMoney reads back exactly', () => {
    for (const minor of [0, 5, 30, 115, 1250, 123_456, UNIT_COST_MAX_MINOR]) {
      expect(parseMoney(moneyInputText(minor))).toEqual({ ok: true, minor });
    }
    expect(moneyInputText(1250)).toBe('12.50');
    expect(moneyInputText(5)).toBe('0.05');
    expect(() => moneyInputText(1.5)).toThrow();
  });
});

describe('the company document and the cost documents (D-136)', () => {
  const company = {
    name: 'Acme',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: { seconds: 0, nanoseconds: 0, toMillis: () => 0 },
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: { seconds: 0, nanoseconds: 0, toMillis: () => 0 },
    createdBy: 'alice',
    updatedAt: { seconds: 0, nanoseconds: 0, toMillis: () => 0 },
    version: 1,
  };
  const withSettings = (extra: Record<string, unknown>) =>
    companyDocSchema.safeParse({ ...company, settings: { ...company.settings, ...extra } }).success;

  it('accepts the optional currency and seeItemCosts; refuses anything else', () => {
    expect(companyDocSchema.safeParse(company).success).toBe(true);
    expect(withSettings({ currency: 'CAD' })).toBe(true);
    expect(withSettings({ employees: { seeItemCosts: true } })).toBe(true);
    expect(withSettings({ currency: 'JPY' })).toBe(false);
    expect(withSettings({ employees: { seeItemCosts: 'yes' } })).toBe(false);
  });

  it('missing currency is USD; missing seeItemCosts is off', () => {
    expect(currencyOf({})).toBe(DEFAULT_CURRENCY);
    expect(currencyOf({ currency: 'EUR' })).toBe('EUR');
    expect(EMPLOYEE_SWITCH_DEFAULTS.seeItemCosts).toBe(false);
    expect(employeeSwitches({ employees: {} }).seeItemCosts).toBe(false);
    expect(employeeSwitches({ employees: { seeItemCosts: true } }).seeItemCosts).toBe(true);
  });

  it('a cost document: whole minor units within the cap; strict', () => {
    const ts = { seconds: 0, nanoseconds: 0, toMillis: () => 0 };
    const doc = { unitCostMinor: 1250, updatedAt: ts, updatedBy: 'alice', version: 1 };
    expect(itemCostDocSchema.safeParse(doc).success).toBe(true);
    expect(itemCostDocSchema.safeParse({ ...doc, unitCostMinor: 12.5 }).success).toBe(false);
    expect(
      itemCostDocSchema.safeParse({ ...doc, unitCostMinor: UNIT_COST_MAX_MINOR + 1 }).success,
    ).toBe(false);
    expect(itemCostDocSchema.safeParse({ ...doc, currency: 'USD' }).success).toBe(false);
    const entry = { unitCostMinor: null, currency: 'CAD', at: ts, by: 'alice' };
    expect(itemCostHistoryDocSchema.safeParse(entry).success).toBe(true);
    expect(itemCostHistoryDocSchema.safeParse({ ...entry, note: 'x' }).success).toBe(false);
  });
});
