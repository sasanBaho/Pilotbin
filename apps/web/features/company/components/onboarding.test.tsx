import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type { AuthState } from '../../auth/auth-provider';
import type { CompanyChoice, Memberships } from '../queries/use-memberships';

interface TestState {
  auth: AuthState;
  memberships: Memberships;
  membershipsCalledWith: (string | null)[];
  replace: ReturnType<typeof vi.fn>;
}
const state: TestState = vi.hoisted(() => ({
  auth: { status: 'loading' },
  memberships: { state: 'loading' },
  membershipsCalledWith: [],
  replace: vi.fn(),
}));

vi.mock('../../auth/queries/use-terms-acceptance', () => ({
  // The Terms gate (D-171) has its own tests; here the user has agreed.
  useTermsAcceptance: () => ({ state: 'ready', accepted: true, agreedVersion: '2026-11-09' }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/auth-provider', () => ({ useAuth: () => state.auth }));
vi.mock('../queries/use-memberships', () => ({
  useMemberships: (uid: string | null) => {
    state.membershipsCalledWith.push(uid);
    return state.memberships;
  },
}));
vi.mock('../api/company-client', () => ({
  createCompany: vi.fn(),
  deviceTimeZone: () => 'America/Toronto',
}));
vi.mock('../../auth/api/auth-client', () => ({ refreshUser: vi.fn(), signOutUser: vi.fn() }));
const lifecycle = vi.hoisted(() => ({ reactivate: vi.fn() }));
vi.mock('../api/lifecycle-client', () => ({
  reactivateCompany: lifecycle.reactivate,
  deactivateCompany: vi.fn(),
}));

import CompaniesPage from '../../../app/companies/page';
import OnboardingPage from '../../../app/onboarding/page';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const maple: CompanyChoice = {
  companyId: A,
  companyName: 'Maple Hardware',
  role: 'manager',
  deactivated: false,
};
const lakeside: CompanyChoice = {
  companyId: B,
  companyName: 'Lakeside Cafe',
  role: 'employee',
  deactivated: false,
};

function signedIn(emailVerified: boolean): AuthState {
  return {
    status: 'signed_in',
    emailVerified,
    user: { uid: 'ada', email: 'ada@example.com', emailVerified } as never,
  };
}
const ready = (companies: CompanyChoice[]): Memberships => ({ state: 'ready', companies });

beforeEach(() => {
  state.replace.mockReset();
  state.membershipsCalledWith = [];
  state.auth = signedIn(true);
  state.memberships = { state: 'loading' };
});

describe.each([
  ['/onboarding/', OnboardingPage],
  ['/companies/', CompaniesPage],
])('%s verified-email gate', (_route, Page) => {
  it('sends an unverified user to /check-email/ and shows no form or company data', () => {
    state.auth = signedIn(false);
    state.memberships = ready([maple]);
    render(<Page />);
    expect(state.replace).toHaveBeenCalledWith('/check-email/');
    expect(screen.queryByLabelText('Company name')).toBeNull();
    expect(screen.queryByText('Maple Hardware')).toBeNull();
    // Not even the membership list is requested.
    expect(state.membershipsCalledWith).toEqual([]);
  });

  it('sends a signed-out user to /login/', () => {
    state.auth = { status: 'signed_out' };
    render(<Page />);
    expect(state.replace).toHaveBeenCalledWith('/login/');
    expect(screen.queryByLabelText('Company name')).toBeNull();
  });
});

describe('/onboarding/ (automatic routing)', () => {
  it('loading: a status message, nothing else', async () => {
    const { container } = render(<OnboardingPage />);
    expect(screen.getByRole('status').textContent).toBe('Loading your companies…');
    expect(state.membershipsCalledWith).toContain('ada');
    await expectNoAxeViolations(container);
  });

  it('read failed: a uniform error with a retry', async () => {
    state.memberships = { state: 'error' };
    const { container } = render(<OnboardingPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Something went wrong');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    await expectNoAxeViolations(container);
  });

  it('no companies: the create form, the "open your invite link again" note and the trial note', async () => {
    state.memberships = ready([]);
    const { container } = render(<OnboardingPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Create your company');
    // D-104: someone invited who verified in another browser lands here.
    expect(
      screen.getByText('Joining an existing company? Open your invite link again.'),
    ).toBeDefined();
    expect(screen.getByLabelText('Company name')).toBeDefined();
    expect(
      screen.getByText('New companies include a free trial for first-time users.'),
    ).toBeDefined();
    expect(state.replace).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
    // The account menu (D-105): with no company yet, only Sign out.
    fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Sign out']);
  });

  it('one company: straight into it', async () => {
    state.memberships = ready([maple]);
    const { container } = render(<OnboardingPage />);
    expect(state.replace).toHaveBeenCalledWith(`/c/dashboard/?company=${A}`);
    expect(screen.getByRole('status').textContent).toBe('Opening Maple Hardware…');
    await expectNoAxeViolations(container);
  });

  it('several companies: the picker, with links built by companyHref', async () => {
    state.memberships = ready([lakeside, maple]);
    const { container } = render(<OnboardingPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Choose a company');
    // The company links, in the page itself (the footer holds the Terms and Privacy links, D-171).
    const links = within(screen.getByRole('main')).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/c/dashboard/?company=${B}`,
      `/c/dashboard/?company=${A}`,
    ]);
    expect(links[0]?.textContent).toContain('Employee');
    expect(state.replace).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('"Create another company" reveals the form and moves focus to its heading', async () => {
    state.memberships = ready([lakeside, maple]);
    const { container } = render(<OnboardingPage />);
    const toggle = screen.getByRole('button', { name: 'Create another company' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByLabelText('Company name')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByLabelText('Company name')).toBeDefined();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe('Create another company');
    });
    await expectNoAxeViolations(container);
  });
});

describe('/companies/ (the switcher)', () => {
  it('shows the picker even with one company (no automatic redirect)', () => {
    state.memberships = ready([maple]);
    render(<CompaniesPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Choose a company');
    expect(screen.getByRole('link', { name: /Maple Hardware/ }).getAttribute('href')).toBe(
      `/c/dashboard/?company=${A}`,
    );
    expect(state.replace).not.toHaveBeenCalled();
  });

  it('with no companies shows the create form', () => {
    state.memberships = ready([]);
    render(<CompaniesPage />);
    expect(screen.getByLabelText('Company name')).toBeDefined();
  });

  it('?create=1 (the account menu, D-105) opens "Create another company", with focus on it', async () => {
    window.history.pushState({}, '', '/companies/?create=1');
    try {
      state.memberships = ready([maple]);
      render(<CompaniesPage />);
      const toggle = screen.getByRole('button', { name: 'Cancel' });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByLabelText('Company name')).toBeDefined();
      await waitFor(() => {
        expect(document.activeElement?.textContent).toBe('Create another company');
      });
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  describe('only managers create more companies (D-106)', () => {
    it('employee-only: no "Create another company" at all', () => {
      state.memberships = ready([lakeside]);
      render(<CompaniesPage />);
      expect(screen.queryByRole('button', { name: 'Create another company' })).toBeNull();
      expect(screen.queryByLabelText('Company name')).toBeNull();
      expect(screen.queryByText('Only managers can create a company.')).toBeNull();
    });

    it('employee-only, opening ?create=1: "Only managers can create a company.", no form', async () => {
      window.history.pushState({}, '', '/companies/?create=1');
      try {
        state.memberships = ready([lakeside]);
        const { container } = render(<CompaniesPage />);
        expect(screen.getByRole('status').textContent).toBe('Only managers can create a company.');
        expect(screen.queryByLabelText('Company name')).toBeNull();
        expect(screen.queryByRole('button', { name: /Create/ })).toBeNull();
        await expectNoAxeViolations(container);
      } finally {
        window.history.pushState({}, '', '/');
      }
    });

    it('a manager of one and an employee of another keeps it', () => {
      state.memberships = ready([maple, lakeside]);
      render(<CompaniesPage />);
      expect(screen.getByRole('button', { name: 'Create another company' })).toBeTruthy();
    });
  });

  it('without it, the section starts closed', () => {
    state.memberships = ready([maple]);
    render(<CompaniesPage />);
    expect(
      screen.getByRole('button', { name: 'Create another company' }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.queryByLabelText('Company name')).toBeNull();
  });
});

describe('deactivated companies (D-120)', () => {
  const off = (company: CompanyChoice): CompanyChoice => ({ ...company, deactivated: true });

  it('never opens one by itself: one active and one deactivated opens the active one', () => {
    state.memberships = ready([off(maple), lakeside]);
    render(<OnboardingPage />);
    expect(state.replace).toHaveBeenCalledWith(`/c/dashboard/?company=${B}`);
  });

  it('left off the picker; a manager of one gets "Show deactivated companies (N)"', async () => {
    state.memberships = ready([off(maple), lakeside]);
    const { container } = render(<CompaniesPage />);
    const picker = screen.getByRole('list', { name: 'Your companies' });
    expect(picker.textContent).not.toContain('Maple Hardware');
    expect(picker.textContent).toContain('Lakeside Cafe');
    const show = screen.getByRole('button', { name: 'Show deactivated companies (1)' });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(show);
    const list = screen.getByRole('list', { name: 'Deactivated companies' });
    expect(list.textContent).toContain('Maple Hardware');
    expect(list.textContent).toContain('Deactivated');
    expect(
      screen.getByRole('link', { name: 'Open Maple Hardware, read-only' }).getAttribute('href'),
    ).toBe(`/c/dashboard/?company=${A}`);
    await expectNoAxeViolations(container);
  });

  it('Reactivate: the callable, then the result said; a suspension is said in words', async () => {
    state.memberships = ready([off(maple)]);
    lifecycle.reactivate.mockResolvedValueOnce({ status: 'active', changed: true });
    render(<CompaniesPage />);
    // Nothing active: the list opens by itself.
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Maple Hardware' }));
    await screen.findByText('Maple Hardware is active again.');
    expect(lifecycle.reactivate).toHaveBeenCalledWith(A);
    lifecycle.reactivate.mockRejectedValueOnce(new Error('ENTITLEMENT_BLOCKED [400]'));
    fireEvent.click(screen.getByRole('button', { name: 'Reactivate Maple Hardware' }));
    await screen.findByText(/Pilotbin has suspended this company/);
  });

  it('an employee never sees them; with nothing else, a notice to ask a manager', () => {
    state.memberships = ready([off(lakeside)]);
    render(<CompaniesPage />);
    expect(screen.queryByRole('button', { name: /^Show deactivated/ })).toBeNull();
    expect(screen.queryByText('Lakeside Cafe')).toBeNull();
    expect(
      screen.getByText('Your company has been deactivated. Ask a manager if you need it back.'),
    ).toBeTruthy();
  });
});
