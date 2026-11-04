import type { GetEntitlementResult } from '@pilotbin/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';
import { jobFixture, summaryFixture, tsAt } from '../import-fixtures.testkit';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const state = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock('../queries/import-reads', () => ({ fetchPastImports: state.fetch }));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme', timeZone: 'UTC' }),
}));

import { PastImportsView } from './past-imports-view';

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

const renderView = (
  role: 'manager' | 'employee' = 'manager',
  mode: 'full' | 'read_only' = 'full',
) =>
  render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement: entitlement(mode), refresh: vi.fn() }}>
        <PastImportsView />
      </EntitlementContext>
    </CompanyContext>,
  );

const id = (n: number) => `Job${String(n).padStart(17, '0')}`;
const cursor = { id: 'cursor' };

beforeEach(() => {
  state.fetch.mockReset();
});

describe('Items → Import, Past imports (D-159 §3)', () => {
  it('an employee gets the notice, and nothing is read', () => {
    renderView('employee');
    expect(screen.getByText('Only managers can import.')).toBeTruthy();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('lists imports newest first, each with who, when, its status and counts', async () => {
    state.fetch.mockResolvedValue({
      entries: [
        {
          id: id(1),
          job: jobFixture({
            status: 'committing',
            progress: {
              nextDoc: 2,
              docsTotal: 5,
              applied: 100,
              skipped: 0,
              conflicts: 0,
              failed: 0,
            },
          }),
        },
        {
          id: id(2),
          job: jobFixture({
            status: 'preview_ready',
            file: { name: 'suppliers.csv', sizeBytes: 10, kind: 'csv' },
            createdAt: tsAt(Date.UTC(2026, 10, 2, 9, 30)),
            summary: summaryFixture({ new: 45, updated: 120, problem: 12 }),
          }),
        },
      ],
      cursor: null,
    });
    const { container } = renderView();
    const list = await screen.findByRole('list');
    const rows = within(list).getAllByRole('link');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('stock.xlsx');
    expect(rows[0]?.textContent).toContain('Importing… 40%');
    expect(rows[1]?.textContent).toContain('Not imported yet');
    expect(rows[1]?.textContent).toContain('Sam Lee');
    expect(rows[1]?.textContent).toContain('45 new, 120 updated, 12 with problems');
    expect(rows[1]?.getAttribute('href')).toContain(`job=${id(2)}`);
    expect(screen.getByRole('link', { name: 'Import items' }).getAttribute('href')).toContain(
      '/c/items/import/job',
    );
    await expectNoAxeViolations(container);
  });

  it('Show more reads the next 25 after the cursor', async () => {
    state.fetch
      .mockResolvedValueOnce({ entries: [{ id: id(1), job: jobFixture() }], cursor })
      .mockResolvedValueOnce({
        entries: [{ id: id(2), job: jobFixture({ status: 'expired' }) }],
        cursor: null,
      });
    renderView();
    const more = await screen.findByRole('button', { name: 'Show more' });
    await act(async () => {
      fireEvent.click(more);
      await Promise.resolve();
    });
    expect(state.fetch).toHaveBeenLastCalledWith({}, C, cursor);
    await screen.findByText('Expired');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('empty: says how to start', async () => {
    state.fetch.mockResolvedValue({ entries: [], cursor: null });
    renderView();
    await screen.findByText('No imports yet. Bring your items in from an .xlsx or .csv file.');
  });

  it('a failed read offers Try again', async () => {
    state.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      entries: [],
      cursor: null,
    });
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText(/No imports yet/);
  });

  it('read-only: the list stays, Import items is off with why', async () => {
    state.fetch.mockResolvedValue({ entries: [{ id: id(1), job: jobFixture() }], cursor: null });
    renderView('manager', 'read_only');
    await screen.findByText('stock.xlsx');
    expect(screen.queryByRole('link', { name: 'Import items' })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Import items' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'Your trial has ended, so importing is turned off.',
    );
  });
});
