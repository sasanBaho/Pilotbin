import { describe, expect, it } from 'vitest';

import { callableEvent, safeLocation } from './events';

describe('callableEvent (D-209)', () => {
  it.each([
    ['createItem', { companyId: 'c', name: 'Toner' }, null, { name: 'item_created', params: {} }],
    [
      'adjustStock',
      { mode: 'delta', delta: -2 },
      null,
      { name: 'stock_updated', params: { direction: 'used' } },
    ],
    [
      'adjustStock',
      { mode: 'delta', delta: 5 },
      null,
      { name: 'stock_updated', params: { direction: 'added' } },
    ],
    [
      'adjustStock',
      { mode: 'set', quantity: 3 },
      null,
      { name: 'stock_updated', params: { direction: 'set' } },
    ],
    ['receiveItem', {}, null, { name: 'delivery_received', params: {} }],
    ['reportLowStock', {}, null, { name: 'low_stock_reported', params: {} }],
    ['sendFollowUp', {}, null, { name: 'follow_up_sent', params: {} }],
    [
      'markOrdered',
      { target: { kind: 'requests', lines: [{}, {}, {}] } },
      null,
      { name: 'item_ordered', params: { item_count: 3 } },
    ],
    ['exportData', {}, null, { name: 'export_excel', params: {} }],
    [
      'createCheckoutSession',
      { planId: 'ultra', interval: 'year' },
      null,
      { name: 'checkout_started', params: { plan: 'ultra', interval: 'year' } },
    ],
    [
      'commitImport',
      {},
      { status: 'completed_with_errors', progress: { applied: 41 } },
      { name: 'import_completed', params: { row_count: 41, status: 'completed_with_errors' } },
    ],
  ])('%s → its event', (name, input, result, event) => {
    expect(callableEvent(name, input, result)).toEqual(event);
  });

  it('an import still running, and calls with no event, send nothing', () => {
    expect(callableEvent('commitImport', {}, { status: 'committing' })).toBeNull();
    expect(callableEvent('updateItem', { name: 'Toner' }, null)).toBeNull();
    expect(callableEvent('getEntitlement', {}, {})).toBeNull();
  });

  it('never carries what the person typed: an invite sends the role, not the email', () => {
    const event = callableEvent(
      'inviteMember',
      { companyId: 'acme123', email: 'ada@example.com', role: 'manager' },
      { inviteId: 'i', token: 'secret-token', expiresAt: 1 },
    );
    expect(event).toEqual({ name: 'member_invited', params: { role: 'manager' } });
    expect(JSON.stringify(event)).not.toMatch(/ada@|acme123|secret-token/);
  });
});

describe('safeLocation', () => {
  it('keeps the origin and path, never a query or fragment (invite and unsubscribe tokens)', () => {
    expect(safeLocation('https://app.pilotbin.com/invite/#t=secret')).toBe(
      'https://app.pilotbin.com/invite/',
    );
    expect(safeLocation('https://app.pilotbin.com/unsubscribe/?token=abc&x=1')).toBe(
      'https://app.pilotbin.com/unsubscribe/',
    );
  });
});
