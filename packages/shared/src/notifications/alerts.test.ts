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
  SMS_ITEM_NAME_MAX,
  smsDeliveryId,
  smsName,
  smsRecipientRefusal,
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

describe('texts (D-180 §12, D-202)', () => {
  const person = (
    uid: string,
    smsAlerts: 'on' | 'off' | null,
    role = 'manager',
    status = 'active',
  ): AlertRecipient => ({ uid, role, status, stockAlerts: null, smsAlerts });
  const on = (mode: 'managers' | 'chosen', recipients: string[] = []) => ({
    enabled: true,
    mode,
    recipients,
    updatedAt: { toMillis: () => 0 } as never,
    updatedBy: 'ann',
  });
  const report = { itemId: ITEM, requestedBy: 'cara' };
  const people = [
    person('ann', 'on'),
    person('bo', null),
    person('cara', 'on'),
    person('dee', 'off'),
    person('emp', 'on', 'employee'),
    person('gone', 'on', 'employee', 'removed'),
  ];
  const plan = (smsAlerts: ReturnType<typeof on> | undefined, payload = report) =>
    planSmsRecipients({
      type: 'request.created',
      payload,
      companyActive: true,
      smsAlerts,
      people,
    });

  it('the company switch off (or never set): nobody, whatever people chose', () => {
    expect(plan(undefined)).toEqual([]);
    expect(plan({ ...on('managers'), enabled: false })).toEqual([]);
  });

  it('All managers: the active managers who turned texts on, never the reporter', () => {
    expect(plan(on('managers'))).toEqual(['ann']);
  });

  it('Chosen people: only them (an employee too), never other managers or someone removed', () => {
    expect(plan(on('chosen', ['emp', 'dee']))).toEqual(['emp']);
    expect(plan(on('chosen', ['gone']))).toEqual([]);
    expect(plan(on('chosen', ['cara']))).toEqual([]);
    expect(plan(on('chosen', ['ann']), { itemId: ITEM, requestedBy: 'x' })).toEqual(['ann']);
    expect(
      planSmsRecipients({
        type: 'item.low_stock',
        payload: { itemId: ITEM },
        companyActive: false,
        smsAlerts: on('managers'),
        people,
      }),
    ).toEqual([]);
  });

  it('the reason someone is no longer a recipient, checked again at send', () => {
    const emp = { uid: 'emp', role: 'employee', status: 'active' };
    expect(smsRecipientRefusal(undefined, emp)).toBe('sms_company_off');
    expect(smsRecipientRefusal(on('managers'), emp)).toBe('not_recipient');
    expect(smsRecipientRefusal(on('chosen', ['emp']), emp)).toBeNull();
    expect(smsRecipientRefusal(on('chosen', ['emp']), { ...emp, status: 'removed' })).toBe(
      'not_recipient',
    );
    expect(smsRecipientRefusal(on('chosen', ['emp']), null)).toBe('not_recipient');
    expect(smsRecipientRefusal(on('managers'), { ...emp, role: 'manager' })).toBeNull();
  });

  it('one text per person per item per day in the company’s zone, beside the email', () => {
    const tz = 'America/Toronto';
    // 23:30 and 00:30 in Toronto are two days; 01:00 and 23:00 the same day.
    const late = Date.UTC(2026, 10, 23, 4, 30);
    const early = Date.UTC(2026, 10, 23, 5, 30);
    expect(smsDeliveryId('ann', ITEM, late, tz)).toBe(`sms_ann_item_${ITEM}_2026-11-22`);
    expect(smsDeliveryId('ann', ITEM, early, tz)).toBe(`sms_ann_item_${ITEM}_2026-11-23`);
    expect(smsDeliveryId('ann', ITEM, Date.UTC(2026, 10, 23, 6), tz)).toBe(
      smsDeliveryId('ann', ITEM, Date.UTC(2026, 10, 24, 4), tz),
    );
    expect(alertDeliveryId('ann', ITEM, late)).toMatch(/^email_ann_item_/);
    expect(deliveryChannel(smsDeliveryId('ann', ITEM, late, tz))).toBe('sms');
    expect(deliveryChannel('email_ann_item_x_1')).toBe('email');
  });
});

describe('the text (D-202): the item’s name and what’s left, no link', () => {
  const text = (over: Partial<Parameters<typeof alertSmsText>[0]> = {}) =>
    alertSmsText({
      kind: 'low_stock',
      companyName: 'Bakery Co.',
      itemName: 'Red tape',
      quantity: 2,
      unit: 'rolls',
      ...over,
    });

  it('low, out of stock, and reported low (never who reported it)', () => {
    expect(text()).toBe(
      'Pilotbin: Red tape is low at Bakery Co. (2 rolls left). Reply STOP to stop.',
    );
    expect(text({ quantity: 0 })).toBe(
      'Pilotbin: Red tape is out of stock at Bakery Co. Reply STOP to stop.',
    );
    expect(text({ quantity: -3, companyName: 'Bakery Co' })).toBe(
      'Pilotbin: Red tape is out of stock at Bakery Co. Reply STOP to stop.',
    );
    expect(text({ kind: 'reported' })).toBe(
      'Pilotbin: Red tape was reported low at Bakery Co. (2 rolls left). Reply STOP to stop.',
    );
    expect(text({ kind: 'reported', quantity: 0 })).toBe(
      'Pilotbin: Red tape was reported low at Bakery Co. (none left). Reply STOP to stop.',
    );
    expect(text({ quantity: 1250.5, unit: '' })).toBe(
      'Pilotbin: Red tape is low at Bakery Co. (1,250.5 left). Reply STOP to stop.',
    );
    expect(text()).not.toMatch(/https?:|\/i\//);
  });

  it('names as typed (accents, other alphabets), on one line, cut at 40 characters', () => {
    expect(text({ itemName: 'Crème brûlée', companyName: 'Café Lune' })).toBe(
      'Pilotbin: Crème brûlée is low at Café Lune (2 rolls left). Reply STOP to stop.',
    );
    expect(text({ itemName: 'چسب قرمز' })).toContain('Pilotbin: چسب قرمز is low at');
    expect(text({ itemName: 'Heavy duty red packing tape 48mm x 100m clear' })).toBe(
      'Pilotbin: Heavy duty red packing tape 48mm x 100m... is low at Bakery Co. (2 rolls left). Reply STOP to stop.',
    );
    expect(text({ itemName: 'Red\n\ttape‮' })).toContain('Pilotbin: Red tape is low');
    expect(smsName('🍰'.repeat(45), SMS_ITEM_NAME_MAX)).toBe(`${'🍰'.repeat(40)}...`);
    expect(smsName('x'.repeat(40), SMS_ITEM_NAME_MAX)).toBe('x'.repeat(40));
  });

  it('a name that looks like a link is "An item" (a company\'s, "your company")', () => {
    for (const itemName of [
      'www.example.com',
      'Buy at example.com now',
      'https://x.io',
      'tel://123',
      'bit.ly/abc',
    ]) {
      expect(text({ itemName })).toBe(
        'Pilotbin: An item is low at Bakery Co. (2 rolls left). Reply STOP to stop.',
      );
    }
    expect(text({ companyName: 'shop.example.ca' })).toContain('is low at your company (');
    expect(text({ itemName: '  ' })).toContain('Pilotbin: An item is low');
    // Not links: a dot before a number, an abbreviation, a size.
    for (const itemName of ['Tape 3.5cm', 'No. 2 pencils', 'Bakery Co.', 'A4 paper, 2.5 kg']) {
      expect(text({ itemName })).toContain(`Pilotbin: ${itemName} is low`);
    }
  });
});
