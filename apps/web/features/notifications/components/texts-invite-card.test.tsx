import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const mocks = vi.hoisted(() => ({ choice: vi.fn(), set: vi.fn() }));
vi.mock('../queries/own-text-choice', () => ({ ownTextChoice: mocks.choice }));
vi.mock('../../settings/api/notifications-client', () => ({ setSmsAlerts: mocks.set }));

import { TEXTS_INVITE_MESSAGES as M, TextsInviteCard } from './texts-invite-card';

/** The Home card for someone chosen for the company's texts (D-202). */
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const chosen = (recipients: string[], enabled = true) => ({
  enabled,
  mode: 'chosen' as const,
  recipients,
  updatedAt: { toMillis: () => 0 } as never,
  updatedBy: 'alice',
});
const flush = () =>
  act(async () => {
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
const card = (smsAlerts: ReturnType<typeof chosen> | null) =>
  render(<TextsInviteCard companyId={C} uid="bob" companyName="Bakery Co" smsAlerts={smsAlerts} />);

beforeEach(() => {
  mocks.choice.mockReset();
  mocks.set.mockReset();
  mocks.choice.mockResolvedValue(null);
  mocks.set.mockResolvedValue({ stockAlerts: 'immediate', smsStockAlerts: 'off' });
});
afterEach(cleanup);

describe('the texts invite on Home (D-202)', () => {
  it('chosen and undecided: who asked, Add my number to Text alerts, and No thanks', async () => {
    const { container } = card(chosen(['bob']));
    await flush();
    expect(screen.getByRole('heading', { name: M.title })).toBeTruthy();
    expect(screen.getByText(M.body('Bakery Co'))).toBeTruthy();
    expect(screen.getByRole('link', { name: M.add }).getAttribute('href')).toMatch(
      new RegExp(`^/c/text-alerts/?\\?company=${C}$`),
    );
    await expectNoAxeViolations(container);
  });

  it('No thanks turns texts off for this company and the card goes', async () => {
    card(chosen(['bob']));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: M.noThanks }));
    await flush();
    expect(mocks.set).toHaveBeenCalledWith(C, 'off');
    expect(screen.queryByRole('heading', { name: M.title })).toBeNull();
  });

  it('a failed No thanks keeps the card and says so', async () => {
    mocks.set.mockRejectedValue(new Error('offline'));
    card(chosen(['bob']));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: M.noThanks }));
    await flush();
    expect(screen.getByText(M.failed)).toBeTruthy();
  });

  it('already decided (on or off): nothing', async () => {
    for (const choice of ['on', 'off']) {
      mocks.choice.mockResolvedValue(choice);
      const { container } = card(chosen(['bob']));
      await flush();
      expect(container.textContent).toBe('');
      cleanup();
    }
  });

  it('not chosen, or the company’s texts off: nothing, and nothing read', async () => {
    for (const setting of [null, chosen(['dee']), chosen(['bob'], false)]) {
      const { container } = card(setting);
      await flush();
      expect(container.textContent).toBe('');
      cleanup();
    }
    expect(mocks.choice).not.toHaveBeenCalled();
  });
});
