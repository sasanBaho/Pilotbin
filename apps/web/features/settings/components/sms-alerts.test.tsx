import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  confirm: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('../api/notifications-client', () => ({
  getSmsStatus: api.status,
  startSmsVerification: api.start,
  confirmSmsVerification: api.confirm,
  setSmsAlerts: api.set,
  removeSmsPhone: api.remove,
}));

import { SMS_MESSAGES as M, SmsAlerts, smsErrorText } from './sms-alerts';

/** Settings → My notifications → texts (D-180 §12, S1); every call is a mock. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PHONE = '+14165550123';
const status = (over: Record<string, unknown> = {}) => ({
  available: true,
  onPlan: true,
  phone: null,
  pendingPhone: null,
  optedOut: false,
  stockAlerts: 'off',
  ...over,
});
const coded = (code: string) =>
  Object.assign(new Error(code), { code: 'functions/x', message: code });

async function show() {
  const view = render(<SmsAlerts companyId={C} />);
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.status.mockResolvedValue(status());
});

describe('texts in Settings (D-180 §12)', () => {
  it('switched off: shows nothing at all', async () => {
    api.status.mockResolvedValue(status({ available: false }));
    const { container } = await show();
    expect(container.textContent).toBe('');
  });

  it('not on Premium: says so, with the plans link', async () => {
    api.status.mockResolvedValue(status({ onPlan: false }));
    await show();
    expect(screen.getByText(M.notOnPlan, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: M.seePlans }).getAttribute('href')).toMatch(/billing/);
    expect(screen.queryByLabelText(M.phoneLabel)).toBeNull();
  });

  it('adding a number: the code, then the exact consent words, then on', async () => {
    api.start.mockResolvedValue({ phone: PHONE, expiresAtMs: 0 });
    api.confirm.mockResolvedValue({ phone: PHONE, stockAlerts: 'on' });
    const { container } = await show();
    fireEvent.change(screen.getByLabelText(M.phoneLabel, { exact: false }), {
      target: { value: '416 555 0123' },
    });
    await click(M.sendCode);
    expect(api.start).toHaveBeenCalledWith(C, '416 555 0123');
    expect(screen.getByText(M.codeSentTo(PHONE))).toBeTruthy();
    // D-202: the consent is an unticked checkbox, with the Terms and Privacy Policy beside it.
    const consent = screen.getByRole('checkbox', {
      name: 'Text me Pilotbin low-stock alerts (item name and quantity left) at +1 416 555 0123. Up to 10 texts a day. Message and data rates may apply. Reply HELP for help, STOP to stop. Consent is not required to use Pilotbin.',
    });
    expect(consent).toHaveProperty('checked', false);
    expect(screen.getByRole('link', { name: /Terms of Service/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Privacy Policy/ })).toBeTruthy();
    const agree = screen.getByRole('button', { name: M.agree });
    expect(agree).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(M.codeLabel, { exact: false }), {
      target: { value: '12a3456' },
    });
    // A full code alone isn't enough: the box must be ticked.
    expect(agree).toHaveProperty('disabled', true);
    fireEvent.click(consent);
    await click(M.agree);
    expect(api.confirm).toHaveBeenCalledWith(C, '123456');
    expect(screen.getByText(M.saved('on'))).toBeTruthy();
    expect(screen.getByText(M.goesTo(PHONE))).toBeTruthy();
    expect(screen.getByRole('radio', { name: M.on })).toHaveProperty('checked', true);
    await expectNoAxeViolations(container);
  });

  it('refusals in words, never the code', async () => {
    api.start.mockRejectedValue(coded('SMS_SEND_FAILED'));
    await show();
    await click(M.sendCode);
    expect(screen.getByText(M.sendFailed)).toBeTruthy();
    expect(document.body.textContent).not.toContain('SMS_');
  });

  it('a number on file: off and on, remove; STOP says how to come back', async () => {
    api.status.mockResolvedValue(status({ phone: PHONE, stockAlerts: 'on' }));
    api.set.mockImplementation((_c: string, choice: string) =>
      Promise.resolve({ stockAlerts: 'immediate', smsStockAlerts: choice }),
    );
    api.remove.mockResolvedValue({ removed: true });
    await show();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: M.off }));
      await Promise.resolve();
    });
    expect(api.set).toHaveBeenCalledWith(C, 'off');
    expect(screen.getByText(M.saved('off'))).toBeTruthy();
    await click(M.remove);
    expect(screen.getByText(M.removed)).toBeTruthy();
    expect(screen.getByLabelText(M.phoneLabel, { exact: false })).toBeTruthy();

    api.status.mockResolvedValue(status({ phone: PHONE, optedOut: true }));
    await show();
    expect(screen.getByText(M.optedOut)).toBeTruthy();
  });
});

describe('an employee’s Text alerts (D-202)', () => {
  it('not chosen: no new number, the reason in words, and no Billing link', async () => {
    api.status.mockResolvedValue(status({ onPlan: true }));
    render(<SmsAlerts companyId={C} canAdd={false} showPlansLink={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(M.notChosen)).toBeTruthy();
    expect(screen.queryByLabelText(M.phoneLabel)).toBeNull();
  });

  it('not chosen but a number on file: it can still be turned off or removed', async () => {
    api.status.mockResolvedValue(status({ phone: PHONE, stockAlerts: 'on' }));
    render(<SmsAlerts companyId={C} canAdd={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: M.remove })).toBeTruthy();
    expect(screen.queryByText(M.notChosen)).toBeNull();
  });

  it('a plan without texts: the sentence names Ultra and Premium; employees get no link', async () => {
    api.status.mockResolvedValue(status({ onPlan: false }));
    render(<SmsAlerts companyId={C} showPlansLink={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(M.notOnPlan)).toBeTruthy();
    expect(M.notOnPlan).toBe('Low-stock texts come with the Ultra and Premium plans.');
    expect(screen.queryByRole('link', { name: M.seePlans })).toBeNull();
  });

  it('switched off for Pilotbin, on the Text alerts page: says so', async () => {
    api.status.mockResolvedValue(status({ available: false }));
    render(<SmsAlerts companyId={C} showUnavailable />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(M.unavailable)).toBeTruthy();
  });

  it('SMS_NOT_CHOSEN from the server is said in words', () => {
    expect(smsErrorText(coded('SMS_NOT_CHOSEN'))).toBe(M.notChosen);
  });
});
