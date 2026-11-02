import { z } from 'zod';

/**
 * Money (D-136): a company's currency and unit costs. Every amount is an integer of minor units
 * (cents, pence…): never a float, never rounded. All ten currencies have two decimals in ISO 4217,
 * so one rule fits all of them.
 */
export const CURRENCIES = [
  'USD',
  'CAD',
  'EUR',
  'GBP',
  'AUD',
  'NZD',
  'MXN',
  'INR',
  'CHF',
  'AED',
] as const;
export type Currency = (typeof CURRENCIES)[number];
export const currencySchema = z.enum(CURRENCIES);

/** Missing `settings.currency` means this (D-136): no migration. */
export const DEFAULT_CURRENCY: Currency = 'USD';

/** Each currency by name, as Settings lists them: "Canadian dollar (CAD)" (D-136 §5). */
export const CURRENCY_NAMES: Readonly<Record<Currency, string>> = Object.freeze({
  USD: 'US dollar',
  CAD: 'Canadian dollar',
  EUR: 'Euro',
  GBP: 'British pound',
  AUD: 'Australian dollar',
  NZD: 'New Zealand dollar',
  MXN: 'Mexican peso',
  INR: 'Indian rupee',
  CHF: 'Swiss franc',
  AED: 'UAE dirham',
});

/** "Canadian dollar (CAD)". */
export const currencyLabel = (currency: Currency) => `${CURRENCY_NAMES[currency]} (${currency})`;

/**
 * How amounts are written (D-136 §5): "$12.50" for USD and "CA$12.50" for CAD, so two
 * currencies never share a bare "$".
 */
export const MONEY_LOCALE = 'en-US';

/** Minor digits for every supported currency. */
export const MONEY_DECIMALS = 2;
/** 1,000,000.00, in minor units (D-136 §17 Q5). */
export const UNIT_COST_MAX_MINOR = 100_000_000;

/** A unit cost as stored: whole minor units, 0 to 1,000,000.00. */
export const unitCostMinorSchema = z.number().int().min(0).max(UNIT_COST_MAX_MINOR);

/** The company's currency from its settings: what is stored, else the default. */
export function currencyOf(
  settings: { readonly currency?: Currency | undefined } | null | undefined,
): Currency {
  return settings?.currency ?? DEFAULT_CURRENCY;
}

export type MoneyProblem =
  'empty' | 'not_a_number' | 'too_many_decimals' | 'negative' | 'too_large';

export type ParsedMoney = { ok: true; minor: number } | { ok: false; problem: MoneyProblem };

/**
 * Text as typed (or a spreadsheet cell) to minor units, in the chosen decimal style: `.` reads
 * "1,234.56"; `,` reads "1.234,56". Thousands separators only in that style, in groups of three.
 * At most two decimals: a third is refused, never rounded. Done on the digits, never with floats.
 */
export function parseMoney(text: string, decimal: '.' | ',' = '.'): ParsedMoney {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, problem: 'empty' };
  if (trimmed.startsWith('-')) return { ok: false, problem: 'negative' };
  const thousands = decimal === '.' ? ',' : '.';
  const [whole = '', fraction, ...rest] = trimmed.split(decimal);
  if (rest.length > 0) return { ok: false, problem: 'not_a_number' };
  const grouped = whole.includes(thousands);
  if (grouped && !new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+$`).test(whole)) {
    return { ok: false, problem: 'not_a_number' };
  }
  const digits = grouped ? whole.split(thousands).join('') : whole;
  if (!/^\d+$/.test(digits === '' && fraction !== undefined ? '0' : digits)) {
    return { ok: false, problem: 'not_a_number' };
  }
  if (fraction !== undefined && !/^\d*$/.test(fraction)) {
    return { ok: false, problem: 'not_a_number' };
  }
  if (fraction !== undefined && fraction.length > MONEY_DECIMALS) {
    return { ok: false, problem: 'too_many_decimals' };
  }
  const cents = (fraction ?? '').padEnd(MONEY_DECIMALS, '0');
  // Leading zeros dropped; length checked before Number() so nothing huge is ever converted.
  const units = (digits === '' ? '0' : digits).replace(/^0+(?=\d)/, '');
  if (units.length > String(UNIT_COST_MAX_MINOR / 10 ** MONEY_DECIMALS).length) {
    return { ok: false, problem: 'too_large' };
  }
  const minor = Number(units) * 10 ** MONEY_DECIMALS + Number(cents);
  if (minor > UNIT_COST_MAX_MINOR) return { ok: false, problem: 'too_large' };
  return { ok: true, minor };
}

/**
 * Minor units as the currency shows them: "$12.50", "CA$12.50", "€12.50", "CHF 12.50". The number handed to Intl is the exact value of a whole number of cents
 * divided by 100, so the two decimals printed are exactly the stored ones.
 */
export function formatMoney(minor: number, currency: Currency, locale = MONEY_LOCALE): string {
  if (!Number.isInteger(minor)) throw new RangeError('Money is whole minor units.');
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: MONEY_DECIMALS,
    maximumFractionDigits: MONEY_DECIMALS,
  }).format(minor / 10 ** MONEY_DECIMALS);
}

/** The symbol a money field shows before the amount: "$", "CA$", "€", "CHF". */
export function currencySymbol(currency: Currency): string {
  return (
    new Intl.NumberFormat(MONEY_LOCALE, { style: 'currency', currency })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value ?? currency
  );
}

/**
 * Minor units as a money field starts: "12.50", "1234.00" (a dot, no grouping), the form
 * parseMoney reads back exactly. Integer arithmetic only.
 */
export function moneyInputText(minor: number): string {
  if (!Number.isInteger(minor) || minor < 0) throw new RangeError('Money is whole minor units.');
  const scale = 10 ** MONEY_DECIMALS;
  return `${String(Math.floor(minor / scale))}.${String(minor % scale).padStart(MONEY_DECIMALS, '0')}`;
}
