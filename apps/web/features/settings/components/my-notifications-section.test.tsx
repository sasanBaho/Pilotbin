import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

interface TestState {
  mine: unknown;
  save: ReturnType<
    typeof vi.fn<(companyId: string, choice: string) => Promise<{ stockAlerts: string }>>
  >;
}
const state: TestState = vi.hoisted(() => ({
  mine: { state: 'loading' },
  save: vi.fn<(companyId: string, choice: string) => Promise<{ stockAlerts: string }>>(),
}));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'alice' }, emailVerified: true }),
}));
vi.mock('../queries/use-my-notifications', () => ({ useMyNotifications: () => state.mine }));
vi.mock('../api/notifications-client', () => ({
  updateNotificationSettings: state.save,
  // Texts switched off (D-180 §12): the section adds nothing; sms-alerts.test.tsx covers them.
  getSmsStatus: () =>
    Promise.resolve({
      available: false,
      onPlan: false,
      phone: null,
      pendingPhone: null,
      optedOut: false,
      stockAlerts: 'off',
    }),
  // The company's texts (D-202), off too: company-sms-alerts.test.tsx covers them.
  getSmsAlertSettings: () =>
    Promise.resolve({
      available: false,
      onPlan: false,
      enabled: false,
      mode: 'managers',
      recipients: [],
      team: [],
    }),
}));

import { MY_NOTIFICATIONS_MESSAGES as M, MyNotificationsSection } from './my-notifications-section';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ready = (over: Record<string, unknown> = {}) => ({
  state: 'ready',
  stockAlerts: 'immediate',
  email: 'alice@example.com',
  emailStatus: null,
  ...over,
});

beforeEach(() => {
  state.mine = ready();
  state.save.mockReset();
  state.save.mockImplementation((_c, choice) => Promise.resolve({ stockAlerts: choice }));
});

describe('Settings → My notifications (D-180 §4)', () => {
  it('on by default, with the address they go to; Off saves at once', async () => {
    render(<MyNotificationsSection companyId={C} />);
    expect(screen.getByRole('radio', { name: M.immediate })).toHaveProperty('checked', true);
    expect(screen.getByText(M.goesTo('alice@example.com'))).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: M.off }));
      await Promise.resolve();
    });
    expect(state.save).toHaveBeenCalledWith(C, 'off');
    expect(screen.getByText(M.saved('off'))).toBeTruthy();
  });

  it('an unverified address, a bouncing one, one marked spam: each said', () => {
    state.mine = ready({ email: null });
    const a = render(<MyNotificationsSection companyId={C} />);
    expect(screen.getByText(M.noEmail)).toBeTruthy();
    a.unmount();
    state.mine = ready({ emailStatus: 'bounced' });
    const b = render(<MyNotificationsSection companyId={C} />);
    expect(screen.getByText(M.bounced)).toBeTruthy();
    b.unmount();
    state.mine = ready({ emailStatus: 'complained', stockAlerts: 'off' });
    render(<MyNotificationsSection companyId={C} />);
    expect(screen.getByText(M.complained)).toBeTruthy();
  });

  it('a failed save says so', async () => {
    state.save.mockRejectedValue(new Error('offline'));
    render(<MyNotificationsSection companyId={C} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: M.off }));
      await Promise.resolve();
    });
    expect(screen.getByText(M.saveFailed)).toBeTruthy();
  });

  it('the email’s “Manage notifications” link lands on this card', () => {
    const { container } = render(<MyNotificationsSection companyId={C} />);
    expect(container.querySelector('#settings-notifications')).not.toBeNull();
  });

  it('no axe violations', async () => {
    const { container } = render(<MyNotificationsSection companyId={C} />);
    await expectNoAxeViolations(container);
  });
});
