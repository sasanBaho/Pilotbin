import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const state = vi.hoisted(() => ({
  configured: true,
  start: vi.fn(() => Promise.resolve()),
  stop: vi.fn(),
  page: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/c/',
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock('../../../lib/analytics/analytics', () => ({
  analyticsConfigured: () => state.configured,
  startAnalytics: state.start,
  stopAnalytics: state.stop,
  pageChanged: state.page,
}));
vi.mock('../../auth/api/auth-client', () => ({ signOutUser: vi.fn() }));
vi.mock('../../items/queries/reference-names', () => ({ clearReferenceNames: vi.fn() }));

import { CONSENT_KEY, readChoice, resetConsentForTests } from '../../../lib/analytics/consent';
import { AccountMenu } from '../../company/components/account-menu';
import { AnalyticsConsent, CONSENT_TEXT } from './analytics-consent';

const question = () => screen.queryByRole('region', { name: CONSENT_TEXT.title });

beforeEach(() => {
  window.localStorage.clear();
  resetConsentForTests();
  state.configured = true;
  state.start.mockClear();
  state.stop.mockClear();
  state.page.mockClear();
});
afterEach(() => {
  window.localStorage.clear();
});

describe('Analytics (D-209): on by default, no question (owner, 2026-11-25)', () => {
  it('asks nothing on its own, and analytics starts', () => {
    render(<AnalyticsConsent />);
    expect(question()).toBeNull();
    expect(state.start).toHaveBeenCalled();
  });

  it('the account menu shows the choice; Turn off is remembered and stops analytics; accessible', async () => {
    const { container } = render(
      <>
        <AccountMenu user={{ displayName: 'Pat', email: 'pat@example.com' }} />
        <AnalyticsConsent />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Analytics' }));
    const region = question();
    expect(region).not.toBeNull();
    expect(
      within(region as HTMLElement).getByRole('link', { name: /Privacy Policy/ }),
    ).toBeTruthy();
    await expectNoAxeViolations(container);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(readChoice()).toBe('denied');
    expect(window.localStorage.getItem(CONSENT_KEY)).toBe('denied');
    expect(state.stop).toHaveBeenCalled();
    expect(question()).toBeNull();
  });

  it('Keep on is remembered and starts analytics', async () => {
    render(
      <>
        <AccountMenu user={{ displayName: 'Pat', email: 'pat@example.com' }} />
        <AnalyticsConsent />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Analytics' }));
    state.start.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Keep on' }));
      await Promise.resolve();
    });
    expect(readChoice()).toBe('granted');
    expect(state.start).toHaveBeenCalled();
    expect(question()).toBeNull();
  });

  it('a build with no measurement ID: no menu item, nothing started', () => {
    state.configured = false;
    render(
      <>
        <AccountMenu user={{ displayName: 'Pat', email: 'pat@example.com' }} />
        <AnalyticsConsent />
      </>,
    );
    expect(question()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
    expect(screen.queryByRole('menuitem', { name: 'Analytics' })).toBeNull();
    expect(state.start).not.toHaveBeenCalled();
  });
});
