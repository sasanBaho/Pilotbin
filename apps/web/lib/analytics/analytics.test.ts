import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  isSupported: vi.fn(() => Promise.resolve(true)),
  initializeAnalytics: vi.fn(() => ({ id: 'analytics' })),
  setAnalyticsCollectionEnabled: vi.fn(),
  setUserId: vi.fn(),
  setUserProperties: vi.fn(),
  logEvent: vi.fn(),
  setDefaultEventParameters: vi.fn(),
}));
vi.mock('firebase/analytics', () => sdk);
const setup = vi.hoisted((): { analytics: { measurementId: string } | null } => ({
  analytics: { measurementId: 'G-TEST123' },
}));
vi.mock('../firebase/client', () => ({
  getFirebaseApp: () => ({ app: { name: 'app' }, setup }),
}));

import {
  forgetUser,
  identify,
  pageChanged,
  resetAnalyticsForTests,
  startAnalytics,
  stopAnalytics,
  track,
} from './analytics';
import { CONSENT_KEY, resetConsentForTests } from './consent';

beforeEach(() => {
  window.localStorage.clear();
  resetConsentForTests();
  resetAnalyticsForTests();
  setup.analytics = { measurementId: 'G-TEST123' };
  for (const fn of Object.values(sdk)) fn.mockClear();
});
afterEach(() => {
  window.localStorage.clear();
});

describe('Google Analytics for Firebase (D-209)', () => {
  it('turned off: nothing is loaded and nothing is sent', async () => {
    window.localStorage.setItem(CONSENT_KEY, 'denied');
    await startAnalytics();
    track('item_created', {});
    expect(sdk.initializeAnalytics).not.toHaveBeenCalled();
    expect(sdk.logEvent).not.toHaveBeenCalled();
  });

  it('on by default (no answer stored); a build with no measurement ID never starts', async () => {
    await startAnalytics();
    expect(sdk.initializeAnalytics).toHaveBeenCalledTimes(1);
    resetAnalyticsForTests();
    sdk.initializeAnalytics.mockClear();
    setup.analytics = null;
    window.localStorage.setItem(CONSENT_KEY, 'granted');
    await startAnalytics();
    expect(sdk.initializeAnalytics).not.toHaveBeenCalled();
  });

  it('on: no automatic page view; the person known by uid, role, plan and team size', async () => {
    identify('uid-1', { role: 'manager', plan: 'ultra', team_size: 4 });
    window.localStorage.setItem(CONSENT_KEY, 'granted');
    await startAnalytics();
    expect(sdk.initializeAnalytics).toHaveBeenCalledWith(
      { name: 'app' },
      { config: { send_page_view: false } },
    );
    expect(sdk.setUserId).toHaveBeenCalledWith(expect.anything(), 'uid-1');
    expect(sdk.setUserProperties).toHaveBeenCalledWith(expect.anything(), {
      role: 'manager',
      plan: 'ultra',
      team_size: 4,
    });
    track('stock_updated', { direction: 'used' });
    expect(sdk.logEvent).toHaveBeenCalledWith(expect.anything(), 'stock_updated', {
      direction: 'used',
    });
    forgetUser();
    expect(sdk.setUserId).toHaveBeenLastCalledWith(expect.anything(), null);
  });

  it('page views carry the path only, never a fragment or query', async () => {
    window.localStorage.setItem(CONSENT_KEY, 'granted');
    await startAnalytics();
    window.history.replaceState(null, '', '/invite/?x=1#t=secret');
    pageChanged();
    const location = `${window.location.origin}/invite/`;
    expect(sdk.setDefaultEventParameters).toHaveBeenCalledWith(
      expect.objectContaining({ page_location: location }),
    );
    expect(sdk.logEvent).toHaveBeenCalledWith(
      expect.anything(),
      'page_view',
      expect.objectContaining({ page_location: location }),
    );
    expect(JSON.stringify(sdk.logEvent.mock.calls)).not.toContain('secret');
    window.history.replaceState(null, '', '/');
  });

  it('Turn off stops sending; Keep on starts it without a second initialize', async () => {
    window.localStorage.setItem(CONSENT_KEY, 'granted');
    await startAnalytics();
    stopAnalytics();
    expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(expect.anything(), false);
    track('item_created', {});
    expect(sdk.logEvent).not.toHaveBeenCalled();
    await startAnalytics();
    expect(sdk.initializeAnalytics).toHaveBeenCalledTimes(1);
    expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith(expect.anything(), true);
  });
});
