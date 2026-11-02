import type { FieldWithId } from '../inventory/custom-values';
import type { Unit } from '../schemas/common';
import type { ItemDoc } from '../schemas/inventory';
import { nameKey } from '../schemas/inventory';
import type { ImportCell } from './cells';
import type { ImportExistingItem, ImportReference } from './classify';

/**
 * Synthetic import fixtures (test-only; Phase 7 slice 1): a company's units, custom fields,
 * items and references, and a small sheet with a title row above its headers. No real data.
 */
const ts = (ms = Date.UTC(2026, 9, 1)) => ({
  toMillis: () => ms,
  seconds: Math.floor(ms / 1000),
  nanoseconds: 0,
});

export const UNITS: Unit[] = [
  { label: 'each', precision: 0 },
  { label: 'box', precision: 0 },
  { label: 'kg', precision: 3 },
  { label: 'm', precision: 2 },
];

export const FIELD_IDS = {
  colour: 'colourAAAAAAAAAAAAA1',
  finish: 'finishAAAAAAAAAAAAA1',
  expiry: 'expiryAAAAAAAAAAAAA1',
  hazmat: 'hazmatAAAAAAAAAAAAA1',
  width: 'widthAAAAAAAAAAAAAA1',
  retired: 'retiredAAAAAAAAAAAA1',
} as const;

const field = (id: string, extra: Partial<FieldWithId['field']>): FieldWithId => ({
  id,
  field: {
    label: 'Field',
    type: 'text',
    required: false,
    order: 0,
    status: 'active',
    createdAt: ts(),
    createdBy: 'aliceUid01',
    updatedAt: ts(),
    version: 1,
    ...extra,
  },
});

export const FIELDS: FieldWithId[] = [
  field(FIELD_IDS.colour, {
    label: 'Colour',
    type: 'select',
    order: 0,
    options: [
      { id: 'optRedAA', label: 'Red', status: 'active' },
      { id: 'optBlueA', label: 'Blue', status: 'archived' },
    ],
  }),
  field(FIELD_IDS.finish, { label: 'Finish', type: 'text', order: 1, appliesTo: 'some' }),
  field(FIELD_IDS.expiry, { label: 'Expiry', type: 'date', order: 2, appliesTo: 'some' }),
  field(FIELD_IDS.hazmat, { label: 'Hazmat', type: 'boolean', order: 3, required: true }),
  field(FIELD_IDS.width, { label: 'Width', type: 'number', order: 4, appliesTo: 'some' }),
  field(FIELD_IDS.retired, { label: 'Retired', type: 'text', order: 5, status: 'archived' }),
];

export const REF_IDS = {
  ink: 'catInkAAAAAAAAAAAAA1',
  paper: 'catPaperAAAAAAAAAAA1',
  acme: 'supAcmeAAAAAAAAAAAA1',
  shelfA: 'locShelfAAAAAAAAAAA1',
} as const;

export const REFERENCES: Record<'category' | 'supplier' | 'location', ImportReference[]> = {
  category: [
    { id: REF_IDS.ink, name: 'Ink', status: 'active' },
    { id: REF_IDS.paper, name: 'Paper', status: 'archived' },
  ],
  supplier: [{ id: REF_IDS.acme, name: 'Acme', status: 'active' }],
  location: [{ id: REF_IDS.shelfA, name: 'Shelf A', status: 'active' }],
};

export const REFERENCE_COUNTS = { category: 2, supplier: 1, location: 1 };

export const ITEM_IDS = {
  ink: 'itemInkAAAAAAAAAAAA1',
  glovesA: 'itemGlovesAAAAAAAAA1',
  glovesB: 'itemGlovesBBBBBBBBB1',
  toner: 'itemTonerAAAAAAAAAA1',
  cable: 'itemCableAAAAAAAAAA1',
  oldTape: 'itemOldTapeAAAAAAAA1',
} as const;

function item(fields: Partial<ItemDoc> & { name: string }): ItemDoc {
  return {
    nameLower: nameKey(fields.name),
    ...(fields.sku === undefined ? {} : { skuLower: nameKey(fields.sku) }),
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'each',
    precision: 0,
    quantity: 0,
    minQuantity: null,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(),
    createdBy: 'aliceUid01',
    createdByName: 'Alice',
    updatedAt: ts(),
    updatedBy: 'aliceUid01',
    version: 3,
    ...fields,
  };
}

export const EXISTING: ImportExistingItem[] = [
  {
    id: ITEM_IDS.ink,
    item: item({
      name: 'Black ink 700 ml',
      sku: 'INK-BK',
      unit: 'box',
      quantity: 7,
      minQuantity: 2,
      categoryId: REF_IDS.ink,
      custom: { [FIELD_IDS.colour]: 'optBlueA', [FIELD_IDS.hazmat]: false },
    }),
    unitCostMinor: 1250,
  },
  { id: ITEM_IDS.glovesA, item: item({ name: 'Gloves', quantity: 3 }), unitCostMinor: null },
  { id: ITEM_IDS.glovesB, item: item({ name: 'gloves ', quantity: 5 }), unitCostMinor: null },
  {
    id: ITEM_IDS.toner,
    item: item({ name: 'Old toner', sku: 'TON-1', status: 'archived' }),
    unitCostMinor: null,
  },
  {
    id: ITEM_IDS.cable,
    item: item({ name: 'Cable roll', unit: 'm', precision: 2, quantity: 12.5 }),
    unitCostMinor: null,
  },
  {
    id: ITEM_IDS.oldTape,
    item: item({ name: 'Tape', sku: 'TAPE-OLD', status: 'archived' }),
    unitCostMinor: null,
  },
];

/** A sheet with a title row, then the headers in row 2 (index 1), then data from row 3. */
export const SHEET: ImportCell[][] = [
  ['Stock list, November', null, null, null, null, null],
  ['Item', 'SKU', 'Qty on hand', 'UOM', 'Unit price', 'Supplier', 'Colour'],
  ['Black ink 700 ml', 'INK-BK', 9, 'box', '12.50', 'Acme', 'Red'],
  ['Cyan ink', 'INK-CY', '4', 'Box', '1,234.50', 'Grand & Toy', null],
];
