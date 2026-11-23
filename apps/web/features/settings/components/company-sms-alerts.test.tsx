import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../api/notifications-client', () => ({
  getSmsAlertSettings: api.get,
  updateSmsAlertSettings: api.update,
}));
// The manager's own number has its own tests (sms-alerts.test.tsx).
vi.mock('./sms-alerts', () => ({
  SmsAlerts: ({ legend }: { legend: string }) => <p>{`personal: ${legend}`}</p>,
}));

import { COMPANY_SMS_MESSAGES as M, LowStockTexts } from './company-sms-alerts';

/** Settings → Notifications → the company's texts (D-202); every call is a mock. */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const team = [
  { uid: 'alice', name: 'Alice Kim', role: 'manager', status: 'on' },
  { uid: 'carol', name: 'Carol Diaz', role: 'manager', status: 'no_phone' },
  { uid: 'bob', name: 'Bob Ray', role: 'employee', status: 'off' },
  { uid: 'dee', name: 'Dee Wu', role: 'employee', status: 'no_phone' },
];
const settings = (over: Record<string, unknown> = {}) => ({
  available: true,
  onPlan: true,
  enabled: false,
  mode: 'managers',
  recipients: [],
  team,
  ...over,
});
const coded = (code: string) => Object.assign(new Error(code), { message: code });
const flush = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
async function show() {
  const view = render(<LowStockTexts companyId={C} />);
  await flush();
  return view;
}

beforeEach(() => {
  api.get.mockReset();
  api.update.mockReset();
  api.get.mockResolvedValue(settings());
  api.update.mockResolvedValue({ changed: true });
});
afterEach(cleanup);

describe('Low-stock texts in My notifications (D-202)', () => {
  it('hidden while texts are switched off for Pilotbin', async () => {
    api.get.mockResolvedValue(settings({ available: false }));
    const { container } = await show();
    expect(container.textContent).toBe('');
  });

  it('a plan without texts: the sentence and See plans, no switch', async () => {
    api.get.mockResolvedValue(settings({ onPlan: false }));
    await show();
    expect(screen.getByText(M.notOnPlan, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: M.seePlans })).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('off first: only the switch; On shows who gets them and the manager’s own number', async () => {
    const { container } = await show();
    const toggle = screen.getByRole('switch', { name: M.legend });
    expect(toggle).toHaveProperty('checked', false);
    expect(screen.queryByRole('form', { name: M.formLabel })).toBeNull();
    expect(screen.queryByText(`personal: ${M.yourNumber}`)).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('form', { name: M.formLabel })).toBeTruthy();
    expect(screen.getByText(`personal: ${M.yourNumber}`)).toBeTruthy();
    // Nothing saved until Save.
    expect(api.update).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('All managers: each manager’s status, saved as a whole', async () => {
    await show();
    fireEvent.click(screen.getByRole('switch', { name: M.legend }));
    const list = within(screen.getByRole('list', { name: M.managers }));
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Alice KimManager · Getting texts',
      'Carol DiazManager · Hasn’t set up texts yet',
    ]);
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, { enabled: true, mode: 'managers', recipients: [] });
    expect(screen.getByText(M.saved(true))).toBeTruthy();
  });

  it('Chosen people: at most two, anyone on the team; nobody chosen can’t be saved', async () => {
    await show();
    fireEvent.click(screen.getByRole('switch', { name: M.legend }));
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(M.chosen) }));
    expect(screen.getByText(M.pickSomeone)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: M.save }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Dee Wu/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Carol Diaz/ }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Bob Ray/ }).disabled).toBe(true);
    expect(screen.getByText(M.nobody)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: true,
      mode: 'chosen',
      recipients: ['dee', 'carol'],
    });
  });

  it('texts on: Off is saved at once, like the email choice, and the rest hides', async () => {
    api.get.mockResolvedValue(settings({ enabled: true, mode: 'chosen', recipients: ['dee'] }));
    await show();
    expect(screen.getByRole('form', { name: M.formLabel })).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: M.legend }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: false,
      mode: 'chosen',
      recipients: ['dee'],
    });
    expect(screen.queryByRole('form', { name: M.formLabel })).toBeNull();
    expect(screen.getByText(M.saved(false))).toBeTruthy();
  });

  it('read-only: the refusal says texts can be turned off but not on', async () => {
    api.update.mockRejectedValue(coded('ENTITLEMENT_READ_ONLY'));
    await show();
    fireEvent.click(screen.getByRole('switch', { name: M.legend }));
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(screen.getByText(M.readOnly)).toBeTruthy();
  });

  it('on and a plan left behind: the switch stays, so texts can be turned off', async () => {
    api.get.mockResolvedValue(settings({ onPlan: false, enabled: true }));
    await show();
    fireEvent.click(screen.getByRole('switch', { name: M.legend }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: false,
      mode: 'managers',
      recipients: [],
    });
  });
});
