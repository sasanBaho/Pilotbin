'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';

import { PrivacyLink } from '../../../components/legal-links';
import { Button } from '../../../components/ui/button';
import {
  analyticsConfigured,
  pageChanged,
  startAnalytics,
  stopAnalytics,
} from '../../../lib/analytics/analytics';
import {
  questionOpen,
  saveChoice,
  subscribeConsent,
  type AnalyticsChoice,
} from '../../../lib/analytics/consent';

export const CONSENT_TEXT = {
  title: 'Allow analytics?',
  body: "We'd like to use Google Analytics to see which features are used. It never gets your name, email, company name or item names. You can change your mind under Analytics in the account menu.",
  allow: 'Allow',
  decline: 'No thanks',
} as const;

/**
 * "Allow analytics?" (D-209) at the foot of every screen until answered, and again when the
 * account menu's Analytics asks. Allow starts Google Analytics for Firebase; No thanks stops it.
 * A build with no measurement ID (the emulators, dev) never shows it. Also reports each page view,
 * by path only, once analytics is on.
 */
export function AnalyticsConsent() {
  // Read in the browser only: the static build has no Firebase app.
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    setConfigured(analyticsConfigured());
  }, []);
  const open = useSyncExternalStore(subscribeConsent, questionOpen, () => false);
  const pathname = usePathname();
  const titleId = useId();

  useEffect(() => {
    if (!configured) return;
    void startAnalytics().then(pageChanged);
  }, [configured, pathname]);

  if (!configured || !open) return null;

  function choose(choice: AnalyticsChoice) {
    saveChoice(choice);
    if (choice === 'granted') void startAnalytics().then(pageChanged);
    else stopAnalytics();
  }

  return (
    <section
      aria-labelledby={titleId}
      className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-surface px-4 py-4 shadow-lg"
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-[1_1_320px]">
          <h2 id={titleId} className="font-bold text-fg">
            {CONSENT_TEXT.title}
          </h2>
          <p className="text-sm text-fg-muted">
            {CONSENT_TEXT.body} <PrivacyLink />
          </p>
        </div>
        <div className="flex gap-3">
          <Button
            onClick={() => {
              choose('granted');
            }}
          >
            {CONSENT_TEXT.allow}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              choose('denied');
            }}
          >
            {CONSENT_TEXT.decline}
          </Button>
        </div>
      </div>
    </section>
  );
}
