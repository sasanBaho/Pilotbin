// Values the page repeats, in one place (marketing-site.md). scripts/build.mjs puts each into
// src/index.html wherever `{{name}}` appears, HTML-escaped, and refuses a page with a `{{…}}` left
// over. `{{#name}}…{{/name}}` is kept only when `name` is not empty.

/** Ultra's planned member limit (the owner confirms 5 or 9), on the home, pricing and compare-plans lists. */
export const ULTRA_MEMBERS = 'Up to 9';

/**
 * Who sends Pilotbin's emails, on the privacy and contact pages. The mailing address is shown
 * only once it is filled in (owner, 2026-11-08).
 */
export const SENDER = Object.freeze({
  name: 'Pilotbin',
  email: 'hello@pilotbin.com',
  region: 'Ontario, Canada',
  mailingAddress: '',
});

export const PAGE_VALUES = Object.freeze({
  ultraMembers: ULTRA_MEMBERS,
  senderName: SENDER.name,
  senderEmail: SENDER.email,
  senderRegion: SENDER.region,
  mailingAddress: SENDER.mailingAddress,
});

const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function valueOf(values, name, token) {
  if (!(name in values)) throw new Error(`index.html names an unknown value ${token}`);
  return values[name];
}

/** src/index.html with every `{{name}}` filled in; throws on an unknown or leftover name. */
export function fillPage(html, values = PAGE_VALUES) {
  const filled = html
    .replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (token, name, inner) =>
      valueOf(values, name, token) === '' ? '' : inner,
    )
    .replace(/\{\{(\w+)\}\}/g, (token, name) => escapeHtml(valueOf(values, name, token)));
  if (filled.includes('{{')) throw new Error('index.html has a {{…}} left over');
  return filled;
}
