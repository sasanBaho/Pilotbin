import type { GetEntitlementResult, ImportJobDoc } from '@pilotbin/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import {
  JOB_ID,
  jobFixture,
  rowFixture,
  sheetDocFixture,
  sheetFixture,
  summaryFixture,
  tsAt,
} from '../import-fixtures.testkit';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/** What the job listener answers: none, or a job (its own object so it can be any state). */
const listener = vi.hoisted(() => {
  const fake: { value: unknown } = { value: { state: 'none' } };
  return fake;
});
const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
  jobCalls: 0,
  api: {
    createImportJob: vi.fn(),
    startParse: vi.fn(),
    cancelImport: vi.fn(),
    runPreview: vi.fn(),
    saveImportTemplate: vi.fn(),
    deleteImportTemplate: vi.fn(),
    downloadImportReport: vi.fn(),
  },
  reads: {
    fetchSheetPreview: vi.fn(),
    fetchSavedMappings: vi.fn(),
    fetchRowsPage: vi.fn(),
    fetchPastImports: vi.fn(),
  },
  report: vi.fn(),
  uploads: [] as string[],
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => state.params,
  useRouter: () => ({ replace: state.replace, push: state.push }),
}));
vi.mock('../queries/use-import-job', () => ({
  useImportJob: () => {
    state.jobCalls += 1;
    return listener.value;
  },
}));
vi.mock('../../catalog/queries/use-custom-fields', () => ({
  useCustomFields: () => ({ state: 'ready', active: [], archived: [] }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme', timeZone: 'UTC', currency: 'USD' }),
}));
vi.mock('../api/imports-client', () => state.api);
vi.mock('../queries/import-reads', () => state.reads);
vi.mock('../download-report', () => ({ saveProblemReport: state.report }));
vi.mock('../../../lib/firebase/client', () => ({
  getDb: () => ({}),
  getStorageClient: () => ({}),
}));
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, path: string) => path,
  uploadBytesResumable: (path: string) => ({
    on: (_e: string, _n: unknown, _f: unknown, done: () => void) => {
      state.uploads.push(path);
      done();
    },
  }),
}));

import { ImportJobView } from './import-job-view';

const entitlement = (accessMode: 'full' | 'read_only'): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('deactivated' as const) : null,
    subscriptionStatus: 'trialing',
    trialEndsAt: Date.now(),
    showTrialBanner: false,
  } satisfies GetEntitlementResult,
});

function renderView(role: 'manager' | 'employee' = 'manager', mode: 'full' | 'read_only' = 'full') {
  return render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: entitlement(mode), refresh: vi.fn() }}>
        <ImportJobView />
      </EntitlementContext>
    </CompanyContext>,
  );
}

const atJob = (job: ImportJobDoc) => {
  state.params = new URLSearchParams({ job: JOB_ID, company: C });
  listener.value = { state: 'ready', job };
};
const failure = (code: string, details?: object) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });
const chooseFile = (file: File) => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('no file input');
  fireEvent.change(input, { target: { files: [file] } });
};
const radio = (name: RegExp) => screen.getByRole('radio', { name });
const PREVIEW_AT = Date.UTC(2026, 10, 4, 12);

beforeEach(() => {
  state.params = new URLSearchParams({ company: C });
  listener.value = { state: 'none' };
  state.jobCalls = 0;
  state.uploads.length = 0;
  for (const fn of [
    ...Object.values(state.api),
    ...Object.values(state.reads),
    state.replace,
    state.push,
    state.report,
  ]) {
    fn.mockReset();
  }
  state.reads.fetchSheetPreview.mockResolvedValue(sheetDocFixture());
  state.reads.fetchSavedMappings.mockResolvedValue([]);
  state.reads.fetchRowsPage.mockResolvedValue(null);
  vi.useRealTimers();
});

describe('who sees it (D-159 §2)', () => {
  it('an employee gets the notice and nothing is read', () => {
    renderView('employee');
    expect(screen.getByText('Only managers can import.')).toBeTruthy();
    expect(state.jobCalls).toBe(0);
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe('File (D-159 §5.1)', () => {
  it('starts here with no job; the heading takes focus; the limits are said', async () => {
    const { container } = renderView();
    const heading = screen.getByRole('heading', { level: 1, name: 'Choose a file' });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText('Step 1 of 5 · File')).toBeTruthy();
    expect(screen.getByText('An .xlsx or .csv file, up to 5 MB and 5,000 rows.')).toBeTruthy();
    expect(screen.getByLabelText(/Choose a file/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('a wrong kind is refused in the browser, with no call', () => {
    renderView();
    chooseFile(new File(['x'], 'old.xls'));
    expect(screen.getByRole('alert').textContent).toMatch(/Choose an \.xlsx or \.csv file/);
    expect(state.api.createImportJob).not.toHaveBeenCalled();
  });

  it('a good file: the job, its ID in the URL, the upload, the read', async () => {
    state.api.createImportJob.mockResolvedValue({
      jobId: JOB_ID,
      status: 'uploaded',
      upload: {
        path: `importFiles/${C}/${JOB_ID}/source`,
        maxBytes: 5_242_880,
        contentType: 'text/csv',
        expiresAt: Date.now() + 600_000,
      },
    });
    state.api.startParse.mockResolvedValue({ jobId: JOB_ID, status: 'needs_mapping' });
    renderView();
    await act(async () => {
      chooseFile(new File(['a,b'], 'stock.csv'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(state.api.startParse).toHaveBeenCalled();
    });
    expect(state.replace).toHaveBeenCalledWith(expect.stringContaining(`job=${JOB_ID}`));
    expect(state.uploads).toEqual([`importFiles/${C}/${JOB_ID}/source`]);
  });

  it('a retry of the same file keeps its job: same request, and never cancels its own upload', async () => {
    state.api.createImportJob.mockResolvedValue({
      jobId: JOB_ID,
      status: 'uploaded',
      upload: {
        path: `importFiles/${C}/${JOB_ID}/source`,
        maxBytes: 5_242_880,
        contentType: 'text/csv',
        expiresAt: Date.now() + 600_000,
      },
    });
    state.api.startParse.mockRejectedValueOnce(failure('INTERNAL'));
    state.api.startParse.mockResolvedValue({ jobId: JOB_ID, status: 'needs_mapping' });
    const file = new File(['a,b'], 'stock.csv');
    const view = renderView();
    await act(async () => {
      chooseFile(file);
      await Promise.resolve();
    });
    await screen.findByRole('alert');
    // The URL now names the job, which the listener shows as uploaded.
    atJob(jobFixture({ status: 'uploaded' }));
    view.rerender(
      <CompanyContext value={{ companyId: C, role: 'manager' }}>
        <EntitlementContext value={{ entitlement: entitlement('full'), refresh: vi.fn() }}>
          <ImportJobView />
        </EntitlementContext>
      </CompanyContext>,
    );
    expect(screen.queryByText('The upload didn’t finish. Choose the file again.')).toBeNull();
    await act(async () => {
      chooseFile(file);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(state.api.startParse).toHaveBeenCalledTimes(2);
    });
    expect(state.api.cancelImport).not.toHaveBeenCalled();
    const [first, second] = state.api.createImportJob.mock.calls.map((c: unknown[]) => c[1]);
    expect(second).toBe(first);
  });

  it('another import open: says so and offers it', async () => {
    const other = 'OtherOtherOtherOther';
    state.api.createImportJob.mockRejectedValue(failure('IMPORT_IN_PROGRESS', { jobId: other }));
    renderView();
    await act(async () => {
      chooseFile(new File(['a,b'], 'stock.csv'));
      await Promise.resolve();
    });
    await screen.findByText('Another import is in progress.');
    const link = screen.getByRole('link', { name: 'Open it' });
    expect(link.getAttribute('href')).toContain(`job=${other}`);
  });

  it('parsing: “Reading the file…”', () => {
    atJob(jobFixture({ status: 'parsing' }));
    renderView();
    expect(screen.getByRole('status').textContent).toContain('Reading the file…');
  });

  it('failed: the stored reason, and another file can be chosen', () => {
    atJob(jobFixture({ status: 'failed', errorCode: 'IMPORT_FILE_PROTECTED' }));
    renderView();
    expect(screen.getByText(/password-protected/)).toBeTruthy();
    expect(document.querySelector('input[type="file"]')).not.toBeNull();
  });

  it('an upload a reload lost: cancelled before a new job starts', async () => {
    atJob(jobFixture({ status: 'uploaded' }));
    state.api.cancelImport.mockResolvedValue({ jobId: JOB_ID, status: 'cancelled' });
    state.api.createImportJob.mockRejectedValue(failure('INTERNAL'));
    renderView();
    expect(screen.getByText('The upload didn’t finish. Choose the file again.')).toBeTruthy();
    await act(async () => {
      chooseFile(new File(['a,b'], 'stock.csv'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(state.api.createImportJob).toHaveBeenCalled();
    });
    expect(state.api.cancelImport).toHaveBeenCalledWith(C, JOB_ID, expect.any(String));
  });

  it('read-only: the picker is off, with why', () => {
    renderView('manager', 'read_only');
    expect(screen.getByRole('alert').textContent).toBe(
      'This company is deactivated, so importing is turned off.',
    );
    expect(document.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(true);
  });
});

describe('Sheet, Columns and Options (D-159 §5.2–§5.4)', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('one sheet starts on Columns, with the suggestions marked', async () => {
    atJob(jobFixture());
    const { container } = renderView();
    const name = await screen.findByLabelText<HTMLSelectElement>('Name');
    expect(screen.getByRole('heading', { level: 1, name: 'Match the columns' })).toBeTruthy();
    expect(screen.getByText('Step 3 of 5 · Columns')).toBeTruthy();
    expect(name.value).toBe('0');
    expect(screen.getAllByText('Suggested').length).toBe(4);
    expect(screen.getByText('From the file: Primer 1 L · Gloves · Tape')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('a column chosen for another target moves there; the first says so', async () => {
    atJob(jobFixture());
    renderView();
    const description = await screen.findByLabelText<HTMLSelectElement>('Description');
    expect(within(description).getByRole('option', { name: 'Name (used for Name)' })).toBeTruthy();
    fireEvent.change(description, { target: { value: '0' } });
    expect(description.value).toBe('0');
    expect(screen.getByLabelText<HTMLSelectElement>('Name').value).toBe('');
  });

  it('more than one sheet starts on Sheet; another heading row suggests again', async () => {
    atJob(
      jobFixture({ sheets: [sheetFixture(), sheetFixture({ name: 'Old', previewed: false })] }),
    );
    renderView();
    await screen.findByRole('cell', { name: 'Primer 1 L' });
    expect(screen.getByRole('heading', { level: 1, name: 'Choose the sheet' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('My headings are in row'), { target: { value: '2' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { level: 1, name: 'Match the columns' });
    expect(screen.queryAllByText('Suggested')).toHaveLength(0);
  });

  it('Options: no quantity mode chosen, and Run preview is off until one is', async () => {
    atJob(jobFixture());
    const { container } = renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByRole('radio', { name: /Replace the quantity/ });
    expect(screen.getByRole('heading', { level: 1, name: 'Choose how to import' })).toBeTruthy();
    for (const name of [/Replace the quantity/, /Add to the quantity/, /Don’t change quantities/]) {
      expect((radio(name) as HTMLInputElement).checked).toBe(false);
    }
    expect((radio(/^SKU$/) as HTMLInputElement).checked).toBe(true);
    expect((radio(/^Update them$/) as HTMLInputElement).checked).toBe(true);
    const run = screen.getByRole('button', { name: 'Run preview' });
    expect((run as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Choose how quantities are imported.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('the decimal question: asked with nothing chosen, and its answer is sent', async () => {
    atJob(jobFixture());
    state.api.runPreview.mockResolvedValue({ jobId: JOB_ID, status: 'preview_ready' });
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(radio(/Replace the quantity/));
    const decimals = radio(/^Decimals: 1,500/);
    const thousands = radio(/^Thousands: 1,500 is 1500/);
    expect((decimals as HTMLInputElement).checked).toBe(false);
    expect((thousands as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('Answer the question about decimals.')).toBeTruthy();
    fireEvent.click(thousands);
    const run = screen.getByRole('button', { name: 'Run preview' });
    await act(async () => {
      fireEvent.click(run);
      await Promise.resolve();
    });
    expect(state.api.runPreview).toHaveBeenCalledWith(
      C,
      JOB_ID,
      expect.any(String),
      expect.objectContaining({
        sheetName: 'Stock',
        headerRow: 1,
        quantityMode: 'set',
        decimalSeparator: '.',
        mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
      }),
    );
  });

  it('read-only: the steps stay readable, Run preview and Cancel import are off with why', async () => {
    atJob(jobFixture());
    renderView('manager', 'read_only');
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(radio(/Don’t change quantities/));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Run preview' }).disabled).toBe(
      true,
    );
    expect(
      screen.getAllByText('This company is deactivated, so importing is turned off.').length,
    ).toBeGreaterThan(0);
    // Cancel import stays visible, off, with why tied to it.
    const cancel = screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel import' });
    expect(cancel.disabled).toBe(true);
    const reason = document.getElementById(cancel.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('This company is deactivated, so importing is turned off.');
  });

  it('a refused preview says why in words', async () => {
    atJob(jobFixture());
    state.api.runPreview.mockRejectedValue(failure('RATE_LIMITED'));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(radio(/Don’t change quantities/));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run preview' }));
      await Promise.resolve();
    });
    expect((await screen.findByRole('alert')).textContent).not.toContain('RATE_LIMITED');
  });

  it('Cancel import: confirmed, then Past imports', async () => {
    atJob(jobFixture());
    state.api.cancelImport.mockResolvedValue({ jobId: JOB_ID, status: 'cancelled' });
    renderView();
    // A visible Cancel import, no "⋯" menu (owner, 6a review).
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel import' }));
    const sheet = screen.getByRole('dialog');
    expect(within(sheet).getByText('Nothing has been imported yet.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel import' }));
      await Promise.resolve();
    });
    expect(state.api.cancelImport).toHaveBeenCalledWith(C, JOB_ID, expect.any(String));
    await waitFor(() => {
      expect(state.push).toHaveBeenCalledWith(expect.stringContaining('/c/items/import/'));
    });
  });
});

describe('Preview (D-159 §5.5)', () => {
  const previewed = (extra: Partial<ImportJobDoc> = {}) =>
    jobFixture({
      status: 'preview_ready',
      previewAt: tsAt(Date.now()),
      config: {
        sheetName: 'Stock',
        headerRow: 1,
        mapping: { name: 0, sku: 1 },
        matchKey: 'sku',
        existing: 'update',
        createNew: true,
        quantityMode: 'set',
        decimalSeparator: '.',
        unknownRefs: 'create',
      },
      summary: summaryFixture({
        new: 1,
        updated: 1,
        problem: 1,
        newReferences: { category: [], supplier: ['Acme'], location: [] },
      }),
      ...extra,
    });

  it('counts, new names, and the first page of the first outcome', async () => {
    atJob(previewed());
    state.reads.fetchRowsPage.mockResolvedValue({
      kind: 'rows',
      outcome: 'new',
      rows: [
        rowFixture({
          changes: [
            { field: 'name', from: null, to: 'Primer 1 L' },
            { field: 'quantity', mode: 'set', from: 0, to: 12 },
          ],
        }),
      ],
    });
    const { container } = renderView();
    await screen.findByText('Row 2 · Primer 1 L');
    expect(screen.getByText('Quantity: 12')).toBeTruthy();
    expect(screen.getByText('1 new supplier will be added: Acme')).toBeTruthy();
    expect(state.reads.fetchRowsPage).toHaveBeenCalledWith({}, C, JOB_ID, 'new', 0);
    expect(screen.getByRole('button', { name: 'New 1' }).getAttribute('aria-pressed')).toBe('true');
    await expectNoAxeViolations(container);
  });

  it('a problem row says its problem in words: what is duplicated, and what happens', async () => {
    atJob(previewed());
    state.reads.fetchRowsPage.mockResolvedValue({
      kind: 'rows',
      outcome: 'problem',
      rows: [
        rowFixture({
          rowNo: 3,
          problems: [{ code: 'ROW_DUPLICATE_IN_FILE', rows: [6], reason: 'sku', value: 'GL-1' }],
        }),
      ],
    });
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Problems 1' }));
    await screen.findByText('⚠ Same SKU (GL-1) as row 6. Neither row will be imported.');
  });

  it('the problem report downloads; it isn’t offered without problems', async () => {
    atJob(previewed());
    state.report.mockResolvedValue(undefined);
    renderView();
    const download = await screen.findByRole('button', { name: 'Download problem report' });
    await act(async () => {
      fireEvent.click(download);
      await Promise.resolve();
    });
    expect(state.report).toHaveBeenCalledWith(C, JOB_ID);
  });

  it('no report button without problems', async () => {
    atJob(previewed({ summary: summaryFixture({ new: 2 }) }));
    renderView();
    await screen.findByRole('heading', { level: 1, name: 'Preview' });
    expect(screen.queryByRole('button', { name: 'Download problem report' })).toBeNull();
  });

  it('over the plan: says how much room there is', async () => {
    atJob(previewed({ summary: summaryFixture({ new: 45, planRoom: 40 }) }));
    renderView();
    await screen.findByText('Your plan has room for 40 more items; this file adds 45.');
  });

  it('over a day old: says so, and Run it again reruns the same config', async () => {
    atJob(previewed({ previewAt: tsAt(PREVIEW_AT - 25 * 3_600_000) }));
    state.api.runPreview.mockResolvedValue({ jobId: JOB_ID, status: 'preview_ready' });
    renderView();
    await screen.findByText('This preview is over a day old. Run it again to see the latest.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run it again' }));
      await Promise.resolve();
    });
    expect(state.api.runPreview).toHaveBeenCalledWith(
      C,
      JOB_ID,
      expect.any(String),
      previewed().config,
    );
  });

  it('Change options goes back with the stored choices; the mode is kept', async () => {
    atJob(previewed());
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Change options' }));
    await screen.findByRole('radio', { name: /Replace the quantity/ });
    expect(screen.getByRole('heading', { level: 1, name: 'Choose how to import' })).toBeTruthy();
    expect((radio(/Replace the quantity/) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the preview' }));
    await screen.findByRole('heading', { level: 1, name: 'Preview' });
  });

  it('read-only: the preview stays readable; Change options is off', async () => {
    atJob(previewed());
    renderView('manager', 'read_only');
    await screen.findByRole('heading', { level: 1, name: 'Preview' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Change options' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole('button', { name: 'Download problem report' })).toBeTruthy();
  });
});

describe('after the preview (slice 6b)', () => {
  it('a running or finished import says so, for now', () => {
    atJob(jobFixture({ status: 'committing' }));
    renderView();
    expect(screen.getByText(/This import is running/)).toBeTruthy();
  });

  it('a cancelled import offers a new one', () => {
    atJob(jobFixture({ status: 'cancelled' }));
    renderView();
    expect(screen.getByText('This import was cancelled.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Start a new import' })).toBeTruthy();
  });
});
