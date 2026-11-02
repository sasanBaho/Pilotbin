import { describe, expect, it } from 'vitest';

import {
  cellText,
  decimalStyleOf,
  parseImportDate,
  parseImportMoney,
  parseImportNumber,
  parseYesNo,
} from './cells';

describe('parseImportNumber: both decimal styles, nothing rounded (§6)', () => {
  it.each([
    ['12', '.', 12, 0],
    ['12.5', '.', 12.5, 1],
    ['2.50', '.', 2.5, 1],
    ['1,234.5', '.', 1234.5, 1],
    ['1,234,567', '.', 1_234_567, 0],
    ['-3', '.', -3, 0],
    ['.5', '.', 0.5, 1],
    ['12,5', ',', 12.5, 1],
    ['1.234,5', ',', 1234.5, 1],
    ['1.234.567', ',', 1_234_567, 0],
    ['0,125', ',', 0.125, 3],
    [' 7 ', '.', 7, 0],
  ] as const)('%j with "%s" is %d (%d decimals)', (text, decimal, value, decimals) => {
    expect(parseImportNumber(text, decimal)).toEqual({ ok: true, value, decimals });
  });

  it.each([
    ['12,5', '.'],
    ['1,234.5', ','],
    ['1,23', '.'],
    ['1.2.3', '.'],
    ['12a', '.'],
    ['', '.'],
    ['-', '.'],
    ['1 234', '.'],
  ] as const)(
    '%j with "%s" is not a number: thousands only in the chosen style',
    (text, decimal) => {
      expect(parseImportNumber(text, decimal)).toEqual({ ok: false });
    },
  );

  it('decimals are counted from what was typed, so 2.0000001 is not "2"', () => {
    expect(parseImportNumber('2.0000001', '.')).toEqual({
      ok: true,
      value: 2.0000001,
      decimals: 7,
    });
  });

  it('xlsx numbers read as Excel shows them (15 digits), with no separator question', () => {
    expect(parseImportNumber(0.1 + 0.2, ',')).toEqual({ ok: true, value: 0.3, decimals: 1 });
    expect(parseImportNumber(1234.5, ',')).toEqual({ ok: true, value: 1234.5, decimals: 1 });
    expect(parseImportNumber(1e-7, '.')).toEqual({ ok: true, value: 1e-7, decimals: 7 });
    expect(parseImportNumber(Number.NaN, '.')).toEqual({ ok: false });
    expect(parseImportNumber(true, '.')).toEqual({ ok: false });
  });
});

describe('parseImportMoney (D-136): whole minor units, never floats', () => {
  it('in the chosen style; an xlsx number in plain digits', () => {
    expect(parseImportMoney('12,50', ',')).toEqual({ ok: true, minor: 1250 });
    expect(parseImportMoney('1.234,56', ',')).toEqual({ ok: true, minor: 123_456 });
    expect(parseImportMoney('1,234.56', '.')).toEqual({ ok: true, minor: 123_456 });
    expect(parseImportMoney(1.15, '.')).toEqual({ ok: true, minor: 115 });
    expect(parseImportMoney(0.29, ',')).toEqual({ ok: true, minor: 29 });
    expect(parseImportMoney(0.1 + 0.2, '.')).toEqual({ ok: true, minor: 30 });
  });

  it('a third decimal, a negative or more than 1,000,000.00 is refused, never rounded', () => {
    expect(parseImportMoney('12.505', '.')).toEqual({ ok: false, problem: 'too_many_decimals' });
    expect(parseImportMoney(12.505, '.')).toEqual({ ok: false, problem: 'too_many_decimals' });
    expect(parseImportMoney('-1', '.')).toEqual({ ok: false, problem: 'negative' });
    expect(parseImportMoney('1000000.01', '.')).toEqual({ ok: false, problem: 'too_large' });
    expect(parseImportMoney(true, '.')).toEqual({ ok: false, problem: 'not_a_number' });
  });
});

describe('dates and yes/no (§5.1)', () => {
  it('an xlsx date cell or YYYY-MM-DD, as that day’s UTC midnight; a day that doesn’t exist is not a date', () => {
    expect(parseImportDate({ date: '2026-11-01' })).toEqual({ date: Date.UTC(2026, 10, 1) });
    expect(parseImportDate('2026-11-01')).toEqual({ date: Date.UTC(2026, 10, 1) });
    expect(parseImportDate('2026-02-30')).toBeUndefined();
    expect(parseImportDate('01/11/2026')).toBeUndefined();
    expect(parseImportDate(46000)).toBeUndefined();
  });

  it.each([
    ['yes', true],
    ['Y', true],
    ['TRUE', true],
    ['1', true],
    [1, true],
    [true, true],
    ['no', false],
    ['n', false],
    ['False', false],
    [0, false],
    [false, false],
  ] as const)('%j is %s', (cell, value) => {
    expect(parseYesNo(cell)).toBe(value);
  });

  it('anything else is neither', () => {
    expect(parseYesNo('maybe')).toBeUndefined();
    expect(parseYesNo(2)).toBeUndefined();
  });
});

describe('decimalStyleOf: ask only when a value reads both ways (§6)', () => {
  it('"1,500" or "1.500": ask, with that value, nothing chosen', () => {
    expect(decimalStyleOf(['12', '1,500', '2,5'])).toEqual({ ask: '1,500' });
    expect(decimalStyleOf(['1.500'])).toEqual({ ask: '1.500' });
  });

  it('the values tell: a decimal comma, a decimal point, or nothing (a point)', () => {
    expect(decimalStyleOf(['2,5', '1.234,5', '10'])).toEqual({ style: ',' });
    expect(decimalStyleOf(['2.5', '1,234.5'])).toEqual({ style: '.' });
    expect(decimalStyleOf(['12', 4.5, null])).toEqual({ style: '.' });
  });

  it('two that disagree: ask', () => {
    expect(decimalStyleOf(['2,5', '2.5'])).toEqual({ ask: '2,5' });
  });
});

describe('cellText', () => {
  it('trims text; numbers in plain digits; nothing is ""', () => {
    expect(cellText('  a ')).toBe('a');
    expect(cellText(1e21)).toBe('1000000000000000000000');
    expect(cellText(null)).toBe('');
    expect(cellText({ date: '2026-11-01' })).toBe('2026-11-01');
  });
});
