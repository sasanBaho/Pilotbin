import type { CompanyId } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  badgeText,
  bellAnnouncement,
  bellEntries,
  bellLabel,
  lowStockReportsText,
  openRequestsText,
  ordersOverdueText,
} from './bell-sources';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as CompanyId;

describe('bell sources (D-118)', () => {
  it('lists only the kinds with something to act on, to-confirm first', () => {
    expect(bellEntries(C, { toConfirm: 0, openRequests: null })).toEqual([]);
    expect(bellEntries(C, { openRequests: 2, toConfirm: 1 }).map((e) => e.kind)).toEqual([
      'toConfirm',
      'openRequests',
    ]);
  });

  it('says each in words, the badge as the total up to 99+', () => {
    const entries = bellEntries(C, { toConfirm: 1, openRequests: 1 });
    expect(bellLabel(entries)).toBe('Notifications, 1 item to confirm, 1 open request');
    expect(badgeText(entries)).toBe('2');
    expect(badgeText(bellEntries(C, { toConfirm: 99 }))).toBe('99');
    expect(badgeText(bellEntries(C, { toConfirm: 60, openRequests: 40 }))).toBe('99+');
    expect(openRequestsText(3)).toBe('3 open requests');
    expect(bellAnnouncement([])).toBe('No notifications.');
  });

  it('managers’ restock lines (D-126): after the count checks, each to its Restock tab (D-128)', () => {
    const entries = bellEntries(C, { ordersOverdue: 1, lowStockReports: 2, openRequests: 1 });
    expect(entries.map((e) => [e.kind, e.text])).toEqual([
      ['openRequests', '1 open request'],
      ['lowStockReports', '2 low-stock reports'],
      ['ordersOverdue', '1 order overdue'],
    ]);
    expect(entries[1]?.href).toBe(`/c/items/restock/?tab=reported&company=${C}`);
    expect(entries[2]?.href).toBe(`/c/items/restock/?tab=on-order&company=${C}`);
    expect(lowStockReportsText(1)).toBe('1 low-stock report');
    expect(ordersOverdueText(3)).toBe('3 orders overdue');
  });
});
