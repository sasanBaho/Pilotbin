import type { AuditEntryDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { describeEntry, inviteIdsToLookUp, type DescribeContext } from './describe-entry';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const REQUEST_ID = '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a';
const UID = 'aliceUid0000000000000001';
const TARGET = 'erinUid00000000000000002';

function entry(action: string, metadata: AuditEntryDoc['metadata'] = {}, extra: object = {}) {
  return {
    action,
    actorType: 'user',
    actorUid: UID,
    actorName: 'Alice Manager',
    targetType: 'member',
    targetId: TARGET,
    summary: 'Server summary',
    metadata,
    requestId: REQUEST_ID,
    createdAt: ts(Date.UTC(2026, 9, 21, 18, 5)),
    ...extra,
  } as unknown as AuditEntryDoc;
}

const EMAILS = new Map([['inviteAAAAAAAAAAAAAAA1', 'pat@example.com']]);
const context: DescribeContext = {
  inviteEmail: (id) => EMAILS.get(id),
  timeZone: 'America/Toronto',
};
const say = (e: AuditEntryDoc) => {
  const d = describeEntry(e, context);
  return [d.actor, d.text, d.by].filter(Boolean).join(' | ');
};

describe('one sentence per action, from allowlisted fields only', () => {
  it.each([
    [
      entry('company.created', { trialDays: 30, trial: 'first', planId: 'trial' }),
      'Alice Manager | created the company (30-day free trial)',
    ],
    [
      entry('company.created', { trialDays: 0, trial: 'repeat', planId: 'trial' }),
      'Alice Manager | created the company',
    ],
    // D-200: a company included in another company's Premium, and that company's line.
    [
      entry('company.created', {
        trialDays: 0,
        trial: 'included',
        planId: 'premium',
        includedIn: 'Harbor Print',
      }),
      'Alice Manager | created the company, included in the Premium plan of Harbor Print',
    ],
    [
      entry('billing.company_included', { companyName: 'Harbor North', byName: 'Alice Manager' }),
      'Alice Manager created Harbor North, included in this company’s Premium plan',
    ],
    [
      entry('company.updated', {
        changedFields: 'name,timezone,phone,address',
        nameFrom: 'Acme',
        nameTo: 'Maple',
        timezoneFrom: 'America/Toronto',
        timezoneTo: 'America/St_Johns',
      }),
      'Alice Manager | renamed the company from “Acme” to “Maple” and changed the time zone from America/Toronto to America/St Johns',
    ],
    // D-120.
    [
      entry('company.deactivated', { accessModeTo: 'read_only' }),
      'Alice Manager | deactivated the company',
    ],
    [
      entry('company.reactivated', { accessModeTo: 'full' }),
      'Alice Manager | reactivated the company',
    ],
    // Phone and address were removed (D-070): old entries naming only them say this.
    [
      entry('company.updated', { changedFields: 'phone' }),
      'Alice Manager | updated the company details',
    ],
    [
      entry('company.updated', { changedFields: 'phone,address' }),
      'Alice Manager | updated the company details',
    ],
    [
      entry('company.updated', { changedFields: 'name,phone', nameFrom: 'A Co', nameTo: 'B Co' }),
      'Alice Manager | renamed the company from “A Co” to “B Co”',
    ],
    // Follow-up timing in whole days (D-070), and old entries in hours, which are permanent.
    [
      entry('company.settings_updated', {
        changedFields: 'followUp',
        followUpFrom: '1d/1d/5',
        followUpTo: '2d/1d/3',
      }),
      'Alice Manager | changed follow-up timing (1d/1d/5 → 2d/1d/3)',
    ],
    [
      entry(
        'operator.settings_migrated',
        { changedFields: 'followUp,phone,address' },
        { actorType: 'operator', actorUid: undefined },
      ),
      'Pilotbin | moved follow-up timing to days, removed the phone number and removed the address',
    ],
    [
      entry(
        'operator.settings_migrated',
        { changedFields: 'phone' },
        { actorType: 'operator', actorUid: undefined },
      ),
      'Pilotbin | removed the phone number',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'units,allowNegativeStock,followUp',
        unitCountFrom: 52,
        unitCountTo: 53,
        allowNegativeStockFrom: false,
        allowNegativeStockTo: true,
        followUpFrom: '24h/24h/5',
        followUpTo: '48h/24h/5',
      }),
      'Alice Manager | changed the units (52 → 53), allowed stock to go below zero and changed follow-up timing (24h/24h/5 → 48h/24h/5)',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'allowNegativeStock',
        allowNegativeStockTo: false,
      }),
      'Alice Manager | stopped stock from going below zero',
    ],
    // What employees can do (D-135 §9): one part per changed switch.
    [
      entry('company.settings_updated', {
        changedFields: 'employees',
        employees_editItems: 'on',
      }),
      'Alice Manager | let employees edit item details',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'employees',
        employees_addItems: 'off',
        employees_setStockLevels: 'on',
        employees_addCustomFields: 'off',
        employees_receiveDeliveries: 'off',
      }),
      'Alice Manager | stopped employees adding items, let employees set low-stock levels, stopped employees adding custom fields and stopped employees receiving deliveries',
    ],
    [
      entry('company.settings_updated', { changedFields: 'employees' }),
      'Alice Manager | changed what employees can do',
    ],
    // D-136: the sixth switch, the currency (codes only) and unit costs (never an amount).
    [
      entry('company.settings_updated', {
        changedFields: 'employees',
        employees_seeItemCosts: 'on',
      }),
      'Alice Manager | let employees see item costs',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'employees',
        employees_seeItemCosts: 'off',
      }),
      'Alice Manager | stopped employees seeing item costs',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'currency',
        currencyFrom: 'USD',
        currencyTo: 'CAD',
      }),
      'Alice Manager | changed the currency from USD to CAD',
    ],
    [
      entry('company.settings_updated', {
        changedFields: 'currency',
        currencyFrom: 'USD',
        currencyTo: '<script>',
      }),
      'Alice Manager | changed the currency',
    ],
    [
      entry('item.cost_changed', { name: 'Cyan ink', cost: 'added' }),
      'Alice Manager | added a unit cost to “Cyan ink”',
    ],
    [
      entry('item.cost_changed', { name: 'Cyan ink', cost: 'changed' }),
      'Alice Manager | changed the unit cost of “Cyan ink”',
    ],
    [
      entry('item.cost_changed', { name: 'Cyan ink', cost: 'removed' }),
      'Alice Manager | removed the unit cost of “Cyan ink”',
    ],
    [
      entry('item.cost_changed', { cost: 'added', amount: 1250 }),
      'Alice Manager | added a unit cost to an item',
    ],
    [
      entry('invite.created', { inviteId: 'inviteAAAAAAAAAAAAAAA1', role: 'employee' }),
      'Alice Manager | invited pat@example.com as an employee',
    ],
    [
      entry('invite.replaced', { inviteId: 'inviteAAAAAAAAAAAAAAA1', role: 'manager' }),
      'Alice Manager | replaced the invite for pat@example.com with a new link',
    ],
    [
      entry('invite.revoked', { inviteId: 'inviteAAAAAAAAAAAAAAA1', role: 'employee' }),
      'Alice Manager | revoked the invite for pat@example.com',
    ],
    [
      entry(
        'invite.accepted',
        { inviteId: 'inviteAAAAAAAAAAAAAAA1', role: 'manager' },
        { actorName: 'Erin Employee' },
      ),
      'Erin Employee | joined as a manager',
    ],
    [
      entry(
        'invite.accepted',
        { inviteId: 'x', role: 'employee' },
        { actorName: 'Erin Employee', summary: 'Used an invitation (already a member)' },
      ),
      'Erin Employee | used an invite (already a member)',
    ],
    [
      entry('member.role_changed', {
        from: 'employee',
        to: 'manager',
        targetName: 'Erin Employee',
      }),
      'Alice Manager | made Erin Employee a manager',
    ],
    [
      entry(
        'member.role_changed',
        { from: 'manager', to: 'employee', targetName: 'Alice Manager' },
        { targetId: UID },
      ),
      'Alice Manager | made themselves an employee',
    ],
    [
      entry('member.removed', { role: 'employee', targetName: 'Erin Employee' }),
      'Alice Manager | removed Erin Employee',
    ],
    [
      entry('member.left', { role: 'employee' }, { actorName: 'Erin Employee' }),
      'Erin Employee | left the company',
    ],
    [
      entry(
        'billing.trial_expired',
        { trialEndsAt: 1 },
        { actorType: 'system', actorUid: undefined, actorName: 'Pilotbin' },
      ),
      'The free trial ended',
    ],
    [
      entry(
        'operator.trial_extended',
        {
          statusFrom: 'trial_expired',
          trialEndsAtFrom: 1,
          trialEndsAtTo: Date.UTC(2026, 11, 1, 4, 59),
        },
        { actorType: 'operator', actorUid: undefined, actorName: 'Pilotbin' },
      ),
      'Pilotbin | extended the free trial to Mon 30 Nov',
    ],
    [
      entry(
        'operator.suspended',
        { statusFrom: 'trialing' },
        { actorType: 'operator', actorUid: undefined },
      ),
      'Pilotbin | suspended access to the company',
    ],
    [
      entry(
        'operator.unsuspended',
        { statusTo: 'trialing' },
        { actorType: 'operator', actorUid: undefined },
      ),
      'Pilotbin | restored access to the company',
    ],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });
});

describe('categories, suppliers and locations (D-073)', () => {
  it.each([
    [entry('category.created', { name: 'Paint' }), 'Alice Manager | added the category “Paint”'],
    [
      entry('supplier.created', { name: 'Acme', changedFields: 'email,phone' }),
      'Alice Manager | added the supplier “Acme”',
    ],
    [
      entry('location.updated', { name: 'Van 2', nameFrom: 'Van', changedFields: 'name' }),
      'Alice Manager | renamed the location “Van” to “Van 2”',
    ],
    [
      entry('supplier.updated', { name: 'Acme', changedFields: 'contactName,email,phone' }),
      'Alice Manager | updated the supplier “Acme”: contact name, email and phone',
    ],
    [
      entry('supplier.updated', {
        name: 'Acme Paints',
        nameFrom: 'Acme',
        changedFields: 'name,notes',
      }),
      'Alice Manager | renamed the supplier “Acme” to “Acme Paints” and updated notes',
    ],
    [entry('location.archived', { name: 'Van' }), 'Alice Manager | archived the location “Van”'],
    [
      entry('category.restored', { name: 'Paint' }),
      'Alice Manager | restored the category “Paint”',
    ],
    [entry('category.archived'), 'Alice Manager | archived a category'],
    [entry('supplier.updated', { changedFields: 'secret' }), 'Alice Manager | updated a supplier'],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });

  it('shows field names, never a value even if an entry somehow held one', () => {
    const text = say(
      entry('supplier.updated', {
        name: 'Acme',
        changedFields: 'email',
        email: 'pat.private@example.com',
        phone: '416 555 0100',
      }),
    );
    expect(text).toBe('Alice Manager | updated the supplier “Acme”: email');
  });
});

describe('custom fields (D-074)', () => {
  it.each([
    [
      entry('custom_field.created', { label: 'Width', type: 'number', required: false }),
      'Alice Manager | added the custom field “Width” (number)',
    ],
    [
      entry('custom_field.created', { label: 'Finish', type: 'select', optionCount: 3 }),
      'Alice Manager | added the custom field “Finish” (choice list)',
    ],
    [
      entry('custom_field.updated', {
        label: 'Surface',
        labelFrom: 'Finish',
        changedFields: 'label,options',
        optionsAdded: 0,
        optionsRenamed: 1,
        optionsArchived: 2,
        optionsRestored: 0,
      }),
      'Alice Manager | renamed the custom field “Finish” to “Surface”, renamed 1 option and archived 2 options',
    ],
    [
      entry('custom_field.updated', {
        label: 'Finish',
        changedFields: 'options',
        optionsAdded: 1,
        optionsRenamed: 0,
        optionsArchived: 0,
        optionsRestored: 0,
      }),
      'Alice Manager | changed the options of the custom field “Finish” and added 1 option',
    ],
    [
      entry('custom_field.updated', { label: 'Width', changedFields: 'required', required: true }),
      'Alice Manager | made the custom field “Width” required for new items',
    ],
    [
      entry('custom_field.archived', { label: 'Colour' }),
      'Alice Manager | archived the custom field “Colour”',
    ],
    [
      entry('custom_field.restored', { label: 'Colour' }),
      'Alice Manager | restored the custom field “Colour”',
    ],
    [
      entry('custom_field.deleted', { label: 'Colour', type: 'text' }),
      'Alice Manager | deleted the custom field “Colour”',
    ],
    [entry('custom_field.updated', {}), 'Alice Manager | updated a custom field'],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });
});

describe('units (D-077)', () => {
  it.each([
    [
      entry('unit.added', { unit: 'crate', precision: 0 }),
      'Alice Manager | added the unit “crate” (0 decimals)',
    ],
    [
      entry('unit.added', { unit: 'm', precision: 1 }),
      'Alice Manager | added the unit “m” (1 decimal)',
    ],
    [entry('unit.added', {}), 'Alice Manager | added a unit'],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });
});

describe('items (D-075)', () => {
  it.each([
    [
      entry('item.created', { name: 'Primer', sku: 'PR-1', unit: 'litre', quantity: 3.25 }),
      'Alice Manager | added the item “Primer” (3.25 litre)',
    ],
    [
      entry('item.updated', { name: 'Primer, 1 L', nameFrom: 'Primer', changedFields: 'name' }),
      'Alice Manager | renamed the item “Primer” to “Primer, 1 L”',
    ],
    [
      entry('item.updated', {
        name: 'Primer',
        changedFields: 'unit,precision',
        unitFrom: 'litre',
        unitTo: 'kg',
        unitChangeConfirmed: true,
      }),
      'Alice Manager | updated the item “Primer”, changed the unit from litre to kg (confirmed; quantities not converted) and updated decimals',
    ],
    [
      entry('item.updated', { name: 'Primer', changedFields: 'sku', skuFrom: 'PR-1', skuTo: null }),
      'Alice Manager | updated the item “Primer” and removed its SKU',
    ],
    [
      entry('item.updated', { name: 'Primer', changedFields: 'minQuantity,custom' }),
      'Alice Manager | updated the item “Primer”: minimum and custom fields',
    ],
    // The order link (D-097): what happened to it, never the address.
    [
      entry('item.created', { name: 'Ink', unit: 'each', quantity: 0, orderLink: 'added' }),
      'Alice Manager | added the item “Ink” (0 each) with an order link',
    ],
    [
      entry('item.updated', { name: 'Ink', changedFields: 'orderLink', orderLink: 'added' }),
      'Alice Manager | updated the item “Ink” and added an order link',
    ],
    [
      entry('item.updated', { name: 'Ink', changedFields: 'orderLink', orderLink: 'changed' }),
      'Alice Manager | updated the item “Ink” and changed the order link',
    ],
    [
      entry('item.updated', {
        name: 'Ink',
        changedFields: 'orderLink,minQuantity',
        orderLink: 'removed',
      }),
      'Alice Manager | updated the item “Ink”, removed the order link and updated minimum',
    ],
    // An unknown value, or a URL that somehow got there, is never shown.
    [
      entry('item.updated', {
        name: 'Ink',
        changedFields: 'orderLink',
        orderLink: 'https://evil.example/',
      }),
      'Alice Manager | updated the item “Ink”',
    ],
    // D-093, D-109: counts and scope kind only; the message is never there to show.
    [
      entry('confirm_request.created', {
        itemCount: 12,
        skipped: 0,
        scope: 'category',
        dueDays: 7,
      }),
      'Alice Manager | asked the team to confirm 12 items in a category',
    ],
    [
      entry('confirm_request.created', { itemCount: 1, skipped: 0, scope: 'items', dueDays: 7 }),
      'Alice Manager | asked the team to confirm 1 item',
    ],
    // D-111: chosen people by count; the names snapshot stays in the entry.
    [
      entry('confirm_request.created', {
        itemCount: 1,
        skipped: 0,
        scope: 'items',
        dueDays: 7,
        audience: 'people',
        audienceCount: 3,
        audienceNames: 'Bob Employee, Erin Lee, Mo Manager',
      }),
      'Alice Manager | asked 3 people to confirm 1 item',
    ],
    [
      entry('confirm_request.created', {
        itemCount: 12,
        skipped: 0,
        scope: 'category',
        audience: 'people',
        audienceCount: 1,
        audienceNames: 'Bob Employee',
      }),
      'Alice Manager | asked 1 person to confirm 12 items in a category',
    ],
    [
      entry('confirm_request.created', {
        itemCount: 12,
        skipped: 0,
        scope: 'category',
        audience: 'everyone',
      }),
      'Alice Manager | asked the team to confirm 12 items in a category',
    ],
    [
      entry('confirm_request.created', { itemCount: 4, skipped: 3, scope: 'location', dueDays: 7 }),
      'Alice Manager | asked the team to confirm 4 items in a location (3 already waiting, skipped)',
    ],
    [
      entry('confirm_request.created', {
        itemCount: 2,
        scope: 'items',
        message: 'Please confirm quantity. Thanks!',
      }),
      'Alice Manager | asked the team to confirm 2 items',
    ],
    [
      entry('confirm_request.cancelled', { itemCount: 20, remaining: 8 }),
      'Alice Manager | cancelled a request to confirm quantities (8 items not answered)',
    ],
    [
      entry('confirm_request.cancelled', { itemCount: 2, remaining: 1 }),
      'Alice Manager | cancelled a request to confirm quantities (1 item not answered)',
    ],
    [
      entry('confirm_request.cancelled', {}),
      'Alice Manager | cancelled a request to confirm quantities',
    ],
    [entry('item.archived', { name: 'Primer' }), 'Alice Manager | archived the item “Primer”'],
    [entry('item.restored', { name: 'Primer' }), 'Alice Manager | restored the item “Primer”'],
    [
      entry('item.photo_added', { name: 'Primer' }),
      'Alice Manager | added a photo to the item “Primer”',
    ],
    [
      entry('item.photo_replaced', { name: 'Primer' }),
      'Alice Manager | replaced the photo of the item “Primer”',
    ],
    [
      entry('item.photo_removed', { name: 'Primer' }),
      'Alice Manager | removed the photo of the item “Primer”',
    ],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });
});

describe('invites that are gone', () => {
  it.each([
    ['invite.created', 'Alice Manager | invited someone as an employee'],
    ['invite.replaced', 'Alice Manager | replaced an invite with a new link'],
    ['invite.revoked', 'Alice Manager | revoked an invite'],
  ])('%s falls back to wording without the email', (action, sentence) => {
    expect(say(entry(action, { inviteId: 'goneBBBBBBBBBBBBBBBB2', role: 'employee' }))).toBe(
      sentence,
    );
  });
});

describe('never shown', () => {
  const sentinels = { requestId: REQUEST_ID, actorUid: UID, targetId: TARGET };
  it.each([
    'company.created',
    'company.updated',
    'company.settings_updated',
    'invite.created',
    'invite.revoked',
    'invite.accepted',
    'member.role_changed',
    'member.removed',
    'member.left',
    'billing.trial_expired',
    'billing.company_included',
    'operator.trial_extended',
    'some.future_action',
  ])('%s: no request ID, uid, target ID, invite ID or unlisted metadata', (action) => {
    const text = say(
      entry(action, {
        inviteId: 'inviteAAAAAAAAAAAAAAA1',
        role: 'employee',
        secretKey: 'SECRET-VALUE',
        targetName: 'Erin Employee',
        changedFields: 'name',
      }),
    );
    for (const value of [...Object.values(sentinels), 'inviteAAAAAAAAAAAAAAA1', 'SECRET-VALUE']) {
      expect(text).not.toContain(value);
    }
  });

  it('an unknown action shows only its server summary, with who', () => {
    expect(describeEntry(entry('some.future_action', { detail: 'hidden' }), context)).toEqual({
      text: 'Server summary',
      by: 'Alice Manager',
    });
  });

  it('a user entry without a name says "Someone"', () => {
    expect(say(entry('member.left', {}, { actorName: undefined }))).toBe(
      'Someone | left the company',
    );
  });
});

describe('inviteIdsToLookUp', () => {
  it('only the invites whose sentence names the email, with well-formed IDs', () => {
    expect(
      inviteIdsToLookUp([
        entry('invite.created', { inviteId: 'a1' }),
        entry('invite.replaced', { inviteId: 'b2' }),
        entry('invite.revoked', { inviteId: 'c3' }),
        entry('invite.accepted', { inviteId: 'd4' }),
        entry('member.removed', { inviteId: 'e5' }),
        entry('invite.created', { inviteId: '../x' }),
        entry('invite.created', {}),
      ]),
    ).toEqual(['a1', 'b2', 'c3']);
  });
});

describe('Restock entries (D-125, D-128), in Restock’s words', () => {
  const restock = (action: string, metadata: AuditEntryDoc['metadata']) =>
    say(entry(action, { itemId: 'itemAAAAAAAAAAAAAAA1', itemName: 'Cyan ink', ...metadata }));

  it.each([
    [
      'purchase_request.reported',
      { suggestedQuantity: 6, unit: 'box' },
      'Alice Manager | reported low stock of “Cyan ink” (asked for 6 box)',
    ],
    [
      'purchase_request.follow_up',
      { followUpNumber: 1, maxPerRequest: 5, reporter: false },
      'Alice Manager | followed up the low-stock report of “Cyan ink”',
    ],
    [
      'purchase_request.withdrawn',
      {},
      'Alice Manager | withdrew the low-stock report of “Cyan ink”',
    ],
    [
      'purchase_request.rejected',
      { reasonGiven: true },
      'Alice Manager | decided not to order “Cyan ink” (with a reason)',
    ],
    [
      'purchase_request.ordered',
      {
        itemCount: 1,
        itemNames: 'Cyan ink',
        expectedArrivalDate: '2026-11-05',
        supplierName: 'Northwind',
      },
      'Alice Manager | ordered “Cyan ink” from Northwind, arriving Thu 5 Nov',
    ],
    [
      'purchase_request.ordered',
      {
        itemCount: 3,
        itemNames: 'Cyan ink, Toner, Paper',
        expectedArrivalDate: '2026-11-05',
        expectedArrivalTime: '14:30',
      },
      // An older entry's time is never shown (D-137).
      'Alice Manager | ordered 3 items (Cyan ink, Toner, Paper), arriving Thu 5 Nov',
    ],
    [
      'purchase_request.arrival_changed',
      { fromDate: '2026-11-05', fromTime: null, toDate: '2026-11-09', toTime: '09:00' },
      'Alice Manager | changed the arrival date of “Cyan ink”: Thu 5 Nov → Mon 9 Nov',
    ],
    [
      'purchase_request.received',
      { quantity: 6, unit: 'box', complete: false, receivedQuantity: 6 },
      'Alice Manager | received 6 box of “Cyan ink”',
    ],
    [
      'purchase_request.received',
      { quantity: 4, unit: 'box', complete: true, receivedQuantity: 10 },
      'Alice Manager | received 4 box of “Cyan ink”, and the order is complete',
    ],
    [
      'purchase_request.received',
      { quantity: 0, unit: 'box', complete: true, receivedQuantity: 6 },
      'Alice Manager | closed the order for “Cyan ink”: nothing more is coming',
    ],
    [
      'purchase_request.cancelled',
      { order: true, receivedQuantity: 2, reasonGiven: true },
      'Alice Manager | cancelled the order for “Cyan ink” (with a reason)',
    ],
    [
      'purchase_request.cancelled',
      {},
      'Alice Manager | cancelled the low-stock report of “Cyan ink”',
    ],
    [
      'purchase_request.cancelled',
      { closeReason: 'item_archived' },
      'Alice Manager | cancelled the low-stock report of “Cyan ink”: the item was archived',
    ],
  ])('%s %j', (action, metadata, text) => {
    expect(restock(action, metadata)).toBe(text);
  });

  it('never says request, confirm or check, and never shows a note', () => {
    for (const action of [
      'purchase_request.reported',
      'purchase_request.follow_up',
      'purchase_request.withdrawn',
      'purchase_request.rejected',
      'purchase_request.ordered',
      'purchase_request.arrival_changed',
      'purchase_request.received',
      'purchase_request.cancelled',
    ]) {
      const text = restock(action, { note: 'SECRET NOTE', decisionNote: 'SECRET NOTE' });
      expect(text).not.toMatch(/request|confirm|check|SECRET/i);
    }
  });
});

describe('imports (D-159 §10): counts and field names only, never the file name or a value', () => {
  const JOB = 'jobAAAAAAAAAAAAAAAA1';
  const imp = (action: string, metadata: AuditEntryDoc['metadata']) =>
    entry(action, { jobId: JOB, ...metadata }, { targetType: 'import', targetId: JOB });

  it.each([
    [
      imp('import.started', {
        fileKind: 'xlsx',
        rows: 500,
        create: 45,
        update: 120,
        quantityMode: 'set',
      }),
      'Alice Manager | started an import: 45 new items and 120 updates, quantities replaced',
    ],
    [
      imp('import.started', { create: 1, update: 0, quantityMode: 'add' }),
      'Alice Manager | started an import: 1 new item, quantities added to',
    ],
    [
      imp('import.started', { create: 0, update: 3, quantityMode: 'ignore' }),
      'Alice Manager | started an import: 3 updates, quantities unchanged',
    ],
    [
      imp('import.completed', { created: 45, updated: 118, changedMeanwhile: 2, notImported: 14 }),
      'Alice Manager | finished an import: 45 new items and 118 updated, 2 changed meanwhile, 14 not imported',
    ],
    [
      imp('import.completed', { created: 1, updated: 0, changedMeanwhile: 0, notImported: 0 }),
      'Alice Manager | finished an import: 1 new item',
    ],
    [
      imp('import.paused', { reason: 'read_only', applied: 600, conflicts: 0, failed: 0 }),
      "An import paused: the company can't make changes (600 rows imported so far) | Alice Manager",
    ],
    [
      imp('import.paused', { reason: 'committer', applied: 1, conflicts: 0, failed: 0 }),
      'An import paused: the person importing is no longer a manager (1 row imported so far) | Alice Manager',
    ],
    [
      imp('import.paused', { reason: 'retries', applied: 0 }),
      'An import paused after repeated errors | Alice Manager',
    ],
    [
      imp('import.resumed', { reason: 'committer', applied: 600, conflicts: 2, failed: 0 }),
      'Alice Manager | resumed an import (600 rows already imported)',
    ],
    [imp('import.cancelled', { fileKind: 'csv' }), 'Alice Manager | cancelled an import'],
    [
      imp('import.cancelled', { applied: 590, conflicts: 8, failed: 2 }),
      'Alice Manager | stopped an import after 600 rows (what was imported stays)',
    ],
    [
      imp('import.report_downloaded', { rows: 12 }),
      "Alice Manager | downloaded an import's problem report (12 rows)",
    ],
    [
      entry('export.created', { history: 'none', itemRows: 1, historyRows: 0 }),
      'Alice Manager | exported 1 item to Excel',
    ],
    [
      entry('export.created', { history: '12m', itemRows: 1240, historyRows: 18400 }),
      'Alice Manager | exported 1,240 items and 18,400 stock changes to Excel',
    ],
    [entry('export.created', {}), 'Alice Manager | exported the items to Excel'],
    [
      entry('import.template_saved', {
        templateId: 'tplAAAAAAAAAAAAAAAA1',
        created: true,
        columns: 4,
      }),
      'Alice Manager | saved an import mapping',
    ],
    [
      entry('import.template_saved', { templateId: 'tplAAAAAAAAAAAAAAAA1', created: false }),
      'Alice Manager | updated an import mapping',
    ],
    [
      entry('import.template_deleted', { templateId: 'tplAAAAAAAAAAAAAAAA1' }),
      'Alice Manager | deleted an import mapping',
    ],
    [
      entry('item.imported', { name: 'Primer 1 L', jobId: JOB, created: true }),
      'Alice Manager | added the item “Primer 1 L” by import',
    ],
    [
      entry('item.imported', {
        name: 'Primer 1 L',
        jobId: JOB,
        fields: 'sku,supplierId,unitCost',
        quantity: 'set',
      }),
      'Alice Manager | updated the SKU, supplier, unit cost and quantity of “Primer 1 L” by import',
    ],
    [
      entry('item.imported', { name: 'Primer 1 L', jobId: JOB, quantity: 'added' }),
      'Alice Manager | updated the quantity of “Primer 1 L” by import',
    ],
    // The owner's example (6b review): one field and the quantity.
    [
      entry('item.imported', {
        name: 'Primer 1 L',
        jobId: JOB,
        fields: 'supplierId',
        quantity: 'set',
      }),
      'Alice Manager | updated the supplier and quantity of “Primer 1 L” by import',
    ],
    [
      entry('item.imported', { name: 'Primer 1 L', jobId: JOB }),
      'Alice Manager | updated “Primer 1 L” by import',
    ],
    [
      entry('supplier.created', { name: 'Acme', jobId: JOB }),
      'Alice Manager | added the supplier “Acme” by import',
    ],
    [
      entry('category.created', { name: 'Paint', jobId: JOB }),
      'Alice Manager | added the category “Paint” by import',
    ],
    [
      entry('location.created', { name: 'Van', jobId: JOB }),
      'Alice Manager | added the location “Van” by import',
    ],
    // Made by hand: no "by import".
    [entry('location.created', { name: 'Van' }), 'Alice Manager | added the location “Van”'],
  ])('%#', (e, sentence) => {
    expect(say(e)).toBe(sentence);
  });

  it('in History, beside the import’s stock line, the quantity isn’t listed again', () => {
    const history = { ...context, movementsShown: true };
    const both = entry('item.imported', {
      name: 'Primer 1 L',
      jobId: JOB,
      fields: 'supplierId',
      quantity: 'set',
    });
    expect(describeEntry(both, history).text).toBe(
      'updated the supplier of “Primer 1 L” by import',
    );
    // Activity shows no stock lines (D-155), so it keeps the quantity.
    expect(describeEntry(both, context).text).toBe(
      'updated the supplier and quantity of “Primer 1 L” by import',
    );
    const quantityOnly = entry('item.imported', {
      name: 'Primer 1 L',
      jobId: JOB,
      quantity: 'set',
    });
    expect(describeEntry(quantityOnly, history).text).toBe('updated “Primer 1 L” by import');
  });

  it('a unit cost an import wrote says “by import”', () => {
    expect(say(entry('item.cost_changed', { name: 'Primer 1 L', cost: 'added', jobId: JOB }))).toBe(
      'Alice Manager | added a unit cost to “Primer 1 L” by import',
    );
    expect(
      say(entry('item.cost_changed', { name: 'Primer 1 L', cost: 'changed', jobId: JOB })),
    ).toBe('Alice Manager | changed the unit cost of “Primer 1 L” by import');
    // Made by hand: as before.
    expect(say(entry('item.cost_changed', { name: 'Primer 1 L', cost: 'added' }))).toBe(
      'Alice Manager | added a unit cost to “Primer 1 L”',
    );
  });

  it('import entries name their import, for “View import”; others don’t', () => {
    expect(describeEntry(imp('import.completed', { created: 1 }), context).importJobId).toBe(JOB);
    expect(
      describeEntry(entry('item.imported', { name: 'Ink', jobId: JOB }), context).importJobId,
    ).toBeUndefined();
    // A malformed ID is never linked.
    expect(
      describeEntry(imp('import.started', { jobId: '../x' }), context).importJobId,
    ).toBeUndefined();
  });

  it('a file name or anything not allowlisted in the metadata is never shown', () => {
    const text = say(imp('import.started', { create: 1, fileName: 'secret-list.xlsx', note: 'x' }));
    expect(text).not.toContain('secret');
    expect(text).not.toContain('x)');
  });
});
