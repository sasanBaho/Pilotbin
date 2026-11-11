import { describe, expect, it } from 'vitest';

import {
  ALERT_WINDOW_MS,
  alertDeliveryId,
  alertItemId,
  alertSmsText,
  deliveryChannel,
  emailAllowed,
  nextRetryAt,
  planAlertRecipients,
  planSmsRecipients,
  type AlertRecipient,
} from './alerts';

const ITEM = 'itemAAAAAAAAAAAAAAA1';
const manager = (uid: string, over: Partial<AlertRecipient> = {}): AlertRecipient => ({
  uid,
  role: 'manager',
  status: 'active',
  stockAlerts: null,
  ...over,
});

describe('who gets an alert (D-180 §2, §4)', () => {
  it('active managers, on by default; off, employees and removed members get nothing', () => {
    expect(
      planAlertRecipients({
        type: 'item.low_stock',
        payload: { itemId: ITEM },
        companyActive: true,
        managers: [
          manager('a'),
          manager('b', { stockAlerts: 'immediate' }),
          manager('c', { stockAlerts: 'off' }),
          manager('d', { role: 'employee' }),
          manager('e', { status: 'removed' }),
        ],
      }),
    ).toEqual(['a', 'b']);
  });

  it('a manager who reported it low isn’t told about their own report', () => {
    expect(
      planAlertRecipients({
        type: 'request.created',
        payload: { itemId: ITEM, requestedBy: 'a' },
        companyActive: true,
        managers: [manager('a'), manager('b')],
      }),
    ).toEqual(['b']);
  });

  it('nobody for an inactive company, another event type, or no item', () => {
    const base = { payload: { itemId: ITEM }, managers: [manager('a')] };
    expect(planAlertRecipients({ ...base, type: 'item.low_stock', companyActive: false })).toEqual(
      [],
    );
    expect(planAlertRecipients({ ...base, type: 'request.ordered', companyActive: true })).toEqual(
      [],
    );
    expect(
      planAlertRecipients({ ...base, type: 'item.low_stock', companyActive: true, payload: {} }),
    ).toEqual([]);
  });

  it('the item from the payload, only a real item ID', () => {
    expect(alertItemId({ itemId: ITEM })).toBe(ITEM);
    expect(alertItemId({ itemId: '../x' })).toBeNull();
    expect(alertItemId({})).toBeNull();
  });
});

describe('one email per item per person per 12 hours', () => {
  it('two alerts in the same window share a delivery; the next window is a new one', () => {
    const start = 100 * ALERT_WINDOW_MS;
    expect(alertDeliveryId('a', ITEM, start + 1)).toBe(
      alertDeliveryId('a', ITEM, start + ALERT_WINDOW_MS - 1),
    );
    expect(alertDeliveryId('a', ITEM, start)).not.toBe(
      alertDeliveryId('a', ITEM, start + ALERT_WINDOW_MS),
    );
    expect(alertDeliveryId('a', ITEM, start)).not.toBe(alertDeliveryId('b', ITEM, start));
    expect(alertDeliveryId('a', ITEM, start)).toMatch(/^email_a_item_itemAAAAAAAAAAAAAAA1_\d+$/);
  });
});

describe('retries (D-180 §6)', () => {
  it('1 min, 5 min, 30 min, 2 h, 6 h, then none', () => {
    const at = (n: number) => nextRetryAt(n, 0);
    expect([1, 2, 3, 4, 5].map(at)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
    expect(at(6)).toBeNull();
  });
});

describe('the dev allowlist', () => {
  it('no list: anyone; a list: exact addresses and @domains, any case', () => {
    expect(emailAllowed('sam@example.com', undefined)).toBe(true);
    const list = ['@pilotbin.com', 'delivered@resend.dev'];
    expect(emailAllowed('Owner@Pilotbin.com', list)).toBe(true);
    expect(emailAllowed('delivered@resend.dev', list)).toBe(true);
    expect(emailAllowed('sam@example.com', list)).toBe(false);
    expect(emailAllowed('x@notpilotbin.com', list)).toBe(false);
  });
});

describe('texts (D-180 §12)', () => {
  const manager = (
    uid: string,
    smsAlerts: 'on' | 'off' | null,
    stockAlerts: 'immediate' | 'off' | null = null,
  ) => ({
    uid,
    role: 'manager',
    status: 'active',
    stockAlerts,
    smsAlerts,
  });

  it('only managers who turned texts on, whatever their email choice; never the reporter', () => {
    expect(
      planSmsRecipients({
        type: 'request.created',
        payload: { itemId: 'itemAAAAAAAAAAAAAAA1', requestedBy: 'cara' },
        companyActive: true,
        managers: [
          manager('ann', 'on', 'off'),
          manager('bo', null),
          manager('cara', 'on'),
          manager('dee', 'off'),
        ],
      }),
    ).toEqual(['ann']);
    expect(
      planSmsRecipients({
        type: 'item.low_stock',
        payload: { itemId: 'itemAAAAAAAAAAAAAAA1' },
        companyActive: false,
        managers: [manager('ann', 'on')],
      }),
    ).toEqual([]);
  });

  it('a text has its own delivery and window, beside the email', () => {
    const at = Date.UTC(2026, 10, 10, 15);
    expect(alertDeliveryId('ann', 'itemAAAAAAAAAAAAAAA1', at, 'sms')).toMatch(/^sms_ann_item_/);
    expect(alertDeliveryId('ann', 'itemAAAAAAAAAAAAAAA1', at)).toMatch(/^email_ann_item_/);
    expect(deliveryChannel('sms_ann_item_x_1')).toBe('sms');
    expect(deliveryChannel('email_ann_item_x_1')).toBe('email');
  });

  it('the text: a link, the company in plain ASCII, one segment', () => {
    const url = 'https://app.pilotbin.com/i/?id=itemAAAAAAAAAAAAAAA1';
    const text = alertSmsText('Café Crème — Downtown Kitchen & Bakery', url);
    // Accents folded, the dash dropped, cut at 30 characters.
    expect(text).toBe(
      `Pilotbin: an item at Cafe Creme Downtown Kitchen & is low on stock. Open: ${url} Reply STOP to stop.`,
    );
    expect(text.length).toBeLessThanOrEqual(160);
    expect(/^[\x20-\x7e]+$/.test(text)).toBe(true);
    expect(alertSmsText('日本料理', url)).toContain('an item at your company is low');
  });
});
