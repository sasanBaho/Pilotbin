import { emailOrderLink, OPERATOR } from '@pilotbin/shared';

/**
 * The alert email (D-180 §7–§8): plain and small, one link, the same words as HTML and as text.
 * No images, no tracking, no remote assets, no background colours (so dark mode can't hide it).
 * Every value from the company (its name, an item's name, a person's name) is escaped and cut.
 */
export type AlertContent =
  | {
      kind: 'low_stock';
      itemName: string;
      quantity: number;
      minQuantity: number | null;
      unit: string;
    }
  | { kind: 'reported'; itemName: string; reporterName: string };

export interface AlertEmailInput {
  content: AlertContent;
  companyName: string;
  itemUrl: string;
  unsubscribeUrl: string;
  settingsUrl: string;
  /**
   * The item's order link as stored (D-182), read when the email is sent. Shown as "Order from
   * <host>" only when it is a normalised https address (`emailOrderLink`); anything else is dropped.
   */
  orderLink?: unknown;
}

export interface AlertEmail {
  subject: string;
  html: string;
  text: string;
}

const MAX_NAME = 80;

/** One line, no control or direction-changing characters, at most 80 characters. */
export function cleanName(value: string): string {
  const flat = value
    .normalize('NFC')
    // Whitespace (tabs, line breaks) first becomes a space; then the rest of the control and
    // direction-changing characters go.
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME - 1)}…` : flat;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const quantityText = (n: number) =>
  Number.isInteger(n)
    ? n.toLocaleString('en-CA')
    : n.toLocaleString('en-CA', { maximumFractionDigits: 3 });

/** The subject and the one sentence, from the alert. */
function words(content: AlertContent, company: string): { subject: string; sentence: string } {
  const item = cleanName(content.itemName);
  if (content.kind === 'reported') {
    const who = cleanName(content.reporterName) || 'Someone';
    return {
      subject: `${who} reported ${item} low · ${company}`,
      sentence: `${who} reported ${item} low at ${company}.`,
    };
  }
  const unit = cleanName(content.unit);
  if (content.quantity <= 0) {
    return {
      subject: `Out of stock: ${item} · ${company}`,
      sentence: `${item} is out of stock at ${company}.`,
    };
  }
  const level =
    content.minQuantity === null ? '' : ` (low at ${quantityText(content.minQuantity)})`;
  return {
    subject: `Low stock: ${item} (${quantityText(content.quantity)} ${unit} left) · ${company}`,
    sentence: `${item} is low at ${company}: ${quantityText(content.quantity)} ${unit} left${level}.`,
  };
}

/** The footer, the same on every email: why, unsubscribe, settings, who sends it (CASL). */
export function footerLines(company: string): string[] {
  return [
    `You get this because you're a manager of ${company} on Pilotbin.`,
    `Sent by ${OPERATOR.business}, operated by ${OPERATOR.operatedBy}, ${OPERATOR.mailingAddress}, ${OPERATOR.region}. ${OPERATOR.privacyEmail}`,
  ];
}

export function buildAlertEmail(input: AlertEmailInput): AlertEmail {
  const company = cleanName(input.companyName) || 'your company';
  const { subject, sentence } = words(input.content, company);
  const itemName = cleanName(input.content.itemName);
  const action = `Open ${itemName}`;
  const [why, sender] = footerLines(company);
  const e = escapeHtml;
  // The domain is in the link's own text, so readers (and screen readers) see where it goes.
  const order = emailOrderLink(input.orderLink);
  const orderAction = order === null ? '' : `Order from ${order.host}`;
  const button = (href: string, label: string, rel = '') =>
    `<a href="${e(href)}"${rel} style="display:inline-block;margin:0 8px 8px 0;padding:10px 18px;border:2px solid currentColor;border-radius:999px;font-weight:700;text-decoration:underline;">${e(label)}</a>`;
  const orderHtml =
    order === null ? '' : ` ${button(order.href, orderAction, ' rel="noreferrer"')}`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${e(subject)}</title>
</head>
<body style="margin:0;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;">
<div style="max-width:560px;margin:0 auto;">
<h1 style="font-size:20px;line-height:1.3;margin:0 0 12px;">${e(sentence)}</h1>
<p style="margin:0 0 24px;">${button(input.itemUrl, action)}${orderHtml}</p>
<hr style="border:0;border-top:1px solid currentColor;opacity:0.3;margin:24px 0 16px;">
<p style="margin:0 0 8px;font-size:14px;">${e(why ?? '')}</p>
<p style="margin:0 0 8px;font-size:14px;"><a href="${e(input.unsubscribeUrl)}" style="text-decoration:underline;">Unsubscribe from low-stock emails</a> · <a href="${e(input.settingsUrl)}" style="text-decoration:underline;">Manage notifications</a></p>
<p style="margin:0;font-size:14px;">${e(sender ?? '')}</p>
</div>
</body>
</html>`;

  const text = [
    sentence,
    '',
    `${action}: ${input.itemUrl}`,
    ...(order === null ? [] : [`${orderAction}: ${order.href}`]),
    '',
    '--',
    why,
    `Unsubscribe from low-stock emails: ${input.unsubscribeUrl}`,
    `Manage notifications: ${input.settingsUrl}`,
    sender,
  ].join('\n');

  return { subject, html, text };
}
