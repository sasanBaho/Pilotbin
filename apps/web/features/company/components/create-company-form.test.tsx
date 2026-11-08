import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import type * as CompanyClient from '../api/company-client';

const nav = vi.hoisted(() => ({ replace: vi.fn() }));
const api = vi.hoisted(() => ({ createCompany: vi.fn() }));
const auth = vi.hoisted(() => ({ refreshUser: vi.fn(), signOutUser: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: nav.replace }) }));
vi.mock('../api/company-client', async (importOriginal) => ({
  ...(await importOriginal<typeof CompanyClient>()),
  createCompany: api.createCompany,
}));
vi.mock('../../auth/api/auth-client', () => auth);

import { CREATE_COMPANY_MESSAGES } from '../create-company-errors';
import {
  CreateCompanyForm,
  LIMIT_TITLE,
  PRIVATE_BETA_TITLE,
  WAITLIST_URL,
} from './create-company-form';

const ID = '0123456789abcdef0123456789abcdef';
const user = { uid: 'ada', email: 'ada@example.com' } as User;
// The Firebase client's real shape: the server's code with the HTTP status appended.
const callableError = (code: string) =>
  Object.assign(new Error(`${code} [400]`), { code: 'functions/failed-precondition' });

function renderForm(hasCompanies = false) {
  return render(<CreateCompanyForm user={user} hasCompanies={hasCompanies} />);
}
function typeName(value: string) {
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value } });
}
function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Create company' }));
}
/** requestIds of every createCompany call so far. */
const requestIds = () =>
  api.createCompany.mock.calls.map(([input]) => (input as { requestId: string }).requestId);

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  auth.signOutUser.mockResolvedValue(undefined);
});

describe('CreateCompanyForm', () => {
  it('asks only for the name, shows the device time zone, and has no axe violations', async () => {
    const { container } = renderForm();
    expect(screen.getByLabelText('Company name')).toBeDefined();
    expect(screen.getByText(/^Time zone: .+ \(from this device\)$/)).toBeDefined();
    expect(container.querySelectorAll('input')).toHaveLength(1);
    await expectNoAxeViolations(container);
  });

  it('shows the field error, tied to the input, without calling the server', async () => {
    const { container } = renderForm();
    typeName(' M ');
    submit();
    const input = screen.getByLabelText('Company name');
    await waitFor(() => {
      expect(input.getAttribute('aria-invalid')).toBe('true');
    });
    const ids = (input.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain(
      'Use at least 2 characters.',
    );
    expect(api.createCompany).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('sends only name, time zone and requestId, then opens the new company', async () => {
    api.createCompany.mockResolvedValue({ companyId: ID, created: true });
    renderForm();
    typeName('  Maple   Hardware ');
    submit();
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledWith(`/c/dashboard/?company=${ID}`);
    });
    const [input] = api.createCompany.mock.calls[0] as [Record<string, unknown>];
    expect(Object.keys(input).sort()).toEqual(['name', 'requestId', 'timezone']);
    expect(input['name']).toBe('Maple Hardware');
  });

  it('disables the button while the call is in flight and ignores a second submit', async () => {
    let finish: (value: unknown) => void = () => undefined;
    api.createCompany.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderForm();
    typeName('Maple Hardware');
    const form = screen.getByRole('button', { name: 'Create company' }).closest('form');
    if (!form) throw new Error('no form');
    // Two submits before React re-renders the disabled button (a fast double tap).
    fireEvent.submit(form);
    fireEvent.submit(form);
    const busy = await screen.findByRole('button', { name: 'Creating your company…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(busy);
    await waitFor(() => {
      expect(api.createCompany).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      finish({ companyId: ID, created: true });
      await Promise.resolve();
    });
    expect(api.createCompany).toHaveBeenCalledTimes(1);
  });

  it('retries with the same requestId after a failure, also after a reload', async () => {
    api.createCompany.mockRejectedValue(callableError('INTERNAL'));
    const first = renderForm();
    typeName('Maple Hardware');
    submit();
    await screen.findByRole('alert');
    submit();
    await waitFor(() => {
      expect(api.createCompany).toHaveBeenCalledTimes(2);
    });
    first.unmount();
    // A reload remounts the form; the pending requestId comes back from sessionStorage.
    api.createCompany.mockResolvedValue({ companyId: ID, created: false });
    renderForm();
    typeName('Maple Hardware');
    submit();
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledWith(`/c/dashboard/?company=${ID}`);
    });
    const ids = requestIds();
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  it('starts a new requestId only after a success', async () => {
    api.createCompany.mockResolvedValue({ companyId: ID, created: true });
    const view = renderForm();
    typeName('Maple Hardware');
    submit();
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledTimes(1);
    });
    view.unmount();
    renderForm();
    typeName('Lakeside Cafe');
    submit();
    await waitFor(() => {
      expect(api.createCompany).toHaveBeenCalledTimes(2);
    });
    const [a, b] = requestIds();
    expect(a).not.toBe(b);
  });

  it('shows the generic message as a focused alert for network and server failures', async () => {
    api.createCompany.mockRejectedValue(
      Object.assign(new Error('unavailable'), { code: 'functions/unavailable' }),
    );
    const { container } = renderForm();
    typeName('Maple Hardware');
    submit();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(CREATE_COMPANY_MESSAGES.retry);
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(screen.getByRole('button', { name: 'Create company' })).toBeDefined();
    await expectNoAxeViolations(container);
  });

  it.each([
    ['INVALID_INPUT', CREATE_COMPANY_MESSAGES.invalid],
    ['EMAIL_REQUIRED', CREATE_COMPANY_MESSAGES.noEmail],
    ['RATE_LIMITED', CREATE_COMPANY_MESSAGES.rateLimited],
    // D-106: an employee-only caller (the server's refusal, if the page was open already).
    ['PERMISSION_DENIED', CREATE_COMPANY_MESSAGES.managersOnly],
    ['INTERNAL', CREATE_COMPANY_MESSAGES.retry],
  ])('shows a plain message for %s, never the code', async (code, text) => {
    api.createCompany.mockRejectedValue(callableError(code));
    const { container } = renderForm();
    typeName('Maple Hardware');
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(container.textContent).not.toContain(code);
  });

  it('replaces the form with the friendly limit message at the cap', async () => {
    api.createCompany.mockRejectedValue(callableError('COMPANY_LIMIT_REACHED'));
    const { container } = renderForm(true);
    typeName('Maple Hardware');
    submit();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(LIMIT_TITLE);
    expect(screen.queryByLabelText('Company name')).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your companies' }).getAttribute('href')).toBe(
      '/companies/',
    );
    expect(container.textContent).not.toMatch(/COMPANY_LIMIT|\b5\b/);
    await expectNoAxeViolations(container);
  });

  it('SIGN_UP_CLOSED: the private beta message and the waitlist link replace the form (D-169)', async () => {
    api.createCompany.mockRejectedValue(callableError('SIGN_UP_CLOSED'));
    const { container } = renderForm(false);
    typeName('Maple Hardware');
    submit();
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain(PRIVATE_BETA_TITLE);
    expect(status.textContent).toContain('open the link in their invitation');
    expect(screen.queryByLabelText('Company name')).toBeNull();
    expect(screen.getByRole('link', { name: 'Join the waitlist' }).getAttribute('href')).toBe(
      WAITLIST_URL,
    );
    expect(WAITLIST_URL).toBe('https://www.pilotbin.com/#waitlist');
    expect(screen.queryByRole('link', { name: 'Go to your companies' })).toBeNull();
    expect(container.textContent).not.toContain('SIGN_UP_CLOSED');
    await expectNoAxeViolations(container);
  });

  it('SIGN_UP_CLOSED for someone who already has companies also links to them', async () => {
    api.createCompany.mockRejectedValue(callableError('SIGN_UP_CLOSED'));
    renderForm(true);
    typeName('Maple Hardware');
    submit();
    await screen.findByRole('status');
    expect(screen.getByRole('link', { name: 'Go to your companies' }).getAttribute('href')).toBe(
      '/companies/',
    );
  });

  it('offers no "your companies" link at the cap when the user has none', async () => {
    api.createCompany.mockRejectedValue(callableError('COMPANY_LIMIT_REACHED'));
    renderForm(false);
    typeName('Maple Hardware');
    submit();
    await screen.findByRole('alert');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('EMAIL_NOT_VERIFIED: refreshes the token and sends the user to verify', async () => {
    api.createCompany.mockRejectedValue(callableError('EMAIL_NOT_VERIFIED'));
    auth.refreshUser.mockResolvedValue(false);
    renderForm();
    typeName('Maple Hardware');
    submit();
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledWith('/check-email/');
    });
    expect(auth.refreshUser).toHaveBeenCalledWith(user);
  });

  it('EMAIL_NOT_VERIFIED with a now-verified token: asks to try again instead of looping', async () => {
    api.createCompany.mockRejectedValue(callableError('EMAIL_NOT_VERIFIED'));
    auth.refreshUser.mockResolvedValue(true);
    renderForm();
    typeName('Maple Hardware');
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(CREATE_COMPANY_MESSAGES.retry);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('UNAUTHENTICATED: signs out and goes to sign-in', async () => {
    api.createCompany.mockRejectedValue(callableError('UNAUTHENTICATED'));
    renderForm();
    typeName('Maple Hardware');
    submit();
    await waitFor(() => {
      expect(nav.replace).toHaveBeenCalledWith('/login/');
    });
    expect(auth.signOutUser).toHaveBeenCalledTimes(1);
  });
});
