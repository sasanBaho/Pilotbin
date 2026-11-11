import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import type { LabelChoice, LabelItems } from '../queries/use-label-items';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ITEMS: LabelChoice[] = [
  {
    id: 'inkAAAAAAAAAAAAAAAA1',
    name: 'Black ink',
    nameLower: 'black ink',
    sku: 'INK-BK',
    categoryId: 'catAAAAAAAAAAAAAAAA1',
  },
  { id: 'paperAAAAAAAAAAAAAA1', name: 'Paper', nameLower: 'paper', categoryId: null },
  { id: 'tonerAAAAAAAAAAAAAA1', name: 'Toner', nameLower: 'toner', sku: 'TN-1', categoryId: null },
];

interface TestState {
  search: URLSearchParams;
  items: LabelItems;
  enabled: boolean[];
  build: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  search: new URLSearchParams(),
  items: { state: 'loading', loaded: 0 },
  enabled: [],
  build: vi.fn(),
  save: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../queries/use-label-items', () => ({
  useLabelItems: (_c: string, enabled: boolean) => {
    state.enabled.push(enabled);
    return { result: state.items, retry: vi.fn() };
  },
}));
vi.mock('../../items/queries/reference-names', () => ({
  useReferenceNames: () => ({
    state: 'ready',
    names: {
      category: { catAAAAAAAAAAAAAAAA1: { name: 'Ink', status: 'active' } },
      supplier: {},
      location: {},
    },
  }),
}));
vi.mock('../label-pdf', () => ({
  buildLabelsPdf: state.build,
  labelsFileName: () => 'Pilotbin-labels-2026-11-10.pdf',
}));
vi.mock('../../../lib/save-file', () => ({ saveFile: state.save }));

import { LABELS_MESSAGES as M } from '../labels-messages';
import { LabelsView, readStartAt } from './labels-view';

async function renderView(role: 'manager' | 'employee' = 'manager') {
  const view = render(
    <CompanyContext value={{ companyId: C, role }}>
      <LabelsView />
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

const madeFor = () =>
  (state.build.mock.calls.at(-1)?.[0] as LabelChoice[] | undefined)?.map((item) => item.name);
const optionsOf = () =>
  state.build.mock.calls.at(-1)?.[1] as { format: { id: string }; startAt: number; origin: string };

beforeEach(() => {
  state.search = new URLSearchParams({ company: C });
  state.items = { state: 'ready', items: ITEMS, capped: false };
  state.enabled = [];
  state.build.mockReset();
  state.build.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
  state.save.mockReset();
});

describe('Print labels (D-179 §5)', () => {
  it('employees: managers only, and nothing is read', async () => {
    await renderView('employee');
    expect(screen.getByText(M.managersOnly)).toBeTruthy();
    expect(state.enabled.every((on) => !on)).toBe(true);
    expect(screen.queryByRole('button', { name: M.make })).toBeNull();
  });

  it('all active items on a 5160 sheet, saved under its name, with the print tip', async () => {
    await renderView();
    expect(screen.getByText(M.printTip)).toBeTruthy();
    expect(screen.getByRole('radio', { name: M.all(3) })).toHaveProperty('checked', true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(madeFor()).toEqual(['Black ink', 'Paper', 'Toner']);
    expect(optionsOf().format.id).toBe('avery5160');
    expect(optionsOf().startAt).toBe(1);
    expect(optionsOf().origin).toBe(window.location.origin);
    const [blob, name] = state.save.mock.calls[0] as [Blob, string];
    expect(blob.type).toBe('application/pdf');
    expect(name).toBe('Pilotbin-labels-2026-11-10.pdf');
    expect(screen.getByText(M.saved('Pilotbin-labels-2026-11-10.pdf'))).toBeTruthy();
  });

  it('opened from an item page: that item is chosen', async () => {
    state.search = new URLSearchParams({ company: C, item: 'paperAAAAAAAAAAAAAA1' });
    await renderView();
    expect(screen.getByRole('radio', { name: M.chosen })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Paper' })).toHaveProperty('checked', true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(madeFor()).toEqual(['Paper']);
  });

  it('choose items: search, category, select all shown, clear', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('radio', { name: M.chosen }));
    fireEvent.change(screen.getByLabelText(M.search), { target: { value: 'tn-' } });
    expect(
      screen
        .getAllByRole('checkbox')
        .map((b) => b.getAttribute('aria-label') ?? b.parentElement?.textContent),
    ).toEqual(['Toner · TN-1']);
    fireEvent.change(screen.getByLabelText(M.search), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(M.category), {
      target: { value: 'catAAAAAAAAAAAAAAAA1' },
    });
    fireEvent.click(screen.getByRole('button', { name: M.selectShown }));
    expect(screen.getByText(M.chosenCount(1))).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(madeFor()).toEqual(['Black ink']);
    fireEvent.click(screen.getByRole('button', { name: M.clear }));
    expect(screen.getByText(M.chosenCount(0))).toBeTruthy();
  });

  it('nothing chosen: says so, and makes nothing', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('radio', { name: M.chosen }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(screen.getByText(M.noneChosen)).toBeTruthy();
    expect(state.build).not.toHaveBeenCalled();
  });

  it('start at label: a sheet position from 1 to 30; single labels ignore it', async () => {
    await renderView();
    fireEvent.change(screen.getByLabelText(M.startAt), { target: { value: '31' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(screen.getByText(M.startAtError)).toBeTruthy();
    expect(state.build).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(M.startAt), { target: { value: '29' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(optionsOf().startAt).toBe(29);
    fireEvent.click(screen.getByRole('radio', { name: M.single }));
    expect(screen.queryByLabelText(M.startAt)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(optionsOf().format.id).toBe('single2x1');
  });

  it('a failure says so; no file is saved', async () => {
    state.build.mockRejectedValue(new Error('boom'));
    await renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: M.make }));
      await Promise.resolve();
    });
    expect(screen.getByText(M.failed)).toBeTruthy();
    expect(state.save).not.toHaveBeenCalled();
  });

  it('loading, a load error, and a company with no items', async () => {
    state.items = { state: 'loading', loaded: 500 };
    const loading = await renderView();
    expect(screen.getByRole('status').textContent).toBe(M.loading(500));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    loading.unmount();
    state.items = { state: 'error' };
    const failed = await renderView();
    expect(screen.getByText(M.loadFailed)).toBeTruthy();
    failed.unmount();
    state.items = { state: 'ready', items: [], capped: false };
    await renderView();
    expect(screen.getByText(M.noItems)).toBeTruthy();
  });

  it('readStartAt', () => {
    expect(readStartAt('1')).toBe(1);
    expect(readStartAt(' 30 ')).toBe(30);
    for (const bad of ['0', '31', '1.5', '', 'x', '-1']) expect(readStartAt(bad)).toBeNull();
  });

  it('no axe violations, with the checklist open', async () => {
    const { container } = await renderView();
    fireEvent.click(screen.getByRole('radio', { name: M.chosen }));
    await expectNoAxeViolations(container);
  });
});
