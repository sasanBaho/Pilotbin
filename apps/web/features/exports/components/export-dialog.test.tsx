import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { EXPORT_MESSAGES, exportMessage } from '../export-text';
import { ExportButton } from './export-button';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const state = vi.hoisted(() => ({
  exportData: vi.fn(),
  saved: [] as Array<[string, string]>,
}));
vi.mock('../api/exports-client', () => ({ exportData: state.exportData }));
vi.mock('../save-export', () => ({
  saveExport: (content: string, name: string) => {
    state.saved.push([content, name]);
  },
}));

const RESULT = {
  fileName: 'Pilotbin-Acme-2026-11-09.xlsx',
  contentBase64: 'UEsDBA==',
  itemRows: 3,
  historyRows: 0,
};

/** A callable failure as the Firebase client gives it: "CODE [status]", maybe with details. */
const failure = (code: string, details?: unknown) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

function renderButton() {
  const onSaved = vi.fn();
  const view = render(
    <ExportButton companyId={C} label="Export" variant="pill" onSaved={onSaved} />,
  );
  return { ...view, onSaved };
}

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  return screen.getByRole('dialog', { name: 'Export to Excel' });
};
const press = () => {
  fireEvent.click(screen.getAllByRole('button', { name: 'Export' }).at(-1) as HTMLElement);
};

beforeEach(() => {
  state.exportData.mockReset();
  state.saved = [];
});

describe('Export to Excel (D-173)', () => {
  it('current items by default: no period, archived off, costs said; accessible', async () => {
    const { container } = renderButton();
    open();
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Current items' }).checked).toBe(
      true,
    );
    expect(screen.queryByLabelText('Period')).toBeNull();
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include archived items' }).checked,
    ).toBe(false);
    expect(screen.getByText('Unit costs are included.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('with history: the four periods, 12 months first, and the note about Import', () => {
    renderButton();
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Current items and stock history' }));
    const period = screen.getByLabelText<HTMLSelectElement>('Period');
    expect(period.value).toBe('12m');
    expect([...period.options].map((o) => o.text)).toEqual([
      'Last 30 days',
      'Last 3 months',
      'Last 12 months',
      'All time',
    ]);
    expect(
      screen.getByText(/To bring items back in with Import, export current items only/),
    ).toBeTruthy();
  });

  it('sends the choice, saves the file under its name, and tells the page', async () => {
    state.exportData.mockResolvedValue(RESULT);
    const { onSaved } = renderButton();
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Current items and stock history' }));
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '3m' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include archived items' }));
    press();
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(RESULT.fileName);
    });
    expect(state.exportData).toHaveBeenCalledWith(
      C,
      { history: '3m', includeArchived: true },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    );
    expect(state.saved).toEqual([[RESULT.contentBase64, RESULT.fileName]]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    // The button closes the dialog and calls onSaved in the same tick, from the export's promise
    // (outside act): React commits the close a render later, so wait for it to go.
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('while it is built: one call, the wait said, nothing to press', async () => {
    let finish: (value: unknown) => void = () => undefined;
    state.exportData.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderButton();
    open();
    press();
    press();
    expect(state.exportData).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toMatch(/Preparing your file/);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    await act(async () => {
      finish(RESULT);
      await Promise.resolve();
    });
  });

  it('a refusal stays in the dialog, in words', async () => {
    state.exportData.mockRejectedValue(
      failure('EXPORT_HISTORY_TOO_LARGE', { historyRows: 140312 }),
    );
    const { onSaved } = renderButton();
    open();
    press();
    expect(
      await screen.findByText(
        'That period has 140,312 stock changes. A file holds up to 70,000. Choose a shorter period.',
      ),
    ).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    expect(state.saved).toEqual([]);
    expect(screen.getByRole('dialog', { name: 'Export to Excel' })).toBeTruthy();
  });
});

describe('exportMessage', () => {
  it.each([
    [failure('EXPORT_HISTORY_TOO_LARGE'), EXPORT_MESSAGES.tooManyFallback],
    [failure('EXPORT_HISTORY_TOO_LARGE', { historyRows: 'many' }), EXPORT_MESSAGES.tooManyFallback],
    [failure('EXPORT_TOO_LARGE'), EXPORT_MESSAGES.tooLarge],
    [failure('EXPORT_TIMEOUT'), EXPORT_MESSAGES.timeout],
    [failure('PERMISSION_DENIED'), 'Only managers can export.'],
    [
      failure('RATE_LIMITED', { retryAfterSeconds: 120 }),
      'Too many attempts. Try again in 2 minutes.',
    ],
    [new Error('network'), "That didn't work. Check your connection and try again."],
  ])('%s', (error, text) => {
    expect(exportMessage(error)).toBe(text);
  });
});
