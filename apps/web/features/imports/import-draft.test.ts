import { headerSignature, type FieldWithId, type ImportConfig } from '@pilotbin/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SHEET_ROWS } from './import-fixtures.testkit';
import {
  configOf,
  decimalAnsweredFor,
  rememberDecimalAnswer,
  decimalAskOf,
  draftFromConfig,
  headerCellsOf,
  loadDraft,
  previewBlocker,
  saveDraft,
  setTarget,
  startDraft,
  type ImportDraft,
} from './import-draft';

const headers = headerCellsOf(SHEET_ROWS, 1, 4);
const start = (extra: Partial<Parameters<typeof startDraft>[0]> = {}) =>
  startDraft({ sheetName: 'Stock', headerRow: 1, headerCells: headers, fields: [], ...extra });

describe('startDraft (D-159 §5.3, §5.4)', () => {
  it('suggests a mapping and marks each suggestion', () => {
    const draft = start();
    expect(draft.mapping).toEqual({ name: 0, sku: 1, quantity: 2, unit: 3 });
    expect(draft.suggested.sort()).toEqual(['name', 'quantity', 'sku', 'unit']);
  });

  it('a saved mapping with the same headings comes first', () => {
    const draft = start({
      templates: [
        {
          id: 'TplTplTplTplTplTpl01',
          name: 'Supplier list',
          mapping: { name: 0, quantity: 2 },
          headerSignature: headerSignature(headers),
        },
      ],
    });
    expect(draft.mapping).toEqual({ name: 0, quantity: 2 });
    expect(draft.templateId).toBe('TplTplTplTplTplTpl01');
  });

  it('starts with the defaults and **no quantity mode** (§17 Q2)', () => {
    const { options } = start();
    expect(options).toEqual({
      matchKey: 'sku',
      existing: 'update',
      createNew: true,
      unknownRefs: 'create',
    });
    expect('quantityMode' in options).toBe(false);
  });
});

describe('setTarget', () => {
  it('a manager’s choice drops the Suggested mark; Don’t import clears it', () => {
    const draft = setTarget(start(), 'quantity', null);
    expect(draft.mapping.quantity).toBeUndefined();
    expect(draft.suggested).not.toContain('quantity');
    const moved = setTarget(draft, 'minQuantity', 2);
    expect(moved.mapping.minQuantity).toBe(2);
  });

  it('a column already used by another target moves to the new one (used once)', () => {
    const draft = setTarget(start(), 'description', 0);
    expect(draft.mapping.description).toBe(0);
    expect(draft.mapping.name).toBeUndefined();
  });
});

describe('the decimal question (§6): asked only when the sample can read either way', () => {
  it('“1,500” in a mapped number column asks', () => {
    expect(decimalAskOf(SHEET_ROWS, 1, { quantity: 2 }, [])).toBe('1,500');
  });

  it('“Don’t change quantities” never reads the quantity column, so never asks about it', () => {
    expect(decimalAskOf(SHEET_ROWS, 1, { quantity: 2 }, [], 'ignore')).toBeNull();
    expect(decimalAskOf(SHEET_ROWS, 1, { quantity: 2, minQuantity: 2 }, [], 'set')).toBe('1,500');
  });

  it('unmapped or text columns never ask', () => {
    expect(decimalAskOf(SHEET_ROWS, 1, { name: 0 }, [])).toBeNull();
  });

  it('a custom number field counts', () => {
    const fields = [
      { id: 'FieldFieldFieldField', field: { type: 'number', label: 'Width' } },
    ] as unknown as FieldWithId[];
    expect(decimalAskOf(SHEET_ROWS, 1, { 'custom:FieldFieldFieldField': 2 }, fields)).toBe('1,500');
  });
});

describe('previewBlocker: why Run preview is off', () => {
  const ready = (): ImportDraft => ({
    ...start(),
    options: { ...start().options, quantityMode: 'set' },
  });

  it('nothing blocks a complete draft', () => {
    expect(previewBlocker(ready(), null)).toBeNull();
  });

  it('no quantity mode chosen', () => {
    expect(previewBlocker(start(), null)).toBe('Choose how quantities are imported.');
  });

  it('the decimal question unanswered; answered, it runs', () => {
    expect(previewBlocker(ready(), '1,500')).toBe('Answer the question about decimals.');
    const answered = { ...ready(), decimalAnswer: ',' as const };
    expect(previewBlocker(answered, '1,500')).toBeNull();
  });

  it('nothing to match rows by', () => {
    const draft = { ...ready(), mapping: { quantity: 2 } };
    expect(previewBlocker(draft, null)).toBe('Choose a column for Name or SKU.');
  });
});

describe('configOf', () => {
  it('sends every option; the answer wins over the sample’s style', () => {
    const draft: ImportDraft = {
      ...start(),
      options: { ...start().options, quantityMode: 'add' },
      decimalAnswer: ',',
    };
    const config = configOf(draft, '.');
    expect(config).toMatchObject({
      sheetName: 'Stock',
      headerRow: 1,
      quantityMode: 'add',
      decimalSeparator: ',',
      createNew: true,
    });
  });

  it('without Name and Unit, new items are off (§5.2)', () => {
    const draft: ImportDraft = {
      ...start(),
      mapping: { sku: 1, quantity: 2 },
      options: { ...start().options, quantityMode: 'set' },
    };
    expect(configOf(draft, '.').createNew).toBe(false);
  });

  it('a stored config comes back as a draft, with the decimal question unanswered', () => {
    const config: ImportConfig = {
      sheetName: 'Stock',
      headerRow: 1,
      mapping: { name: 0 },
      matchKey: 'name',
      existing: 'skip',
      createNew: false,
      quantityMode: 'ignore',
      decimalSeparator: ',',
      unknownRefs: 'blank',
    };
    const draft = draftFromConfig(config);
    expect(draft.options.quantityMode).toBe('ignore');
    expect(draft.decimalAnswer).toBeUndefined();
    expect(draft.suggested).toEqual([]);
  });
});

describe('the draft survives a reload, per job', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('saved and loaded', () => {
    const draft = start();
    saveDraft('JobJobJobJobJobJob01', draft);
    expect(loadDraft('JobJobJobJobJobJob01')).toEqual(draft);
    expect(loadDraft('OtherOtherOtherOther')).toBeNull();
  });

  it('blocked or broken storage is ignored', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadDraft('JobJobJobJobJobJob01')).toBeNull();
    vi.restoreAllMocks();
    sessionStorage.setItem('pilotbin.importDraft.JobJobJobJobJobJob01', '{"nope":1}');
    expect(loadDraft('JobJobJobJobJobJob01')).toBeNull();
  });
});

describe('the decimal answer a preview ran with (D-159 §5.5: Import stays off until answered)', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('remembered per job, only as the separator the preview used', () => {
    expect(decimalAnsweredFor('JobJobJobJobJobJob01', ',')).toBe(false);
    rememberDecimalAnswer('JobJobJobJobJobJob01', ',');
    expect(decimalAnsweredFor('JobJobJobJobJobJob01', ',')).toBe(true);
    // A preview run since with the other separator wasn't answered that way.
    expect(decimalAnsweredFor('JobJobJobJobJobJob01', '.')).toBe(false);
    expect(decimalAnsweredFor('OtherOtherOtherOther', ',')).toBe(false);
  });

  it('kept for this visit even when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    rememberDecimalAnswer('BlockedBlockedBlock1', '.');
    expect(decimalAnsweredFor('BlockedBlockedBlock1', '.')).toBe(true);
  });
});
