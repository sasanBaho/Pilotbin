import type { CompanyId } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  badgeText,
  bellAnnouncement,
  bellEntries,
  bellLabel,
  openRequestsText,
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
});
