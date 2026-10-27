import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ itemsToConfirm: vi.fn<() => Promise<number>>() }));
vi.mock('../api/member-requests', () => ({ memberRequestsApi: api }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({ status: 'signed_in', user: { uid: 'bobUid' }, emailVerified: true }),
}));

import { ConfirmBanner } from './confirm-banner';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof ConfirmBanner>[0]['companyId'];
const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
const live = () => screen.getByRole('status');
const comeBack = async () => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
};

beforeEach(() => {
  api.itemsToConfirm.mockReset();
});

describe('the "N items to confirm" banner (D-093, D-111)', () => {
  it('a link to the open requests, in words; the first count is not announced', async () => {
    api.itemsToConfirm.mockResolvedValue(3);
    const { container } = render(<ConfirmBanner companyId={C} />);
    await settle();
    const link = screen.getByRole('link', { name: '3 items to confirm' });
    expect(link.getAttribute('href')).toMatch(new RegExp(`^/c/items/confirm/?\\?company=${C}$`));
    expect(link.className).toMatch(/min-h-12/);
    expect(live().textContent).toBe('');
    expect(live().getAttribute('aria-live')).toBe('polite');
    // The banner itself is not a live region (only changes are said).
    expect(link.closest('[aria-live]')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('a later change is announced politely; at 0 the banner goes and that is said', async () => {
    api.itemsToConfirm.mockResolvedValueOnce(3).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    render(<ConfirmBanner companyId={C} />);
    await settle();
    await comeBack();
    expect(live().textContent).toBe('1 item to confirm');
    expect(screen.getByRole('link', { name: '1 item to confirm' })).toBeTruthy();
    await comeBack();
    expect(screen.queryByRole('link')).toBeNull();
    expect(live().textContent).toBe('Nothing left to confirm.');
  });

  it('hidden at 0, and when the count fails', async () => {
    api.itemsToConfirm.mockResolvedValue(0);
    const first = render(<ConfirmBanner companyId={C} />);
    await settle();
    expect(screen.queryByRole('link')).toBeNull();
    first.unmount();
    api.itemsToConfirm.mockRejectedValue(new Error('offline'));
    render(<ConfirmBanner companyId={C} />);
    await settle();
    expect(screen.queryByRole('link')).toBeNull();
    expect(live().textContent).toBe('');
  });
});
