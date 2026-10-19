import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompanyAccess } from '../queries/use-company-access';

interface GateTestState {
  search: URLSearchParams;
  access: CompanyAccess;
  calledWith: (string | null)[];
}

const state: GateTestState = vi.hoisted(() => ({
  search: new URLSearchParams(),
  access: { state: 'loading' },
  calledWith: [],
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => state.search }));
vi.mock('../queries/use-company-access', () => ({
  useCompanyAccess: (companyId: string | null) => {
    state.calledWith.push(companyId);
    return state.access;
  },
}));

import { useActiveCompany } from '../company-context';
import { CompanyGate } from './company-gate';

const ID = '0123456789abcdef0123456789abcdef';

function Child() {
  const { companyId, role } = useActiveCompany();
  return <p>{`inside ${companyId} as ${role}`}</p>;
}

function renderGate(query: string, access: CompanyAccess) {
  state.search = new URLSearchParams(query);
  // Keep the real URL in sync so nothing can leak the value via window.location either.
  window.history.replaceState(null, '', `/c/dashboard/?${query}`);
  state.access = access;
  return render(
    <CompanyGate>
      <Child />
    </CompanyGate>,
  );
}

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container);
  expect(results.violations.map((v) => v.id)).toEqual([]);
}

beforeEach(() => {
  state.calledWith = [];
});

describe('CompanyGate', () => {
  it.each([
    ['missing', ''],
    ['malformed', 'company=acme'],
    ['path traversal', 'company=..%2Fusers'],
    ['repeated', `company=${ID}&company=${ID}`],
  ])('passes no company ID onward when the URL value is %s', (_label, query) => {
    renderGate(query, { state: 'no_access' });
    expect(state.calledWith).toEqual([null]);
    expect(screen.getByRole('heading', { name: /don.t have access/i })).toBeDefined();
  });

  it('renders the page for an active member and provides the verified company', () => {
    renderGate(`company=${ID}`, { state: 'active', companyId: ID, role: 'manager' });
    expect(state.calledWith).toEqual([ID]);
    expect(screen.getByText(`inside ${ID} as manager`)).toBeDefined();
  });

  it('shows a byte-identical no-access screen whatever the reason, without echoing the ID', () => {
    const malformed = renderGate('company=acme', { state: 'no_access' }).container.innerHTML;
    const wellFormed = renderGate(`company=${ID}`, { state: 'no_access' }).container.innerHTML;
    expect(wellFormed).toBe(malformed);
    expect(wellFormed).not.toContain(ID);
    expect(wellFormed).not.toContain('acme');
    expect(wellFormed.toLowerCase()).not.toMatch(/exist|not found|removed/);
  });

  it('does not render the page while loading or on error', () => {
    renderGate(`company=${ID}`, { state: 'loading' });
    expect(screen.getByRole('status').textContent).toMatch(/loading/i);
    expect(screen.queryByText(/inside/)).toBeNull();

    renderGate(`company=${ID}`, { state: 'error' });
    expect(screen.getByRole('button', { name: /try again/i })).toBeDefined();
    expect(screen.queryByText(/inside/)).toBeNull();
  });

  it('access screens have no axe violations', async () => {
    for (const access of [
      { state: 'no_access' },
      { state: 'loading' },
      { state: 'error' },
    ] as const) {
      const { container, unmount } = renderGate(`company=${ID}`, access);
      await expectNoAxeViolations(container);
      unmount();
    }
  });
});
