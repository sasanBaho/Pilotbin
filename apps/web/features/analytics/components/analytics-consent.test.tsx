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

describe('Allow analytics? (D-209)', () => {
  it('asks once, at the foot of the screen, with the privacy policy; accessible', async () => {
    const { container } = render(<AnalyticsConsent />);
    const region = question();
    expect(region).not.toBeNull();
    expect(
      within(region as HTMLElement).getByRole('link', { name: /Privacy Policy/ }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'No thanks' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('Allow is remembered and starts analytics; the question goes', async () => {
    render(<AnalyticsConsent />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
      await Promise.resolve();
    });
    expect(readChoice()).toBe('granted');
    expect(window.localStorage.getItem(CONSENT_KEY)).toBe('granted');
    expect(state.start).toHaveBeenCalled();
    expect(question()).toBeNull();
  });

  it('No thanks is remembered and stops analytics', () => {
    render(<AnalyticsConsent />);
    fireEvent.click(screen.getByRole('button', { name: 'No thanks' }));
    expect(readChoice()).toBe('denied');
    expect(state.stop).toHaveBeenCalled();
    expect(question()).toBeNull();
  });

  it('an answered question stays closed until the account menu asks again', () => {
    window.localStorage.setItem(CONSENT_KEY, 'denied');
    render(
      <>
        <AccountMenu user={{ displayName: 'Pat', email: 'pat@example.com' }} />
        <AnalyticsConsent />
      </>,
    );
    expect(question()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Account: / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Analytics' }));
    expect(question()).not.toBeNull();
  });

  it('a build with no measurement ID never asks, and the menu has no Analytics', () => {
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
