import { Timestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';

import {
  ALL_HISTORY,
  chipsFor,
  EDIT_ACTIONS,
  historyPlan,
  PHOTO_ACTIONS,
  showsRestock,
  type HistoryChip,
  type HistoryFilter,
} from './history-sources';

/** History's filters as queries (D-100): each narrows the query itself, never the rows read. */
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const plan = (isManager: boolean, f: Partial<HistoryFilter> = {}) =>
  historyPlan(ITEM, isManager, { ...ALL_HISTORY, ...f }).map((p) => ({
    ...p,
    filters: p.filters.map(([field, op, value]) => [
      field,
      op,
      value instanceof Timestamp ? value.toMillis() : value,
    ]),
  }));
const MOVEMENTS = ['itemId', '==', ITEM];
const AUDIT = [
  ['targetType', '==', 'item'],
  ['targetId', '==', ITEM],
];

describe('chipsFor', () => {
  it('managers get all six; employees no Edits or Photos (the audit log is managers only); Restock for every member (D-137)', () => {
    expect(chipsFor(true)).toEqual(['all', 'stock', 'restock', 'edits', 'photos', 'corrections']);
    expect(chipsFor(false)).toEqual(['all', 'stock', 'restock', 'corrections']);
  });

  it('Restock has no movement or audit query of its own; All and Restock show restock steps', () => {
    expect(plan(false, { chip: 'restock' })).toEqual([]);
    expect(plan(true, { chip: 'restock' })).toEqual([]);
    expect(['all', 'restock'].filter((c) => showsRestock(c as HistoryChip))).toEqual([
      'all',
      'restock',
    ]);
    for (const chip of ['stock', 'edits', 'photos', 'corrections'] as const) {
      expect(showsRestock(chip), chip).toBe(false);
    }
  });
});

describe('historyPlan', () => {
  it('All: managers merge audit entries and movements (initial left out); employees movements', () => {
    expect(plan(true)).toEqual([
      { source: 'audit', filters: AUDIT, skipInitial: false },
      { source: 'movements', filters: [MOVEMENTS], skipInitial: true },
    ]);
    expect(plan(false)).toEqual([
      { source: 'movements', filters: [MOVEMENTS], skipInitial: false },
    ]);
  });

  it('Stock changes: movements of the stock sources, the initial one shown; no audit', () => {
    const expected = [
      {
        source: 'movements',
        filters: [MOVEMENTS, ['source.type', 'in', ['manual', 'delivery', 'import', 'initial']]],
        skipInitial: false,
      },
    ];
    expect(plan(true, { chip: 'stock' })).toEqual(expected);
    expect(plan(false, { chip: 'stock' })).toEqual(expected);
  });

  it('Corrections: correction movements only, for both roles', () => {
    expect(plan(false, { chip: 'corrections' })).toEqual([
      {
        source: 'movements',
        filters: [MOVEMENTS, ['source.type', '==', 'correction']],
        skipInitial: false,
      },
    ]);
  });

  it('Edits and Photos: the audit log by action, managers only; an employee reads nothing', () => {
    expect(plan(true, { chip: 'edits' })).toEqual([
      { source: 'audit', filters: [...AUDIT, ['action', 'in', EDIT_ACTIONS]], skipInitial: false },
    ]);
    expect(plan(true, { chip: 'photos' })).toEqual([
      { source: 'audit', filters: [...AUDIT, ['action', 'in', PHOTO_ACTIONS]], skipInitial: false },
    ]);
    expect(plan(false, { chip: 'edits' })).toEqual([]);
    expect(plan(false, { chip: 'photos' })).toEqual([]);
  });

  it('Only mine narrows every source to the person: performedBy and actorUid', () => {
    expect(plan(true, { mine: 'alice' }).map((p) => p.filters.at(-1))).toEqual([
      ['actorUid', '==', 'alice'],
      ['performedBy', '==', 'alice'],
    ]);
    expect(plan(false, { chip: 'stock', mine: 'bob' })[0]?.filters.at(-1)).toEqual([
      'performedBy',
      '==',
      'bob',
    ]);
  });

  it('a date range bounds every source: from inclusive, to exclusive', () => {
    const range = { from: 1_000, to: 2_000 };
    for (const p of plan(true, { range, mine: 'alice' })) {
      expect(p.filters.slice(-2)).toEqual([
        ['createdAt', '>=', 1_000],
        ['createdAt', '<', 2_000],
      ]);
    }
    expect(plan(true, { chip: 'photos', range })[0]?.filters.slice(-2)).toEqual([
      ['createdAt', '>=', 1_000],
      ['createdAt', '<', 2_000],
    ]);
  });
});
