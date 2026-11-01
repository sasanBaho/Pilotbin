import { describe, expect, it } from 'vitest';

import {
  RESTOCK_STEP_MESSAGES,
  restockStepText,
  arrivalLabel,
  ORDER_MESSAGES,
  dayLabel,
  followUpBlock,
  openReportOf,
  restockBadge,
  restockErrorText,
  RESTOCK_MESSAGES,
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
    // The restock steps in an item's History (D-137).
    ...Object.values(RESTOCK_STEP_MESSAGES).flatMap(sample),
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
    // A date only (D-137): an older order's stored time is never shown.
    expect(arrivalLabel('2026-11-05')).toBe('Thu 5 Nov');
  });
});

describe('helpers', () => {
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

describe('restock steps in History (D-137)', () => {
  const amount = (n: number) => `${String(n)} box`;
  it.each([
    [{ type: 'reported' }, 'reported low stock'],
    [{ type: 'reported', quantity: 6 }, 'reported low stock, asking for 6 box'],
    [{ type: 'follow_up' }, 'followed up'],
    [
      { type: 'ordered', expectedArrivalDate: '2026-11-05' },
      'marked it as ordered, arriving Thu 5 Nov',
    ],
    [
      { type: 'ordered', quantity: 8, expectedArrivalDate: '2026-11-05' },
      'marked it as ordered (8 box), arriving Thu 5 Nov',
    ],
    [
      { type: 'arrival_changed', expectedArrivalDate: '2026-11-09' },
      'changed the arrival date to Mon 9 Nov',
    ],
    [{ type: 'received_partial', quantity: 3 }, 'received 3 box; more is coming'],
    [{ type: 'received_complete', quantity: 5 }, 'received 5 box; the order is complete'],
    [{ type: 'received_complete', quantity: 0 }, 'closed the order: nothing more is coming'],
    [{ type: 'rejected' }, 'decided not to order it'],
    [{ type: 'withdrawn' }, 'withdrew the low-stock report'],
    [{ type: 'cancelled', fromStatus: 'ordered' }, 'cancelled the order'],
    [{ type: 'cancelled', fromStatus: 'pending' }, 'cancelled the low-stock report'],
    [{ type: 'item_archived' }, 'closed the low-stock report when the item was archived'],
  ])('%j → %s', (step, text) => {
    expect(restockStepText(step as never, amount)).toBe(text);
  });

  it('never the stored time (the date only)', () => {
    expect(
      restockStepText(
        {
          type: 'ordered',
          expectedArrivalDate: '2026-11-05',
          expectedArrivalTime: '14:30',
        } as never,
        amount,
      ),
    ).not.toContain('14:30');
  });
});
