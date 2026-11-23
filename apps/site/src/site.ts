/**
 * The site's script (the owner's page script, moved out of the HTML for the CSP): the menu, the
 * hash views, the pricing toggle, the copy button and the three forms (the Book page's since
 * D-203). Firebase is loaded only when a form is sent (./send).
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

const MESSAGES = {
  waitlist: 'You’re on the list. We’ll email you when your early access is ready.',
  contact: 'Thanks. Your message is in, and we reply within one business day.',
  booking: 'Thanks. We’ll email you within 1 business day to confirm a time.',
  bookingDates:
    'Choose two or three different times, Monday to Saturday, from tomorrow up to 30 days ahead.',
  phone: 'That phone number looks incomplete. Check it, or leave it empty.',
  incomplete: 'That doesn’t look complete. Check it and try again.',
  email: 'That email address looks incomplete. Check it and try again.',
  failed: 'We couldn’t send that. Try again later, or email hello@pilotbin.com.',
} as const;

function show(form: HTMLFormElement, text: string, kind: 'ok' | 'err') {
  const msg = form.querySelector<HTMLElement>('.form-msg');
  if (!msg) return;
  msg.textContent = text;
  msg.className = `form-msg ${kind}`;
}

function field(form: HTMLFormElement, name: string): string {
  const el = form.elements.namedItem(name);
  if (el instanceof RadioNodeList) return el.value;
  return el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
    ? el.value.normalize('NFKC').trim()
    : '';
}

function currentView(): string {
  return document.querySelector<HTMLElement>('.view:not([hidden])')?.dataset['view'] ?? 'home';
}

type Payload =
  { data: Record<string, unknown> } | { problem: keyof typeof MESSAGES; focus: string };

/** The booking time zone and range (packages/shared BOOKING_*; the page test checks they agree). */
const BOOKING_ZONE = 'America/Toronto';
const BOOKING_DAYS_AHEAD = 30;
const DAY_MS = 86_400_000;

/** Today's date in Toronto, "YYYY-MM-DD". */
export function torontoToday(nowMs: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BOOKING_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const keyMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
const keyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Tomorrow to 30 days on, never a Sunday: the rule the server applies (bookingDateAllowed). */
export function bookingDateOk(key: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(key) || keyOf(keyMs(key) || 0) !== key) return false;
  const ahead = Math.round((keyMs(key) - keyMs(today)) / DAY_MS);
  return ahead >= 1 && ahead <= BOOKING_DAYS_AHEAD && new Date(keyMs(key)).getUTCDay() !== 0;
}

const PHONE = /^\+?[\d\s().-]{7,25}$/u;

/** The Book page's request (requestBookingInputSchema), in the order the form asks. */
function bookingPayload(form: HTMLFormElement, today: string): Payload {
  const topic = field(form, 'topic');
  const meeting = field(form, 'meeting');
  const importing = topic === 'import_help';
  const city = field(form, 'city');
  if (meeting === 'in_person' && city === '') return { problem: 'incomplete', focus: 'city' };
  const times: Array<{ date: string; period: string }> = [];
  for (const n of ['1', '2', '3']) {
    const date = field(form, `date${n}`);
    if (date === '' && n === '3') continue;
    if (!bookingDateOk(date, today)) return { problem: 'bookingDates', focus: `date${n}` };
    const time = { date, period: field(form, `period${n}`) };
    if (times.some((t) => t.date === time.date && t.period === time.period)) {
      return { problem: 'bookingDates', focus: `date${n}` };
    }
    times.push(time);
  }
  const name = field(form, 'name');
  if (name === '') return { problem: 'incomplete', focus: 'name' };
  const email = field(form, 'email');
  if (!EMAIL.test(email)) return { problem: 'email', focus: 'email' };
  const business = field(form, 'business');
  if (business === '') return { problem: 'incomplete', focus: 'business' };
  const phone = field(form, 'phone');
  const digits = (phone.match(/\d/gu) ?? []).length;
  if (phone !== '' && (!PHONE.test(phone) || digits < 7 || digits > 15)) {
    return { problem: 'phone', focus: 'phone' };
  }
  for (const name of ['industry', 'locations', 'teamSize']) {
    if (field(form, name) === '') return { problem: 'incomplete', focus: name };
  }
  const note = field(form, 'note');
  return {
    data: {
      topic,
      ...(importing
        ? { importMethod: field(form, 'importMethod'), itemCount: field(form, 'itemCount') }
        : {}),
      meeting,
      ...(meeting === 'in_person' ? { city } : {}),
      times,
      name,
      email,
      business,
      ...(phone === '' ? {} : { phone }),
      industry: field(form, 'industry'),
      locations: field(form, 'locations'),
      teamSize: field(form, 'teamSize'),
      ...(note === '' ? {} : { note }),
      consentVersion: form.dataset['consent'] ?? '',
      companyWebsite: field(form, 'company_website'),
      page: currentView(),
    },
  };
}

/** The payload, as the functions' strict input schemas take it, or why it can't be sent. */
export function formPayload(form: HTMLFormElement, nowMs = Date.now()): Payload {
  const kind = form.dataset['form'];
  if (kind === 'booking') return bookingPayload(form, torontoToday(nowMs));
  const email = field(form, 'email');
  if (!EMAIL.test(email)) return { problem: 'email', focus: 'email' };
  const common = {
    email,
    consentVersion: form.dataset['consent'] ?? '',
    companyWebsite: field(form, 'company_website'),
    page: currentView(),
  };
  if (kind === 'waitlist') {
    const shopAnswer = field(form, 'shopAnswer');
    return { data: { ...common, ...(shopAnswer === '' ? {} : { shopAnswer }) } };
  }
  const name = field(form, 'name');
  const message = field(form, 'message');
  if (name === '') return { problem: 'incomplete', focus: 'name' };
  if (message === '') return { problem: 'incomplete', focus: 'message' };
  const business = field(form, 'business');
  return {
    data: {
      ...common,
      name,
      ...(business === '' ? {} : { business }),
      topic: field(form, 'topic'),
      message,
    },
  };
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

const CALLABLES = {
  waitlist: 'joinWaitlist',
  contact: 'sendContactMessage',
  booking: 'requestBooking',
} as const;

export async function submit(form: HTMLFormElement): Promise<void> {
  const named = form.dataset['form'];
  const kind = named === 'contact' || named === 'booking' ? named : 'waitlist';
  const payload = formPayload(form);
  if ('problem' in payload) {
    show(form, MESSAGES[payload.problem], 'err');
    const el = form.elements.namedItem(payload.focus);
    if (el instanceof HTMLElement) el.focus();
    return;
  }
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    const { send } = await import('./send');
    await send(CALLABLES[kind], payload.data);
    form.reset();
    bookingParts(form);
    // Sent: the button stays off, so the same form isn't sent twice (owner, 2026-11-04).
    show(form, MESSAGES[kind], 'ok');
  } catch (error) {
    // Uniform answers (§4): a field the server refused, or anything else. Try again is allowed.
    show(
      form,
      errorCode(error) === 'functions/invalid-argument' ? MESSAGES.incomplete : MESSAGES.failed,
      'err',
    );
    if (button) button.disabled = false;
  }
}

/** Shows the questions that belong to the answers chosen: import help, in person, a spreadsheet. */
export function bookingParts(form: HTMLFormElement) {
  const chosen = new Set(['topic', 'meeting', 'importMethod'].map((name) => field(form, name)));
  for (const part of form.querySelectorAll<HTMLElement>('[data-when]')) {
    part.hidden = !chosen.has(part.dataset['when'] ?? '');
  }
}

/** The Book page's form: its parts follow the answers, and the days offered are the allowed ones. */
export function bookingForms(scope: ParentNode = document, nowMs = Date.now()) {
  const today = torontoToday(nowMs);
  for (const form of scope.querySelectorAll<HTMLFormElement>('form[data-form="booking"]')) {
    for (const input of form.querySelectorAll<HTMLInputElement>('input[type="date"]')) {
      input.min = keyOf(keyMs(today) + DAY_MS);
      input.max = keyOf(keyMs(today) + BOOKING_DAYS_AHEAD * DAY_MS);
    }
    form.addEventListener('change', () => {
      bookingParts(form);
    });
    bookingParts(form);
  }
}

function menu() {
  const button = document.querySelector<HTMLButtonElement>('.menu-btn');
  const nav = document.getElementById('site-nav');
  if (!button || !nav) return;
  const close = () => {
    nav.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    button.textContent = 'Menu';
  };
  button.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    button.textContent = open ? 'Close' : 'Menu';
  });
  nav.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('a')) close();
  });
}

/** Each view's Monthly / Yearly toggle (Home and Pricing) changes that view's prices only. */
function billing() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('.billing button')) {
    button.addEventListener('click', () => {
      const yearly = button.dataset['billing'] === 'yearly';
      const group = button.closest('.billing');
      const scope = button.closest('.view') ?? document;
      group?.classList.toggle('is-yearly', yearly);
      for (const t of group?.querySelectorAll('button') ?? []) {
        t.setAttribute('aria-pressed', t === button ? 'true' : 'false');
      }
      for (const el of scope.querySelectorAll<HTMLElement>('[data-monthly]')) {
        el.textContent = (yearly ? el.dataset['yearly'] : el.dataset['monthly']) ?? '';
      }
      for (const el of scope.querySelectorAll<HTMLElement>('[data-per]')) {
        el.textContent = '/month';
      }
      for (const el of scope.querySelectorAll<HTMLElement>('[data-billed]')) {
        el.textContent = yearly ? (el.dataset['billed'] ?? '') : 'Billed monthly';
        el.classList.toggle('yearly', yearly);
      }
      planLinks(scope);
    });
  }
}

/**
 * CAD for a browser set to Canadian English or French, USD otherwise (owner, D-178): the
 * browser's own languages only, never an IP lookup.
 */
export function defaultCurrency(languages: readonly string[]): 'usd' | 'cad' {
  return languages.some((l) => /^(en|fr)-CA$/i.test(l)) ? 'cad' : 'usd';
}

/** This browser's currency (`defaultCurrency`); USD when its languages can't be read. */
function browserCurrency(): 'usd' | 'cad' {
  try {
    const nav = globalThis.navigator;
    return defaultCurrency(nav.languages.length > 0 ? nav.languages : [nav.language]);
  } catch {
    return 'usd';
  }
}

/**
 * The plan buttons go to sign-up with the plan and period shown, and the browser's currency
 * (no USD / CAD switch on the page since 2026-11-17), which the app keeps for its billing page and
 * Stripe Checkout (D-178).
 */
export function planLinks(scope: ParentNode = document, currency = browserCurrency()) {
  const yearly = scope.querySelector('.billing')?.classList.contains('is-yearly') ?? false;
  for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[data-plan]')) {
    const url = new URL(link.href);
    url.searchParams.set('plan', link.dataset['plan'] ?? '');
    url.searchParams.set('billing', yearly ? 'yearly' : 'monthly');
    url.searchParams.set('currency', currency);
    link.href = url.toString();
  }
}

function copyButtons() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('.copy-btn')) {
    button.addEventListener('click', () => {
      const code = button.parentElement?.querySelector('code');
      const select = () => {
        if (!code) return;
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      };
      navigator.clipboard.writeText(code?.textContent ?? '').then(() => {
        button.textContent = 'Copied';
        setTimeout(() => (button.textContent = 'Copy'), 1500);
      }, select);
    });
  }
}

/** YouTube video ids are 11 characters of letters, digits, `-` and `_`. */
const VIDEO_ID = /^[\w-]{11}$/u;

/**
 * The home page video: a thumbnail and a play button until clicked, then YouTube's privacy-enhanced
 * player (youtube-nocookie.com), so nothing from YouTube loads or sets cookies before the visitor
 * asks for it. The CSP allows that frame and the thumbnail (firebase.site*.json).
 */
export function videos(scope: ParentNode = document) {
  for (const box of scope.querySelectorAll<HTMLElement>('.hero-video[data-video-id]')) {
    const id = box.dataset['videoId'] ?? '';
    const button = box.querySelector<HTMLButtonElement>('.video-facade');
    if (!VIDEO_ID.test(id) || button === null) continue;
    button.addEventListener('click', () => {
      const frame = document.createElement('iframe');
      frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
      frame.title = 'Pilotbin video';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.className = 'video-frame';
      button.replaceWith(frame);
      frame.focus();
    });
  }
}

/**
 * The views with a path of their own, `/privacy` and `/terms`, so they can be typed and shared
 * (Hosting rewrites both to this page, firebase.site.json). Every other view is a hash.
 */
export const PATH_VIEWS = ['privacy', 'terms'] as const;

/** The view a path names (`/privacy`, `/terms/`), or undefined. */
function pathView(): string | undefined {
  const name = location.pathname.replace(/\/+$/u, '').slice(1);
  return (PATH_VIEWS as readonly string[]).includes(name) ? name : undefined;
}

/**
 * The views: the hash's, else the path's, else home. A hash that names an element, not a view (the
 * skip link's #main), keeps the view.
 */
export function route() {
  const views = [...document.querySelectorAll<HTMLElement>('.view')];
  const id = location.hash ? location.hash.slice(1) : (pathView() ?? 'home');
  const view = views.find((v) => v.dataset['view'] === id);
  if (view === undefined && id !== '' && document.getElementById(id) !== null) return;
  const shown = view ?? views[0];
  if (shown === undefined) return;
  for (const v of views) v.hidden = v !== shown;
  for (const a of document.querySelectorAll('#site-nav a')) {
    if (a.getAttribute('href') === shown.dataset['nav']) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (shown.dataset['title']) document.title = shown.dataset['title'];
  window.scrollTo(0, 0);
}

export function start() {
  menu();
  billing();
  planLinks();
  copyButtons();
  videos();
  bookingForms();
  document.addEventListener('submit', (event) => {
    if (!(event.target instanceof HTMLFormElement) || !event.target.matches('form[data-form]')) {
      return;
    }
    event.preventDefault();
    void submit(event.target);
  });
  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());
  window.addEventListener('hashchange', route);
  route();
}
