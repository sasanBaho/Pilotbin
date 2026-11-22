import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../api/notifications-client', () => ({
  getSmsAlertSettings: api.get,
  updateSmsAlertSettings: api.update,
}));

import { COMPANY_SMS_MESSAGES as M, CompanySmsAlerts } from './company-sms-alerts';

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
  const view = render(<CompanySmsAlerts companyId={C} />);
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

describe('the company’s low-stock texts (D-202)', () => {
  it('hidden while texts are switched off for Pilotbin', async () => {
    api.get.mockResolvedValue(settings({ available: false }));
    const { container } = await show();
    expect(container.textContent).toBe('');
  });

  it('a plan without texts: nothing here (the manager’s own texts above say so)', async () => {
    api.get.mockResolvedValue(settings({ onPlan: false }));
    const { container } = await show();
    expect(container.textContent).toBe('');
  });

  it('inside My notifications: a form named for the company, no heading of its own', async () => {
    await show();
    expect(screen.getByRole('form', { name: M.formLabel })).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('turning on for all managers: each manager’s status, saved as a whole', async () => {
    const { container } = await show();
    fireEvent.click(screen.getByRole('radio', { name: M.on }));
    const list = within(screen.getByRole('list', { name: M.managers }));
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Alice KimManager · Getting texts',
      'Carol DiazManager · Hasn’t set up texts yet',
    ]);
    await expectNoAxeViolations(container);
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: true,
      mode: 'managers',
      recipients: [],
    });
    expect(screen.getByText(M.saved(true))).toBeTruthy();
  });

  it('Chosen people: at most two, anyone on the team; nobody chosen can’t be saved', async () => {
    await show();
    fireEvent.click(screen.getByRole('radio', { name: M.on }));
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(M.chosen) }));
    expect(screen.getByText(M.pickSomeone)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: M.save }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Dee Wu/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Carol Diaz/ }));
    const bob = screen.getByRole<HTMLInputElement>('checkbox', { name: /Bob Ray/ });
    expect(bob.disabled).toBe(true);
    // Neither has set up texts yet.
    expect(screen.getByText(M.nobody)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: true,
      mode: 'chosen',
      recipients: ['dee', 'carol'],
    });
  });

  it('read-only: the refusal says texts can be turned off but not on', async () => {
    api.update.mockRejectedValue(coded('ENTITLEMENT_READ_ONLY'));
    await show();
    fireEvent.click(screen.getByRole('radio', { name: M.on }));
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(screen.getByText(M.readOnly)).toBeTruthy();
  });

  it('on and a plan left behind: the form stays, so texts can be turned off', async () => {
    api.get.mockResolvedValue(settings({ onPlan: false, enabled: true }));
    await show();
    fireEvent.click(screen.getByRole('radio', { name: M.off }));
    fireEvent.click(screen.getByRole('button', { name: M.save }));
    await flush();
    expect(api.update).toHaveBeenCalledWith(C, {
      enabled: false,
      mode: 'managers',
      recipients: [],
    });
  });
});
