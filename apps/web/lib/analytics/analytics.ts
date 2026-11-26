import type * as AnalyticsSdk from 'firebase/analytics';
import type { Analytics } from 'firebase/analytics';

import { getFirebaseApp } from '../firebase/client';
import { currentChoice } from './consent';
import {
  safeLocation,
  type AnalyticsEvent,
  type AnalyticsEventName,
  type AnalyticsEvents,
} from './events';

/**
 * Google Analytics for Firebase (D-209). Off unless the build has a measurement ID (cloud only)
 * and the person chose Allow; until then firebase/analytics is not even downloaded and every
 * call here does nothing. Page views are sent by hand with the path only (no query, no fragment),
 * so an invite or unsubscribe token can never reach Google.
 */

/** What identify() sends: no name, email or company name. */
export interface AnalyticsUser {
  role: 'manager' | 'employee';
  plan: string;
  team_size: number;
}

/** Set while sending is on; `instance` stays after No thanks (Firebase allows one per app). */
let analytics: Analytics | null = null;
let instance: Analytics | undefined;
let starting: Promise<void> | undefined;
let user: { uid: string; props: AnalyticsUser } | undefined;
let sdk: typeof AnalyticsSdk | undefined;

/** True when this build has Analytics at all (a measurement ID in cloud mode). */
export function analyticsConfigured(): boolean {
  try {
    return getFirebaseApp().setup.analytics !== null;
  } catch {
    return false;
  }
}

/** Starts Analytics if configured and allowed; safe to call again. */
export function startAnalytics(): Promise<void> {
  if (analytics !== null || currentChoice() !== 'granted' || !analyticsConfigured()) {
    return Promise.resolve();
  }
  starting ??= (async () => {
    const loaded = await import('firebase/analytics');
    if (!(await loaded.isSupported())) return;
    sdk = loaded;
    instance ??= loaded.initializeAnalytics(getFirebaseApp().app, {
      config: { send_page_view: false },
    });
    loaded.setAnalyticsCollectionEnabled(instance, true);
    analytics = instance;
    if (user !== undefined) apply(user);
  })().finally(() => {
    starting = undefined;
  });
  return starting;
}

/** Stops sending at once (the person chose No thanks after allowing). */
export function stopAnalytics(): void {
  if (analytics !== null && sdk !== undefined) sdk.setAnalyticsCollectionEnabled(analytics, false);
  analytics = null;
}

function apply(next: { uid: string; props: AnalyticsUser }) {
  if (analytics === null || sdk === undefined) return;
  // The Firebase uid: a random ID, never an email.
  sdk.setUserId(analytics, next.uid);
  sdk.setUserProperties(analytics, { ...next.props });
}

/** Who is using the app, for splitting reports by role and plan; kept until Analytics starts. */
export function identify(uid: string, props: AnalyticsUser): void {
  user = { uid, props };
  apply(user);
}

/** Forgets the person (sign-out). */
export function forgetUser(): void {
  user = undefined;
  if (analytics !== null && sdk !== undefined) sdk.setUserId(analytics, null);
}

/** Sends an event when Analytics is on; otherwise nothing. */
export function track<K extends AnalyticsEventName>(name: K, params: AnalyticsEvents[K]): void {
  if (analytics === null || sdk === undefined) return;
  sdk.logEvent(analytics, name as string, params as Record<string, unknown>);
}

/**
 * A page was opened: every later event carries this page's path only (gtag would otherwise send
 * the whole address, an invite's fragment or a query included), then a page_view is sent.
 */
export function pageChanged(): void {
  if (analytics === null || sdk === undefined) return;
  const pageLocation = safeLocation(window.location.href);
  const referrer = document.referrer === '' ? '' : safeLocation(document.referrer);
  sdk.setDefaultEventParameters({ page_location: pageLocation, page_referrer: referrer });
  track('page_view', { page_location: pageLocation, page_title: document.title });
}

export function trackEvent(event: AnalyticsEvent | null): void {
  if (event !== null) track(event.name, event.params as never);
}

/** Tests only. */
export function resetAnalyticsForTests(): void {
  analytics = null;
  instance = undefined;
  starting = undefined;
  user = undefined;
  sdk = undefined;
}
