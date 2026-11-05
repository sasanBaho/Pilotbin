import {
  IMPORT_COMMIT_STALL_MS,
  type GetEntitlementResult,
  type ImportJobDoc,
  type ImportJobResult,
} from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import { rememberDecimalAnswer } from '../import-draft';
import { JOB_ID, jobFixture, summaryFixture, tsAt } from '../import-fixtures.testkit';

/** The commit's screens (D-159 §6–§8): confirm, progress, Stop and Resume, the result. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const VIEWER = vi.hoisted(() => 'viewerUid000000000000000001');

const listener = vi.hoisted(() => {
  const fake: { value: unknown } = { value: { state: 'none' } };
  return fake;
});
const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  api: {
    commitImport: vi.fn(),
    resumeImport: vi.fn(),
    cancelImport: vi.fn(),
    runPreview: vi.fn(),
  },
  reads: { fetchRowsPage: vi.fn() },
  report: vi.fn(),
}));

vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: VIEWER }, emailVerified: true }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => state.params,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock('../queries/use-import-job', () => ({ useImportJob: () => listener.value }));
vi.mock('../../catalog/queries/use-custom-fields', () => ({
  useCustomFields: () => ({ state: 'ready', active: [], archived: [] }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme', timeZone: 'UTC', currency: 'USD' }),
}));
vi.mock('../api/imports-client', () => state.api);
vi.mock('../queries/import-reads', () => state.reads);
vi.mock('../download-report', () => ({ saveProblemReport: state.report }));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));

import { ImportJobView } from './import-job-view';

const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});
const renderView = (mode: 'full' | 'read_only' = 'full') =>
  render(
    <CompanyContext value={{ companyId: C, role: 'manager' }}>
      <EntitlementContext value={{ entitlement: entitlement(mode), refresh: vi.fn() }}>
        <ImportJobView />
      </EntitlementContext>
    </CompanyContext>,
  );
const atJob = (job: ImportJobDoc) => {
  listener.value = { state: 'ready', job };
};
const failure = (code: string) => new Error(`${code} [400]`);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });

const CONFIG = {
  sheetName: 'Stock',
  headerRow: 1,
  mapping: { name: 0, sku: 1 },
  matchKey: 'sku' as const,
  existing: 'update' as const,
  createNew: true,
  quantityMode: 'set' as const,
  decimalSeparator: ',' as const,
  unknownRefs: 'create' as const,
};
const previewed = (extra: Partial<ImportJobDoc> = {}) =>
  jobFixture({
    status: 'preview_ready',
    previewAt: tsAt(Date.now()),
    config: CONFIG,
    summary: summaryFixture({
      new: 45,
      updated: 120,
      problem: 12,
      quantityChanges: 120,
      newReferences: { category: ['Paint'], supplier: ['Acme', 'Bolt', 'Delta'], location: [] },
    }),
    ...extra,
  });
/** The preview's summary, which `previewed()` always sets. */
const summaryWith = () => {
  const summary = previewed().summary;
  if (summary === undefined) throw new Error('no summary');
  return summary;
};
const PROGRESS = { nextDoc: 3, docsTotal: 5, applied: 580, skipped: 0, conflicts: 15, failed: 5 };
const committing = (extra: Partial<ImportJobDoc> = {}) =>
  previewed({
    status: 'committing',
    committedAt: tsAt(Date.now()),
    committedByName: 'Sam Lee',
    progressAt: tsAt(Date.now()),
    summary: summaryFixture({ new: 400, updated: 600 }),
    progress: PROGRESS,
    ...extra,
  });
const RESULT: ImportJobResult = {
  created: 45,
  updated: 118,
  changedMeanwhile: 2,
  notImported: 14,
  lowCount: 4,
  outCount: 1,
  items: [
    { itemId: 'itemPrimerAAAAAAAAA1', itemName: 'Primer 1 L', quantity: 2, minQuantity: 5 },
    { itemId: 'itemGlovesAAAAAAAAA1', itemName: 'Gloves', quantity: 0, minQuantity: null },
  ],
  notApplied: [
    { rowNo: 12, label: 'Masking tape', status: 'conflict', problem: { code: 'ROW_CHANGED' } },
    {
      rowNo: 30,
      label: 'Brush 2"',
      status: 'failed',
      problem: { code: 'ROW_SKU_TAKEN', column: 'SKU', value: 'BR-2' },
    },
  ],
  reportRows: 16,
};

beforeEach(() => {
  state.params = new URLSearchParams({ job: JOB_ID, company: C });
  listener.value = { state: 'none' };
  for (const fn of [...Object.values(state.api), ...Object.values(state.reads), state.report]) {
    fn.mockReset();
  }
  state.reads.fetchRowsPage.mockResolvedValue(null);
  sessionStorage.clear();
});

describe('Import… and the confirm sheet (D-159 §6)', () => {
  it('the plain summary, the mode in its own words, then commitImport', async () => {
    rememberDecimalAnswer(JOB_ID, ',');
    atJob(previewed({ summary: { ...summaryWith(), decimalAsk: '1,500' } }));
    state.api.commitImport.mockResolvedValue({ jobId: JOB_ID, status: 'committing' });
    const { container } = renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Import…' }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByRole('heading', { name: 'Import 165 items?' })).toBeTruthy();
    expect(
      within(sheet)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '45 new items and 120 updates.',
      'Stock quantities will change for 120 items: the file’s numbers replace them.',
      'New items start with the file’s quantity.',
      '1 new category and 3 new suppliers will be added.',
      '12 rows with problems won’t be imported.',
    ]);
    expect(
      within(sheet).getByText(
        'Items are imported in order; you can leave this page. Each change is recorded in the item’s History.',
      ),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
      await Promise.resolve();
    });
    expect(state.api.commitImport).toHaveBeenCalledWith(C, JOB_ID, expect.any(String));
  });

  it('off until the decimal question is answered in this visit', async () => {
    // Another import: the first test answered for JOB_ID in this visit (kept in memory too).
    state.params = new URLSearchParams({ job: 'OtherJobOtherJob0001', company: C });
    atJob(previewed({ summary: { ...summaryWith(), decimalAsk: '1,500' } }));
    renderView();
    const open = await screen.findByRole<HTMLButtonElement>('button', { name: 'Import…' });
    expect(open.disabled).toBe(true);
    expect(
      screen.getByText('Answer the question about decimals: choose Change options.'),
    ).toBeTruthy();
  });

  it.each([
    [{ summary: summaryFixture({ new: 0, updated: 0, unchanged: 3 }) }, 'Nothing to import'],
    [{ summary: summaryFixture({ new: 45, planRoom: 40 }) }, 'Your plan has room for 40'],
    [{ previewAt: tsAt(Date.now() - 25 * 3_600_000) }, 'This preview is over a day old'],
  ])('off, with why: %#', async (extra, why) => {
    atJob(previewed(extra));
    renderView();
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Import…' })).disabled,
    ).toBe(true);
    expect(screen.getByText(new RegExp(why))).toBeTruthy();
  });

  it('read-only: off', async () => {
    atJob(previewed());
    renderView('read_only');
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Import…' })).disabled,
    ).toBe(true);
  });

  it('the plan filled since the preview: says so; nothing else changes', async () => {
    atJob(previewed());
    state.api.commitImport.mockRejectedValue(failure('PLAN_LIMIT_EXCEEDED'));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Import…' }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' }));
      await Promise.resolve();
    });
    expect(
      await within(screen.getByRole('dialog')).findByText(
        'Your plan’s item limit was reached since the preview.',
      ),
    ).toBeTruthy();
  });
});

describe('progress (D-159 §7)', () => {
  it('rows done of the rows to import, the bar, what went wrong so far; no Resume', () => {
    atJob(committing());
    const { container } = renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Importing' })).toBeTruthy();
    expect(screen.getAllByText('Imported 600 of 1,000 rows').length).toBeGreaterThan(0);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60');
    expect(screen.getByText('15 changed meanwhile · 5 not imported')).toBeTruthy();
    expect(screen.getByText('It keeps going if you leave this page.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    // The live region speaks once now; not again within 10 s of the same quarter.
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('Imported 600 of 1,000 rows');
  });

  it('Stop import: confirmed, says what stays, then cancelImport', async () => {
    atJob(committing());
    state.api.cancelImport.mockResolvedValue({ jobId: JOB_ID, status: 'cancelled' });
    renderView();
    fireEvent.click(button('Stop import'));
    const sheet = screen.getByRole('dialog');
    expect(
      within(sheet).getByText(
        'The 600 rows already imported stay. The other 400 rows won’t be imported.',
      ),
    ).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Keep importing' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Stop import' }));
      await Promise.resolve();
    });
    expect(state.api.cancelImport).toHaveBeenCalledWith(C, JOB_ID, expect.any(String));
  });

  it('nothing moved for 15 minutes: says so, and Resume', async () => {
    atJob(committing({ progressAt: tsAt(Date.now() - IMPORT_COMMIT_STALL_MS - 1000) }));
    state.api.resumeImport.mockResolvedValue({ jobId: JOB_ID, status: 'committing' });
    renderView();
    expect(screen.getByText('This import hasn’t moved for 15 minutes.')).toBeTruthy();
    // Not "It keeps going if you leave this page." (the 6b review).
    expect(
      screen.getByText('It may have stopped. Resume continues it from where it got to.'),
    ).toBeTruthy();
    expect(screen.queryByText('It keeps going if you leave this page.')).toBeNull();
    await act(async () => {
      fireEvent.click(button('Resume'));
      await Promise.resolve();
    });
    expect(state.api.resumeImport).toHaveBeenCalledWith(C, JOB_ID, expect.any(String));
  });

  it('paused: why, in words, and Resume with who it will run as', () => {
    atJob(committing({ status: 'paused', progress: { ...PROGRESS, pausedReason: 'committer' } }));
    renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Import paused' })).toBeTruthy();
    expect(
      screen.getByText(
        'Paused because Sam Lee stopped being a manager while it ran. Any manager can resume it.',
      ),
    ).toBeTruthy();
    const resume = button('Resume');
    expect(resume.disabled).toBe(false);
    expect(
      document.getElementById(resume.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('You’ll be shown as the person importing.');
  });

  it('paused because the viewer stopped being a manager meanwhile: it says “you”', () => {
    atJob(
      committing({
        status: 'paused',
        committedBy: VIEWER,
        committedByName: 'Morgan Manager',
        progress: { ...PROGRESS, pausedReason: 'committer' },
      }),
    );
    renderView();
    expect(
      screen.getByText(
        'Paused because you stopped being a manager while it ran. Resume to continue.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Morgan Manager stopped/)).toBeNull();
  });

  it('paused in a read-only company: Resume and Stop are off', () => {
    atJob(committing({ status: 'paused', progress: { ...PROGRESS, pausedReason: 'read_only' } }));
    renderView('read_only');
    expect(button('Resume').disabled).toBe(true);
    expect(button('Stop import').disabled).toBe(true);
  });

  it('a refused resume says why', async () => {
    atJob(committing({ status: 'paused', progress: { ...PROGRESS, pausedReason: 'retries' } }));
    state.api.resumeImport.mockRejectedValue(failure('IMPORT_NOT_READY'));
    renderView();
    fireEvent.click(button('Resume'));
    expect(await screen.findByText(/moved on/)).toBeTruthy();
  });
});

describe('the result (D-159 §8)', () => {
  it('the counts, what is low or out, the rows not applied, and the report', async () => {
    atJob(
      committing({
        status: 'completed_with_errors',
        completedAt: tsAt(Date.UTC(2026, 10, 4, 14, 9)),
        result: RESULT,
      }),
    );
    state.report.mockResolvedValue(undefined);
    const { container } = renderView();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Import finished with problems' }),
    ).toBeTruthy();
    expect(screen.getByText('Sam Lee · Wed 4 Nov, 14:09')).toBeTruthy();
    const tiles = within(screen.getByRole('region', { name: 'What happened' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(tiles).toEqual(['45new', '118updated', '2changed meanwhile', '14not imported']);
    expect(screen.getByRole('heading', { name: '4 items are now low, 1 is out' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Show low items' }).getAttribute('href')).toContain(
      'show=low',
    );
    expect(screen.getByRole('link', { name: 'Primer 1 L' }).getAttribute('href')).toContain(
      'item=itemPrimerAAAAAAAAA1',
    );
    expect(screen.getByText('— 2 (min 5)')).toBeTruthy();
    expect(screen.getByText('— out')).toBeTruthy();
    // Two parts whose counts are the tiles' (the 6b review): changed meanwhile apart from not
    // imported. The fixture's preview had no problem rows, so all 14 were refused at the commit.
    const changed = screen
      .getByRole('heading', { name: 'Changed meanwhile · 2' })
      .closest('section');
    const notImported = screen
      .getByRole('heading', { name: 'Not imported · 14' })
      .closest('section');
    expect(
      within(changed as HTMLElement).getByText(
        'Row 12 · Masking tape: Someone updated this item after the preview.',
      ),
    ).toBeTruthy();
    expect(
      within(changed as HTMLElement).getByText('…and 1 more in the problem report.'),
    ).toBeTruthy();
    expect(
      within(notImported as HTMLElement).getByText(
        'Row 30 · Brush 2": SKU: “BR-2” is already used by another item.',
      ),
    ).toBeTruthy();
    expect(
      within(notImported as HTMLElement).getByText(
        '…and 13 more: download the problem report below to see them all.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Rows changed meanwhile were left as they were. They are counted apart from rows not imported.',
      ),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
    await act(async () => {
      fireEvent.click(button('Download problem report'));
      await Promise.resolve();
    });
    expect(state.report).toHaveBeenCalledWith(C, JOB_ID);
  });

  it('Not imported lists the preview’s problem rows with their reasons (one read)', async () => {
    atJob(
      committing({
        status: 'completed_with_errors',
        summary: summaryFixture({ new: 1, updated: 2, problem: 2 }),
        result: {
          ...RESULT,
          changedMeanwhile: 1,
          notImported: 2,
          notApplied: [RESULT.notApplied[0] as ImportJobResult['notApplied'][number]],
        },
      }),
    );
    state.reads.fetchRowsPage.mockResolvedValue({
      kind: 'rows',
      outcome: 'problem',
      rows: [
        {
          rowNo: 5,
          cells: [{ column: 0, value: 'Brush 2"' }],
          changes: [],
          problems: [{ code: 'ROW_DUPLICATE_IN_FILE', reason: 'sku', value: 'BR-2', rows: [6] }],
        },
        {
          rowNo: 6,
          cells: [{ column: 0, value: 'Brush again' }],
          changes: [],
          problems: [{ code: 'ROW_DUPLICATE_IN_FILE', reason: 'sku', value: 'BR-2', rows: [5] }],
        },
      ],
    });
    renderView();
    const tiles = within(screen.getByRole('region', { name: 'What happened' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(tiles).toContain('1changed meanwhile');
    expect(tiles).toContain('2not imported');
    const notImported = screen
      .getByRole('heading', { name: 'Not imported · 2' })
      .closest('section');
    const box = within(notImported as HTMLElement);
    expect(
      await box.findByText(
        'Row 5 · Brush 2": Same SKU (BR-2) as row 6. Neither row will be imported.',
      ),
    ).toBeTruthy();
    expect(
      box.getByText('Row 6 · Brush again: Same SKU (BR-2) as row 5. Neither row will be imported.'),
    ).toBeTruthy();
    expect(state.reads.fetchRowsPage).toHaveBeenCalledWith({}, C, JOB_ID, 'problem', 0);
    // All of them listed: no "…and N more".
    expect(box.queryByText(/more: download/)).toBeNull();
  });

  it('the problem rows can’t be read: it says where to find them', async () => {
    atJob(
      committing({
        status: 'completed_with_errors',
        summary: summaryFixture({ new: 1, problem: 2 }),
        result: { ...RESULT, changedMeanwhile: 0, notImported: 2, notApplied: [] },
      }),
    );
    state.reads.fetchRowsPage.mockRejectedValue(new Error('offline'));
    renderView();
    expect(
      await screen.findByText('Download the problem report below to see which rows and why.'),
    ).toBeTruthy();
  });

  it('a clean import: no shortage, no list, no report', () => {
    const clean: ImportJobResult = {
      ...RESULT,
      changedMeanwhile: 0,
      notImported: 0,
      lowCount: 0,
      outCount: 0,
      items: [],
      notApplied: [],
    };
    const noReport: ImportJobResult = Object.fromEntries(
      Object.entries(clean).filter(([key]) => key !== 'reportRows'),
    ) as ImportJobResult;
    atJob(
      committing({
        status: 'completed',
        summary: summaryFixture({ new: 45, updated: 118 }),
        result: noReport,
      }),
    );
    renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Import finished' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download problem report' })).toBeNull();
    expect(screen.queryByText(/now low|is out/)).toBeNull();
    expect(screen.getByRole('link', { name: 'View items' })).toBeTruthy();
  });

  it('stopped mid-way: what stays, from the progress', () => {
    atJob(committing({ status: 'cancelled', cancelledAt: tsAt(Date.now()) }));
    renderView();
    expect(screen.getByRole('heading', { level: 1, name: 'Import stopped' })).toBeTruthy();
    expect(screen.getByText('What was imported before you stopped it stays.')).toBeTruthy();
    const tiles = within(screen.getByRole('region', { name: 'What happened' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(tiles).toEqual(['580imported', '15changed meanwhile', '5not imported']);
  });
});
