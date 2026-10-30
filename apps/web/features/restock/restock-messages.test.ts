import { describe, expect, it } from 'vitest';

import {
  arrivalLabel,
  ORDER_MESSAGES,
  dayLabel,
  followUpBlock,
  openReportOf,
  restockBadge,
  restockErrorText,
  RESTOCK_MESSAGES,
  suggestedQuantity,
} from './restock-messages';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const failure = (code: string, details?: unknown) =>
  Object.assign(new Error(`${code} [400]`), { code: 'functions/x', details });
const NOW = Date.UTC(2026, 9, 29, 18); // Thu 29 Oct

describe('Restock never says request, confirm or check (D-125, D-126)', () => {
  const sample = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : typeof value === 'function'
        ? [
            String((value as (...a: unknown[]) => unknown)('Ink', 'Thu 5 Nov', 3)),
            String((value as (...a: unknown[]) => unknown)(1, 'Ink')),
            String((value as (...a: unknown[]) => unknown)(4, 'Ink')),
          ]
        : typeof value === 'object' && value !== null
          ? Object.values(value).flatMap(sample)
          : [];
  const texts = [
    ...Object.values(RESTOCK_MESSAGES).flatMap(sample),
    // Items → Restock and the order screens (slice 4, D-128).
    ...Object.values(ORDER_MESSAGES).flatMap(sample),
    ...[
      'REQUEST_ALREADY_OPEN',
      'FOLLOW_UP_TOO_SOON',
      'FOLLOW_UP_LIMIT_REACHED',
      'FOLLOW_UPS_OFF',
      'REQUEST_NOT_PENDING',
      'ITEM_ARCHIVED',
      'ENTRY_NOT_FOUND',
      'INVALID_INPUT',
      'PERMISSION_DENIED',
      'INTERNAL',
      // Slice 4's codes (D-128).
      'REQUEST_NOT_ORDERED',
      'QUANTITY_CHANGED',
      'ITEM_ON_ORDER',
      'DELIVERY_NOT_CORRECTABLE',
      'ARRIVAL_DATE_INVALID',
      'ARRIVAL_CHANGE_LIMIT_REACHED',
      'RECEIPT_LIMIT_REACHED',
      'ENTRY_ARCHIVED',
    ].map((code) => restockErrorText(failure(code, { availableAtMs: NOW }), 'Ink', 'UTC')),
  ];

  it.each(texts)('%s', (text) => {
    expect(text).not.toMatch(/request|confirm|check/i);
  });

  it('slice 4’s codes each have their own plain words (D-128)', () => {
    const text = (code: string) => restockErrorText(failure(code), 'Ink', 'UTC');
    expect(text('REQUEST_NOT_PENDING')).toBe(
      'This report was ordered or closed meanwhile. Reload the page to see it.',
    );
    expect(text('REQUEST_NOT_ORDERED')).toBe(
      'This order was received or cancelled meanwhile. Reload the page to see it.',
    );
    expect(text('QUANTITY_CHANGED')).toBe(
      'The stock of “Ink” changed meanwhile. Look at the new quantity and try again.',
    );
    expect(text('ITEM_ON_ORDER')).toBe('This item is on order. Receive or cancel the order first.');
    expect(text('DELIVERY_NOT_CORRECTABLE')).toBe(
      'Deliveries can’t be corrected; use Update to fix the quantity.',
    );
    expect(
      restockErrorText(failure('FOLLOW_UP_TOO_SOON', { availableAtMs: NOW }), 'Ink', 'UTC'),
    ).toBe('You can follow up from Thu 29 Oct, 18:00.');
    // PERMISSION_DENIED says what was refused where.
    expect(restockErrorText(failure('PERMISSION_DENIED'), 'Ink', null, 'Only managers.')).toBe(
      'Only managers.',
    );
  });

  it('the note line says who can read it', () => {
    expect(RESTOCK_MESSAGES.everyone).toBe('Everyone in the company can read this.');
  });
});

describe('the badge, from the item document alone', () => {
  it('none, reported, ordered with its date, overdue from overdueFrom', () => {
    expect(restockBadge({ procurement: { state: 'none' } }, NOW)).toBeNull();
    expect(
      restockBadge({ procurement: { state: 'reported', requestId: 'r', reportedAt: ts(1) } }, NOW),
    ).toEqual({ kind: 'reported', text: 'Reported' });
    const ordered = (overdueMs: number) => ({
      procurement: {
        state: 'ordered' as const,
        requestId: 'r',
        orderedAt: ts(1),
        expectedArrivalDate: '2026-11-05',
        overdueFrom: ts(overdueMs),
      },
    });
    expect(restockBadge(ordered(NOW + 1), NOW)).toEqual({
      kind: 'ordered',
      text: 'Ordered · Thu 5 Nov',
    });
    expect(restockBadge(ordered(NOW), NOW)).toEqual({
      kind: 'overdue',
      text: 'Overdue · was due Thu 5 Nov',
    });
  });

  it('dates are the company calendar’s, as typed', () => {
    expect(dayLabel('2026-11-05')).toBe('Thu 5 Nov');
    expect(arrivalLabel('2026-11-05', '14:30')).toBe('Thu 5 Nov, 14:30');
  });
});

describe('helpers', () => {
  it('the suggested amount: reorder-up-to minus the quantity, at the item’s precision, above 0', () => {
    expect(suggestedQuantity({ reorderTarget: 10, quantity: 3, precision: 0 })).toBe(7);
    expect(suggestedQuantity({ reorderTarget: 1.2, quantity: 0.9, precision: 1 })).toBe(0.3);
    expect(suggestedQuantity({ reorderTarget: 10, quantity: -2, precision: 0 })).toBe(10);
    expect(suggestedQuantity({ reorderTarget: 5, quantity: 5, precision: 0 })).toBeNull();
    expect(suggestedQuantity({ quantity: 1, precision: 0 })).toBeNull();
  });

  it('Follow up off: too soon says from when; turned off says so; otherwise on', () => {
    expect(followUpBlock({ ok: false, reason: 'too_soon', availableAtMs: NOW }, 'UTC')).toBe(
      'You can follow up from Thu 29 Oct, 18:00.',
    );
    expect(followUpBlock({ ok: false, reason: 'none_allowed' }, 'UTC')).toBe(
      'Follow-ups are turned off for this company.',
    );
    expect(followUpBlock({ ok: true, followUpNumber: 1 }, 'UTC')).toBeNull();
  });

  it('a second report: the open one, from the error detail', () => {
    expect(openReportOf(failure('REQUEST_ALREADY_OPEN', { purchaseRequestId: 'r1' }))).toBe('r1');
    expect(openReportOf(failure('INVALID_INPUT'))).toBeNull();
    expect(restockErrorText(failure('REQUEST_ALREADY_OPEN'), 'Ink', null)).toBe(
      '“Ink” already has a low-stock report.',
    );
  });
});
