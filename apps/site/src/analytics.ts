/**
 * Google Analytics for the marketing site (D-209), only after the visitor allows it. Until then
 * the page loads nothing from Google: no gtag.js, no cookie, no request. The choice is kept in
 * this browser's storage; "Analytics choices" in the footer asks again. A build with no
 * measurement ID (dev, the emulators) has no analytics and never shows the question.
 */
export type AnalyticsChoice = 'granted' | 'denied';

export const CHOICE_KEY = 'pilotbin.analytics';

/** The visitor's stored answer, or undefined (never asked, or storage blocked). */
export function storedChoice(): AnalyticsChoice | undefined {
  try {
    const value = window.localStorage.getItem(CHOICE_KEY);
    return value === 'granted' || value === 'denied' ? value : undefined;
  } catch {
    return undefined;
  }
}

function saveChoice(choice: AnalyticsChoice) {
  try {
    window.localStorage.setItem(CHOICE_KEY, choice);
  } catch {
    // Storage blocked: the answer holds for this page only.
  }
}

type Gtag = (...args: unknown[]) => void;
interface GtagWindow {
  dataLayer?: unknown[];
  gtag?: Gtag;
}

let measurementId = '';

/** True once gtag.js has been asked for (consent given on a build with an ID). */
export function analyticsOn(): boolean {
  return (window as GtagWindow).gtag !== undefined;
}

/** Google's snippet, as module code (the CSP refuses inline scripts). */
function load(id: string) {
  if (analyticsOn()) return;
  const w = window as GtagWindow;
  w.dataLayer = w.dataLayer ?? [];
  // gtag.js reads `arguments` objects from the data layer, not arrays.
  w.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    w.dataLayer?.push(arguments);
  };
  w.gtag('js', new Date());
  w.gtag('config', id);
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.append(script);
}

/** Sends an event when analytics is on; otherwise nothing. No personal data in `params`. */
export function track(name: string, params: Record<string, string | number> = {}) {
  (window as GtagWindow).gtag?.('event', name, params);
}

/**
 * Where a "Start free trial" link sits, for click_start_trial's `location`: an explicit
 * data-track-location, the header, footer or hero, a plan's link (pricing), an industry page
 * (`print_shops_page`), else the view (`home`, `faq`).
 */
export function trialLocation(link: Element, path = location.pathname): string {
  const marked = link.closest<HTMLElement>('[data-track-location]');
  if (marked) return marked.dataset['trackLocation'] ?? 'page';
  if (link.closest('header')) return 'header';
  if (link.closest('footer')) return 'footer';
  if (link.closest('.hx-hero')) return 'hero';
  if ((link.getAttribute('href') ?? '').includes('plan=')) return 'pricing';
  const page = /^\/industries\/([a-z0-9-]+)/u.exec(path)?.[1];
  if (page) return `${page.replace(/-/gu, '_')}_page`;
  if (path.startsWith('/industries')) return 'industries_page';
  return link.closest<HTMLElement>('.view')?.dataset['view'] ?? 'page';
}

const TRIAL_LINK = 'a[href^="https://app.pilotbin.com/signup"]';

function bar(): HTMLElement | null {
  return document.getElementById('analytics-consent');
}

function choose(choice: AnalyticsChoice) {
  saveChoice(choice);
  const el = bar();
  if (el) el.hidden = true;
  if (choice === 'granted') load(measurementId);
  else if (analyticsOn()) {
    // Withdrawn after loading: stop sending now; the next page loads without it.
    (window as GtagWindow).gtag?.('consent', 'update', { analytics_storage: 'denied' });
    window.location.reload();
  }
}

/** Sets up the question, the footer's "Analytics choices" and the trial-link clicks. */
export function analytics(id: string, scope: ParentNode = document) {
  measurementId = id;
  const choices = scope.querySelectorAll<HTMLElement>('[data-analytics-choices]');
  if (id === '') {
    for (const el of choices) el.closest('li')?.remove();
    return;
  }
  const el = bar();
  for (const button of el?.querySelectorAll<HTMLButtonElement>('[data-consent]') ?? []) {
    button.addEventListener('click', () => {
      choose(button.dataset['consent'] === 'granted' ? 'granted' : 'denied');
    });
  }
  for (const button of choices) {
    button.addEventListener('click', () => {
      if (!el) return;
      el.hidden = false;
      el.querySelector<HTMLButtonElement>('[data-consent]')?.focus();
    });
  }
  const choice = storedChoice();
  if (choice === 'granted') load(id);
  else if (choice === undefined && el) el.hidden = false;
  scope.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest(TRIAL_LINK) : null;
    if (link) track('click_start_trial', { location: trialLocation(link) });
  });
}
