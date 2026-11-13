// Values the page repeats, in one place (marketing-site.md). scripts/build.mjs puts each into
// src/index.html wherever `{{name}}` appears, HTML-escaped, and refuses a page with a `{{…}}` left
// over. `{{#name}}…{{/name}}` is kept only when `name` is not empty.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This file's folder, under plain Node (a file: URL) and under Vite's test runner (`/@fs/…`). */
const HERE =
  import.meta.dirname ??
  dirname(
    import.meta.url.startsWith('file:')
      ? fileURLToPath(import.meta.url)
      : decodeURIComponent(new URL(import.meta.url, 'file:///').pathname.replace(/^\/@fs/u, '')),
  );

/**
 * A string constant of `packages/shared/src/constants/<file>.ts`, read from its source so the site
 * and the app share one value (this file runs in plain Node, which can't import the shared
 * TypeScript). Throws if the line isn't there; the site's test pins each to the shared export.
 */
function sharedConstant(file, name) {
  const source = readFileSync(
    join(HERE, '../../packages/shared/src/constants', `${file}.ts`),
    'utf8',
  );
  const found = new RegExp(`\\b${name}(?: = |: )'([^']*)'`, 'u').exec(source);
  if (found?.[1] === undefined) throw new Error(`${file}.ts has no ${name} string`);
  return found[1];
}

/**
 * Who runs Pilotbin (D-174, D-186), from the shared constants the alert emails use: edit them in
 * `packages/shared/src/constants/operator.ts`, nowhere else. The legal name is a placeholder until
 * the owner confirms it (the predeploy check refuses it for production); the address is "Ontario,
 * Canada" until a real mailing address exists (no PO box). Never a home address.
 */
export const OPERATOR_INFO = Object.freeze({
  legalName: sharedConstant('operator', 'OPERATOR_LEGAL_NAME'),
  address: sharedConstant('operator', 'OPERATOR_ADDRESS'),
  privacyEmail: sharedConstant('operator', 'privacyEmail'),
});

/** The Terms version in force (`TERMS_VERSION`), shown as "Last updated" on both legal pages. */
export const TERMS_VERSION = sharedConstant('legal', 'TERMS_VERSION');

/** Ultra's member limit (owner, D-178: 7), on the home, pricing and compare-plans lists. */
export const ULTRA_MEMBERS = 'Up to 7';

/** Who sends Pilotbin's emails, on the privacy and contact pages: the operator's address. */
export const SENDER = Object.freeze({
  name: 'Pilotbin',
  email: 'hello@pilotbin.com',
  address: OPERATOR_INFO.address,
});

export const PAGE_VALUES = Object.freeze({
  ultraMembers: ULTRA_MEMBERS,
  senderName: SENDER.name,
  senderEmail: SENDER.email,
  operatorAddress: OPERATOR_INFO.address,
  operatorName: OPERATOR_INFO.legalName,
  privacyEmail: OPERATOR_INFO.privacyEmail,
  termsVersion: TERMS_VERSION,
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
