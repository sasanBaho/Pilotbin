import { OPERATOR_MAILING_ADDRESS } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { buildAlertEmail, cleanName, type AlertEmailInput } from './alert-email';

const input = (over: Partial<AlertEmailInput> = {}): AlertEmailInput => ({
  content: { kind: 'low_stock', itemName: 'Tiramisu', quantity: 3, minQuantity: 5, unit: 'box' },
  companyName: 'Bakery Co',
  itemUrl: 'https://app.pilotbin.com/c/items/item/?company=c&item=i',
  unsubscribeUrl: 'https://app.pilotbin.com/u/?t=abc.def',
  settingsUrl: 'https://app.pilotbin.com/c/settings/?company=c#notifications',
  ...over,
});

describe('the alert email (D-180 §7)', () => {
  it('low stock: the subject, one sentence, the item’s link', () => {
    const email = buildAlertEmail(input());
    expect(email.subject).toBe('Low stock: Tiramisu (3 box left) · Bakery Co');
    expect(email.text).toContain('Tiramisu is low at Bakery Co: 3 box left (low at 5).');
    expect(email.text).toContain(
      'Open Tiramisu: https://app.pilotbin.com/c/items/item/?company=c&item=i',
    );
    expect(email.html).toContain(
      'href="https://app.pilotbin.com/c/items/item/?company=c&amp;item=i"',
    );
  });

  it('at or below zero it says out of stock', () => {
    const email = buildAlertEmail(
      input({
        content: {
          kind: 'low_stock',
          itemName: 'Tiramisu',
          quantity: 0,
          minQuantity: 5,
          unit: 'box',
        },
      }),
    );
    expect(email.subject).toBe('Out of stock: Tiramisu · Bakery Co');
  });

  it('reported: who reported it', () => {
    const email = buildAlertEmail(
      input({ content: { kind: 'reported', itemName: 'Tiramisu', reporterName: 'Maya' } }),
    );
    expect(email.subject).toBe('Maya reported Tiramisu low · Bakery Co');
  });

  it('every email has the unsubscribe link, settings and the sender’s identification, in both parts', () => {
    const email = buildAlertEmail(input());
    for (const part of [email.html, email.text]) {
      expect(part).toContain('https://app.pilotbin.com/u/?t=abc.def');
      expect(part).toContain('Unsubscribe from low-stock emails');
      expect(part).toContain('Manage notifications');
      expect(part).toContain('operated by Sasan Baho');
      expect(part).toContain(OPERATOR_MAILING_ADDRESS);
      expect(part).toContain('privacy@pilotbin.com');
      expect(part).toContain(
        "you're a manager of Bakery Co".replace("'", part === email.html ? '&#39;' : "'"),
      );
    }
  });

  it('the mailing address is the one placeholder, never anything else', () => {
    expect(OPERATOR_MAILING_ADDRESS).toBe('[PO BOX ADDRESS TO BE CONFIRMED]');
  });

  it('no images, no tracking pixels, no remote styles, no scripts; dark-mode safe', () => {
    const { html } = buildAlertEmail(input());
    expect(html).not.toMatch(/<img|<script|<link|url\(|background/i);
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('lang="en"');
    const hosts = [...html.matchAll(/https?:\/\/([^/"?]+)/g)].map((m) => m[1]);
    expect(new Set(hosts)).toEqual(new Set(['app.pilotbin.com']));
  });

  it('a hostile company or item name is only text', () => {
    const { html, subject } = buildAlertEmail(
      input({
        companyName: '<script>alert(1)</script>',
        content: {
          kind: 'reported',
          itemName: '"><img src=x onerror=alert(1)>',
          reporterName: 'A‮B',
        },
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(subject).not.toContain('‮');
  });

  it('names: one line, no control or direction characters, at most 80 characters', () => {
    expect(cleanName('  Ink\n\tblue\u0007 ')).toBe('Ink blue');
    expect(cleanName('x'.repeat(200))).toHaveLength(80);
  });
});
