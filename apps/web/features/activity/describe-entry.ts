import {
  ALL_EMPLOYEE_SWITCH_KEYS,
  currencySchema,
  type AnyEmployeeSwitchKey,
  type AuditEntryDoc,
} from '@pilotbin/shared';

import { formatShortDate } from '../../lib/format/dates';
import { askedWho } from '../confirm/confirm-messages';
import { arrivalLabel } from '../restock/restock-messages';

/**
 * One audit entry as a sentence for the Activity page (D-069 task 6). Built only from the fields
 * allowlisted per action below. Never shown: requestId, actorUid, targetId, invite IDs, or any
 * metadata not named here. An action this page doesn't know shows only its server-written
 * summary.
 */
export interface Described {
  /** Who did it, shown first and bold; absent for sentences that stand alone. */
  actor?: string;
  text: string;
  /** For a standalone summary: who did it, shown after the text. */
  by?: string;
  /** An import's own entries (D-159 §10): the import the row links to ("View import"). */
  importJobId?: string;
}

export interface DescribeContext {
  /** The invited email for an invite ID, when that invite can still be read. */
  inviteEmail: (inviteId: string) => string | undefined;
  timeZone: string | null;
  /**
   * The entry sits beside the item's stock lines (History): an import's sentence then leaves the
   * quantity to its own movement line (the owner's staging test). Activity shows none (D-155).
   */
  movementsShown?: boolean;
}

const PILOTBIN = 'Pilotbin';
const ROLE = { manager: 'a manager', employee: 'an employee' } as const;
const ALREADY_MEMBER = 'Used an invitation (already a member)';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const role = (value: unknown): string | undefined =>
  value === 'manager' || value === 'employee' ? ROLE[value] : undefined;

/** "a", "a and b", "a, b and c". */
function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
}

/**
 * Follow-up timing as the server writes it: "1d/1d/5" (whole days, D-070), or "24h/24h/5" in
 * entries written before D-070 (audit entries are permanent). Anything else: nothing.
 */
const followUp = (value: unknown) =>
  typeof value === 'string' && /^(\d{1,3}[hd])\/(\d{1,3}[hd])\/\d{1,2}$/.test(value)
    ? value
    : undefined;

/** "let employees …" and "stopped employees …" for each switch (D-135 §9). */
const EMPLOYEE_SWITCH_WORDS: Record<AnyEmployeeSwitchKey, readonly [on: string, off: string]> = {
  addItems: ['add items', 'adding items'],
  editItems: ['edit item details', 'editing item details'],
  setStockLevels: ['set low-stock levels', 'setting low-stock levels'],
  addCustomFields: ['add custom fields', 'adding custom fields'],
  receiveDeliveries: ['receive deliveries', 'receiving deliveries'],
  seeItemCosts: ['see item costs', 'seeing item costs'],
};

/** A currency code from an entry; anything else is not shown. */
const currency = (value: unknown) => {
  const parsed = currencySchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const MIGRATED_PHRASES: Record<string, string> = {
  followUp: 'moved follow-up timing to days',
  phone: 'removed the phone number',
  address: 'removed the address',
};

/** Categories, suppliers and locations (D-073): `{kind}.{created|updated|archived|restored}`. */
const REFERENCE_ACTION = /^(category|supplier|location)\.(created|updated|archived|restored)$/;

/** The fields an update names. Their values are never in the entry (D-072). */
const REFERENCE_FIELD_LABELS: Record<string, string> = {
  contactName: 'contact name',
  email: 'email',
  phone: 'phone',
  notes: 'notes',
};

/**
 * "added the category “Paint”", "renamed the supplier “Acme” to “Acme Paints”", "updated the
 * supplier “Acme”: email and phone", "archived the location “Van”". Built only from `name`,
 * `nameFrom` and `changedFields`.
 */
function describeReference(kind: string, verb: string, m: AuditEntryDoc['metadata']): string {
  const name = str(m['name']);
  const the = name === undefined ? `a ${kind}` : `the ${kind} “${name}”`;
  // An import makes its new names first (D-153): the entry carries its job. "by import", as for
  // items (the 6b review).
  if (verb === 'created') return `added ${the}${str(m['jobId']) === undefined ? '' : ' by import'}`;
  if (verb === 'archived') return `archived ${the}`;
  if (verb === 'restored') return `restored ${the}`;
  const fields = (str(m['changedFields']) ?? '').split(',');
  const from = str(m['nameFrom']);
  const others = fields
    .map((field) => REFERENCE_FIELD_LABELS[field])
    .filter((label): label is string => label !== undefined);
  const renamed =
    fields.includes('name') && from !== undefined && name !== undefined
      ? `renamed the ${kind} “${from}” to “${name}”`
      : undefined;
  if (renamed !== undefined && others.length > 0) return `${renamed} and updated ${list(others)}`;
  if (renamed !== undefined) return renamed;
  if (others.length > 0) return `updated ${the}: ${list(others)}`;
  return `updated ${the}`;
}

const FIELD_TYPE_WORDS: Record<string, string> = {
  text: 'text',
  number: 'number',
  date: 'date',
  select: 'choice list',
  boolean: 'yes/no',
};

const count = (n: number | undefined, verb: string) =>
  n !== undefined && n > 0 ? `${verb} ${String(n)} option${n === 1 ? '' : 's'}` : undefined;

/**
 * Custom fields (D-074): "added the custom field “Width” (number)", "renamed the custom field
 * “Finish” to “Surface” and archived 1 option", "made the custom field “Width” required for new
 * items". Built only from `label`, `labelFrom`, `type`, `required`, `changedFields` and the
 * option counts.
 */
function describeCustomField(verb: string, m: AuditEntryDoc['metadata']): string {
  const label = str(m['label']);
  const the = label === undefined ? 'a custom field' : `the custom field “${label}”`;
  if (verb === 'archived') return `archived ${the}`;
  if (verb === 'restored') return `restored ${the}`;
  if (verb === 'deleted') return `deleted ${the}`;
  if (verb === 'created') {
    const type = FIELD_TYPE_WORDS[str(m['type']) ?? ''];
    return type === undefined ? `added ${the}` : `added ${the} (${type})`;
  }
  const fields = (str(m['changedFields']) ?? '').split(',');
  const from = str(m['labelFrom']);
  const parts: string[] = [];
  if (fields.includes('label') && from !== undefined && label !== undefined) {
    parts.push(`renamed the custom field “${from}” to “${label}”`);
  }
  if (fields.includes('required') && typeof m['required'] === 'boolean') {
    const what = parts.length > 0 ? 'made it' : `made ${the}`;
    parts.push(m['required'] ? `${what} required for new items` : `${what} optional`);
  }
  if (fields.includes('options')) {
    const options = [
      count(num(m['optionsAdded']), 'added'),
      count(num(m['optionsRenamed']), 'renamed'),
      count(num(m['optionsArchived']), 'archived'),
      count(num(m['optionsRestored']), 'restored'),
    ].filter((part): part is string => part !== undefined);
    if (parts.length === 0) parts.push(`changed the options of ${the}`);
    if (options.length > 0) parts.push(...options);
  }
  return parts.length > 0 ? list(parts) : `updated ${the}`;
}

const ITEM_FIELD_LABELS: Record<string, string> = {
  description: 'description',
  categoryId: 'category',
  supplierId: 'supplier',
  locationId: 'location',
  precision: 'decimals',
  minQuantity: 'minimum',
  reorderTarget: 'reorder target',
  custom: 'custom fields',
};

/**
 * Items (D-075): "added the item “Primer” (5 each)", "renamed the item “Primer” to “Primer, 1 L”",
 * "changed the unit of the item “Primer” from litre to kg (confirmed; quantities not converted)",
 * "updated the item “Primer”: minimum and custom fields". Built only from `name`, `nameFrom`,
 * `sku*`, `unit*`, `quantity`, `orderLink` (added, changed or removed) and `changedFields`;
 * descriptions, custom values and order-link addresses are never in the entry.
 */
function describeItem(verb: string, m: AuditEntryDoc['metadata']): string {
  const name = str(m['name']);
  const the = name === undefined ? 'an item' : `the item “${name}”`;
  if (verb === 'archived') return `archived ${the}`;
  if (verb === 'restored') return `restored ${the}`;
  // Photos (D-094): the entry names the item only, never a file or a URL.
  if (verb === 'photo_added') return `added a photo to ${the}`;
  if (verb === 'photo_replaced') return `replaced the photo of ${the}`;
  if (verb === 'photo_removed') return `removed the photo of ${the}`;
  if (verb === 'created') {
    const quantity = num(m['quantity']);
    const unit = str(m['unit']);
    const link = m['orderLink'] === 'added' ? ' with an order link' : '';
    return quantity !== undefined && unit !== undefined
      ? `added ${the} (${String(quantity)} ${unit})${link}`
      : `added ${the}${link}`;
  }
  const fields = (str(m['changedFields']) ?? '').split(',');
  const parts: string[] = [];
  const from = str(m['nameFrom']);
  if (fields.includes('name') && from !== undefined && name !== undefined) {
    parts.push(`renamed the item “${from}” to “${name}”`);
  }
  if (fields.includes('sku')) {
    const skuTo = str(m['skuTo']);
    parts.push(skuTo === undefined ? 'removed its SKU' : `set its SKU to ${skuTo}`);
  }
  // The order link (D-097): only what happened to it; the entry never holds the address.
  const link = {
    added: 'added an order link',
    changed: 'changed the order link',
    removed: 'removed the order link',
  }[str(m['orderLink']) ?? ''];
  if (fields.includes('orderLink') && link !== undefined) parts.push(link);
  const unitFrom = str(m['unitFrom']);
  const unitTo = str(m['unitTo']);
  if (fields.includes('unit') && unitFrom !== undefined && unitTo !== undefined) {
    const confirmed = m['unitChangeConfirmed'] === true ? 'confirmed; ' : '';
    parts.push(
      `changed the unit from ${unitFrom} to ${unitTo} (${confirmed}quantities not converted)`,
    );
  }
  const others = fields
    .map((field) => ITEM_FIELD_LABELS[field])
    .filter((label): label is string => label !== undefined);
  if (parts.length === 0) {
    return others.length > 0 ? `updated ${the}: ${list(others)}` : `updated ${the}`;
  }
  if (!fields.includes('name')) parts.unshift(`updated ${the}`);
  if (others.length > 0) parts.push(`updated ${list(others)}`);
  return list(parts);
}

const ITEM_ACTION =
  /^item\.(created|updated|archived|restored|photo_added|photo_replaced|photo_removed)$/;

/** "“Cyan ink”", or "an item" when the entry has no name. */
const theItem = (m: AuditEntryDoc['metadata']) => {
  const name = str(m['itemName']);
  return name === undefined ? 'an item' : `“${name}”`;
};

/** "6 box", or nothing without both. Quantities are recorded as numbers at the item's precision. */
const amountIn = (m: AuditEntryDoc['metadata'], field: string) => {
  const n = num(m[field]);
  const unit = str(m['unit']);
  return n === undefined ? undefined : unit === undefined ? String(n) : `${String(n)} ${unit}`;
};

/** "Thu 5 Nov" or "Thu 5 Nov, 14:30", from the date and time as typed. */
/** The date only (D-137): an older entry's time is never shown. */
const arrivalIn = (m: AuditEntryDoc['metadata'], date: string) => {
  const d = str(m[date]);
  if (d === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return undefined;
  return arrivalLabel(d);
};

/**
 * Restock (D-125, D-128), in Restock's own words (never "request", "confirm" or "check"). Built
 * only from the item's name, quantities, unit, dates, counts and whether a reason was given;
 * notes and reasons are never in the entry.
 */
function describeRestock(action: string, m: AuditEntryDoc['metadata']): string | undefined {
  const item = theItem(m);
  switch (action) {
    case 'purchase_request.reported': {
      const wanted = amountIn(m, 'suggestedQuantity');
      return `reported low stock of ${item}${wanted === undefined ? '' : ` (asked for ${wanted})`}`;
    }
    case 'purchase_request.follow_up':
      return `followed up the low-stock report of ${item}`;
    case 'purchase_request.withdrawn':
      return `withdrew the low-stock report of ${item}`;
    case 'purchase_request.rejected':
      return `decided not to order ${item} (with a reason)`;
    case 'purchase_request.ordered': {
      const count = num(m['itemCount']);
      const names = str(m['itemNames']);
      const what =
        count !== undefined && count > 1
          ? `${String(count)} items${names === undefined ? '' : ` (${names})`}`
          : names === undefined
            ? 'an item'
            : `“${names}”`;
      const when = arrivalIn(m, 'expectedArrivalDate');
      const from = str(m['supplierName']);
      return `ordered ${what}${from === undefined ? '' : ` from ${from}`}${when === undefined ? '' : `, arriving ${when}`}`;
    }
    case 'purchase_request.arrival_changed': {
      const from = arrivalIn(m, 'fromDate');
      const to = arrivalIn(m, 'toDate');
      return from !== undefined && to !== undefined
        ? `changed the arrival date of ${item}: ${from} → ${to}`
        : `changed the arrival date of ${item}`;
    }
    case 'purchase_request.received': {
      const got = amountIn(m, 'quantity');
      if (num(m['quantity']) === 0) return `closed the order for ${item}: nothing more is coming`;
      const whole = m['complete'] === true ? ', and the order is complete' : '';
      return got === undefined
        ? `received a delivery of ${item}${whole}`
        : `received ${got} of ${item}${whole}`;
    }
    case 'purchase_request.cancelled': {
      if (m['closeReason'] === 'item_archived') {
        return `cancelled the low-stock report of ${item}: the item was archived`;
      }
      const why = m['reasonGiven'] === true ? ' (with a reason)' : '';
      return m['order'] === true
        ? `cancelled the order for ${item}${why}`
        : `cancelled the low-stock report of ${item}${why}`;
    }
    default:
      return undefined;
  }
}

const CUSTOM_FIELD_ACTION = /^custom_field\.(created|updated|archived|restored|deleted)$/;

/** The fields `item.imported` names (D-153: names only, never values). */
const IMPORTED_FIELD_LABELS: Record<string, string> = {
  name: 'name',
  sku: 'SKU',
  description: 'description',
  orderLink: 'order link',
  minQuantity: 'minimum',
  categoryId: 'category',
  supplierId: 'supplier',
  locationId: 'location',
  custom: 'custom fields',
  unitCost: 'unit cost',
};

/** "45 new items", "1 update": a count with its noun, or nothing at 0. */
const counted = (value: unknown, one: string, many: string) => {
  const n = num(value);
  return n === undefined || n === 0 ? undefined : `${String(n)} ${n === 1 ? one : many}`;
};
const rowsOf = (value: number) => `${String(value)} ${value === 1 ? 'row' : 'rows'}`;

const IMPORT_MODE_WORDS: Record<string, string> = {
  set: 'quantities replaced',
  add: 'quantities added to',
  ignore: 'quantities unchanged',
};
const PAUSED_WORDS: Record<string, string> = {
  read_only: ": the company can't make changes",
  committer: ': the person importing is no longer a manager',
  retries: ' after repeated errors',
};

/**
 * Imports (D-159 §10), from counts, the mode, the pause reason and field names only: the file's
 * name and every value stay out of the log. A pause is the commit's own doing, so it stands alone
 * with who it ran as after it.
 */
function describeImport(
  action: string,
  m: AuditEntryDoc['metadata'],
  actor: string,
  movementsShown: boolean,
): Described | undefined {
  const applied = num(m['applied']) ?? 0;
  switch (action) {
    case 'import.started': {
      const what = list(
        [
          counted(m['create'], 'new item', 'new items'),
          counted(m['update'], 'update', 'updates'),
        ].filter((part): part is string => part !== undefined),
      );
      const mode = IMPORT_MODE_WORDS[str(m['quantityMode']) ?? ''];
      const parts = [what === '' ? undefined : what, mode].filter(
        (p): p is string => p !== undefined,
      );
      return {
        actor,
        text: parts.length === 0 ? 'started an import' : `started an import: ${parts.join(', ')}`,
      };
    }
    case 'import.completed': {
      const created = counted(m['created'], 'new item', 'new items');
      const updated = counted(m['updated'], 'updated', 'updated');
      const done = [created, updated].filter((p): p is string => p !== undefined).join(' and ');
      const extras = [
        counted(m['changedMeanwhile'], 'changed meanwhile', 'changed meanwhile'),
        counted(m['notImported'], 'not imported', 'not imported'),
      ].filter((p): p is string => p !== undefined);
      const all = [done === '' ? undefined : done, ...extras].filter(
        (p): p is string => p !== undefined,
      );
      return {
        actor,
        text: all.length === 0 ? 'finished an import' : `finished an import: ${all.join(', ')}`,
      };
    }
    case 'import.paused': {
      const why = PAUSED_WORDS[str(m['reason']) ?? ''] ?? '';
      const sofar = applied > 0 ? ` (${rowsOf(applied)} imported so far)` : '';
      return { text: `An import paused${why}${sofar}`, by: actor };
    }
    case 'import.resumed':
      return {
        actor,
        text:
          applied > 0
            ? `resumed an import (${rowsOf(applied)} already imported)`
            : 'resumed an import',
      };
    case 'import.cancelled': {
      const done = applied + (num(m['conflicts']) ?? 0) + (num(m['failed']) ?? 0);
      return {
        actor,
        text:
          m['applied'] === undefined
            ? 'cancelled an import'
            : `stopped an import after ${rowsOf(done)} (what was imported stays)`,
      };
    }
    case 'import.report_downloaded': {
      const rows = num(m['rows']);
      return {
        actor,
        text:
          rows === undefined || rows === 0
            ? "downloaded an import's problem report"
            : `downloaded an import's problem report (${rowsOf(rows)})`,
      };
    }
    case 'import.template_saved':
      return {
        actor,
        text: m['created'] === false ? 'updated an import mapping' : 'saved an import mapping',
      };
    case 'import.template_deleted':
      return { actor, text: 'deleted an import mapping' };
    case 'item.imported': {
      const name = str(m['name']);
      const the = name === undefined ? 'an item' : `the item “${name}”`;
      if (m['created'] === true) return { actor, text: `added ${the} by import` };
      const fields = (str(m['fields']) ?? '')
        .split(',')
        .map((field) => IMPORTED_FIELD_LABELS[field])
        .filter((label): label is string => label !== undefined);
      // "updated the supplier and quantity of “Primer 1 L” by import" (the 6b review): the
      // fields, then the quantity when it changed (History says how).
      const quantityChanged = m['quantity'] === 'set' || m['quantity'] === 'added';
      if (quantityChanged && !movementsShown) fields.push('quantity');
      const of = name === undefined ? 'an item' : `“${name}”`;
      const text =
        fields.length === 0
          ? `updated ${of} by import`
          : `updated the ${list(fields)} of ${of} by import`;
      return { actor, text };
    }
    default:
      return undefined;
  }
}

/** An import entry's job, when well formed: the row links to it. */
const importJobOf = (entry: AuditEntryDoc) => {
  const id = str(entry.metadata['jobId']);
  return entry.action.startsWith('import.') && id !== undefined && /^[A-Za-z0-9]{20}$/.test(id)
    ? id
    : undefined;
};

function actorOf(entry: AuditEntryDoc): string {
  if (entry.actorType !== 'user') return PILOTBIN;
  return entry.actorName ?? 'Someone';
}

export function describeEntry(entry: AuditEntryDoc, context: DescribeContext): Described {
  const m = entry.metadata;
  const actor = actorOf(entry);
  const invited = (fallback: string, known: (email: string) => string) => {
    const id = str(m['inviteId']);
    const email = id === undefined ? undefined : context.inviteEmail(id);
    return email === undefined ? fallback : known(email);
  };

  const reference = REFERENCE_ACTION.exec(entry.action);
  if (reference !== null) {
    return { actor, text: describeReference(reference[1] ?? '', reference[2] ?? '', m) };
  }

  const itemAction = ITEM_ACTION.exec(entry.action);
  if (itemAction !== null) return { actor, text: describeItem(itemAction[1] ?? '', m) };

  const restock = describeRestock(entry.action, m);
  if (restock !== undefined) return { actor, text: restock };

  const imported = describeImport(entry.action, m, actor, context.movementsShown === true);
  if (imported !== undefined) {
    const jobId = importJobOf(entry);
    return jobId === undefined ? imported : { ...imported, importJobId: jobId };
  }

  const customField = CUSTOM_FIELD_ACTION.exec(entry.action);
  if (customField !== null) {
    return { actor, text: describeCustomField(customField[1] ?? '', m) };
  }

  switch (entry.action) {
    // D-136: whether a cost was added, changed or removed; the entry never holds an amount.
    case 'item.cost_changed': {
      const name = str(m['name']);
      const the = name === undefined ? 'an item' : `“${name}”`;
      const words = {
        added: `added a unit cost to ${the}`,
        changed: `changed the unit cost of ${the}`,
        removed: `removed the unit cost of ${the}`,
      }[str(m['cost']) ?? ''];
      // An import's cost carries its job (the owner's staging test).
      const by = str(m['jobId']) === undefined ? '' : ' by import';
      return { actor, text: `${words ?? `changed the unit cost of ${the}`}${by}` };
    }
    // D-093, D-109: counts and the kind of scope only; the message is never in the entry. Who:
    // "the team", or "3 people" when people were chosen (D-111; the names stay in the entry).
    case 'confirm_request.created': {
      const who = askedWho(m['audience'] === 'people' ? (num(m['audienceCount']) ?? null) : null);
      const count = num(m['itemCount']);
      const skipped = num(m['skipped']);
      const where =
        m['scope'] === 'category'
          ? ' in a category'
          : m['scope'] === 'location'
            ? ' in a location'
            : '';
      const items =
        count === undefined ? 'items' : count === 1 ? '1 item' : `${String(count)} items`;
      const skippedText =
        skipped === undefined || skipped === 0
          ? ''
          : ` (${String(skipped)} already waiting, skipped)`;
      return { actor, text: `asked ${who} to confirm ${items}${where}${skippedText}` };
    }
    case 'confirm_request.cancelled': {
      const remaining = num(m['remaining']);
      return {
        actor,
        text:
          remaining === undefined
            ? 'cancelled a request to confirm quantities'
            : `cancelled a request to confirm quantities (${String(remaining)} ${
                remaining === 1 ? 'item' : 'items'
              } not answered)`,
      };
    }
    case 'unit.added': {
      // D-077: who grew the unit list, through an item's "Other".
      const unit = str(m['unit']);
      const precision = num(m['precision']);
      if (unit === undefined) return { actor, text: 'added a unit' };
      return {
        actor,
        text:
          precision === undefined
            ? `added the unit “${unit}”`
            : `added the unit “${unit}” (${String(precision)} decimal${precision === 1 ? '' : 's'})`,
      };
    }
    case 'company.created': {
      const days = num(m['trialDays']);
      const includedIn = str(m['includedIn']);
      return {
        actor,
        text:
          includedIn !== undefined
            ? `created the company, included in the Premium plan of ${includedIn}`
            : days !== undefined && days > 0
              ? `created the company (${String(days)}-day free trial)`
              : 'created the company',
      };
    }
    // D-200: written by the server in the Premium company when one of its managers creates a
    // company it includes.
    case 'billing.company_included': {
      const name = str(m['companyName']) ?? 'a company';
      const by = str(m['byName']);
      return {
        text:
          by === undefined
            ? `${name} is now included in this company’s Premium plan`
            : `${by} created ${name}, included in this company’s Premium plan`,
      };
    }
    case 'company.updated': {
      const fields = (str(m['changedFields']) ?? '').split(',');
      const parts: string[] = [];
      const nameFrom = str(m['nameFrom']);
      const nameTo = str(m['nameTo']);
      if (fields.includes('name')) {
        parts.push(
          nameFrom !== undefined && nameTo !== undefined
            ? `renamed the company from “${nameFrom}” to “${nameTo}”`
            : 'renamed the company',
        );
      }
      const zoneFrom = str(m['timezoneFrom']);
      const zoneTo = str(m['timezoneTo']);
      if (fields.includes('timezone')) {
        parts.push(
          zoneFrom !== undefined && zoneTo !== undefined
            ? `changed the time zone from ${zoneFrom.replaceAll('_', ' ')} to ${zoneTo.replaceAll('_', ' ')}`
            : 'changed the time zone',
        );
      }
      // Phone and address were removed (D-070): older entries naming them say nothing about
      // them here, and say "updated the company details" when nothing else changed.
      return { actor, text: parts.length > 0 ? list(parts) : 'updated the company details' };
    }
    // D-120.
    case 'company.deactivated':
      return { actor, text: 'deactivated the company' };
    case 'company.reactivated':
      return { actor, text: 'reactivated the company' };
    case 'company.settings_updated': {
      const fields = (str(m['changedFields']) ?? '').split(',');
      const parts: string[] = [];
      if (fields.includes('units')) {
        const from = num(m['unitCountFrom']);
        const to = num(m['unitCountTo']);
        parts.push(
          from !== undefined && to !== undefined
            ? `changed the units (${String(from)} → ${String(to)})`
            : 'changed the units',
        );
      }
      if (fields.includes('allowNegativeStock')) {
        const to = m['allowNegativeStockTo'];
        parts.push(
          to === true
            ? 'allowed stock to go below zero'
            : to === false
              ? 'stopped stock from going below zero'
              : 'changed whether stock can go below zero',
        );
      }
      if (fields.includes('followUp')) {
        const from = followUp(m['followUpFrom']);
        const to = followUp(m['followUpTo']);
        parts.push(
          from !== undefined && to !== undefined
            ? `changed follow-up timing (${from} → ${to})`
            : 'changed follow-up timing',
        );
      }
      if (fields.includes('employees')) {
        // One part per switch that changed (D-135 §9), from `employees_<key>: 'on' | 'off'`.
        const switched = ALL_EMPLOYEE_SWITCH_KEYS.flatMap((key) => {
          const to = m[`employees_${key}`];
          if (to !== 'on' && to !== 'off') return [];
          const [on, off] = EMPLOYEE_SWITCH_WORDS[key];
          return [to === 'on' ? `let employees ${on}` : `stopped employees ${off}`];
        });
        parts.push(...(switched.length > 0 ? switched : ['changed what employees can do']));
      }
      if (fields.includes('currency')) {
        // Codes only (D-136): an entry never holds an amount.
        const from = currency(m['currencyFrom']);
        const to = currency(m['currencyTo']);
        parts.push(
          from !== undefined && to !== undefined
            ? `changed the currency from ${from} to ${to}`
            : 'changed the currency',
        );
      }
      return { actor, text: parts.length > 0 ? list(parts) : 'updated the company settings' };
    }
    case 'invite.created': {
      const as = role(m['role']);
      const suffix = as === undefined ? '' : ` as ${as}`;
      return {
        actor,
        text: invited(`invited someone${suffix}`, (email) => `invited ${email}${suffix}`),
      };
    }
    case 'invite.replaced':
      return {
        actor,
        text: invited(
          'replaced an invite with a new link',
          (email) => `replaced the invite for ${email} with a new link`,
        ),
      };
    case 'invite.revoked':
      return {
        actor,
        text: invited('revoked an invite', (email) => `revoked the invite for ${email}`),
      };
    case 'invite.accepted': {
      if (entry.summary === ALREADY_MEMBER)
        return { actor, text: 'used an invite (already a member)' };
      const as = role(m['role']);
      return { actor, text: as === undefined ? 'joined the company' : `joined as ${as}` };
    }
    case 'member.role_changed': {
      const to = role(m['to']);
      const self = entry.actorUid !== undefined && entry.actorUid === entry.targetId;
      const target = self ? 'themselves' : (str(m['targetName']) ?? 'a member');
      return {
        actor,
        text: to === undefined ? `changed the role of ${target}` : `made ${target} ${to}`,
      };
    }
    case 'member.removed':
      return { actor, text: `removed ${str(m['targetName']) ?? 'a member'}` };
    case 'member.left':
      return { actor, text: 'left the company' };
    case 'billing.trial_expired':
      return { text: 'The free trial ended' };
    case 'operator.trial_extended': {
      const to = num(m['trialEndsAtTo']);
      return {
        actor: PILOTBIN,
        text:
          to === undefined
            ? 'extended the free trial'
            : `extended the free trial to ${formatShortDate(to, context.timeZone)}`,
      };
    }
    case 'export.created': {
      // D-173: "exported 120 items and 4,300 stock changes to Excel", from the counts only.
      const items = num(m['itemRows']);
      const changes = num(m['historyRows']);
      const count = (n: number, one: string) =>
        `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`;
      if (items === undefined) return { actor, text: 'exported the items to Excel' };
      return {
        actor,
        text:
          m['history'] === 'none' || changes === undefined
            ? `exported ${count(items, 'item')} to Excel`
            : `exported ${count(items, 'item')} and ${count(changes, 'stock change')} to Excel`,
      };
    }
    case 'operator.suspended':
      return { actor: PILOTBIN, text: 'suspended access to the company' };
    case 'operator.unsuspended':
      return { actor: PILOTBIN, text: 'restored access to the company' };
    case 'operator.settings_migrated': {
      const parts = (str(m['changedFields']) ?? '')
        .split(',')
        .map((field) => MIGRATED_PHRASES[field])
        .filter((phrase): phrase is string => phrase !== undefined);
      return {
        actor: PILOTBIN,
        text: parts.length > 0 ? list(parts) : 'updated the company settings format',
      };
    }
    default:
      // Unknown to this page: the server-written summary only, never the metadata.
      return { text: entry.summary, by: actor };
  }
}

/** Invite IDs whose email a page of entries needs (created, replaced, revoked). */
export function inviteIdsToLookUp(entries: readonly AuditEntryDoc[]): string[] {
  return entries
    .filter((e) => ['invite.created', 'invite.replaced', 'invite.revoked'].includes(e.action))
    .map((e) => str(e.metadata['inviteId']))
    .filter((id): id is string => id !== undefined && /^[A-Za-z0-9]{1,128}$/.test(id));
}
