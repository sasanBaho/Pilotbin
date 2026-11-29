/**
 * The site's script (the owner's page script, moved out of the HTML for the CSP): the menu, the
 * hash views, the pricing toggle, the copy button and the three forms (the Book page's since
 * D-203). Firebase is loaded only when a form is sent (./send); Google Analytics on load, unless
 * the visitor turned it off (./analytics, D-209).
 */
import { analytics, track } from './analytics';
import { SITE_CONFIG } from './config';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

const MESSAGES = {
  waitlist: 'You’re on the list. We’ll email you when your early access is ready.',
  contact: 'Thanks. Your message is in, and we reply within one business day.',
  bookingDates:
    'Choose two different times, Monday to Saturday, from tomorrow up to 30 days ahead.',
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

/** Empty, or 7 to 15 digits written the usual ways. */
function phoneOk(phone: string): boolean {
  const digits = (phone.match(/\d/gu) ?? []).length;
  return phone === '' || (PHONE.test(phone) && digits >= 7 && digits <= 15);
}

/** The Book page's request (requestBookingInputSchema), in the order the form asks. */
function bookingPayload(form: HTMLFormElement, today: string): Payload {
  const topic = field(form, 'topic');
  const meeting = field(form, 'meeting');
  const importing = topic === 'import_help';
  if (importing && field(form, 'importMethod') === '') {
    return { problem: 'incomplete', focus: 'importMethod' };
  }
  if (importing && field(form, 'itemCount') === '') {
    return { problem: 'incomplete', focus: 'itemCount' };
  }
  const city = field(form, 'city');
  if (meeting === 'in_person' && city === '') return { problem: 'incomplete', focus: 'city' };
  const times: Array<{ date: string; period: string }> = [];
  for (const n of ['1', '2']) {
    const date = field(form, `date${n}`);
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
  if (!phoneOk(phone)) return { problem: 'phone', focus: 'phone' };
  for (const name of ['topic', 'meeting', 'industry', 'locations', 'teamSize']) {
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
  // The Book page asks one step at a time: Enter before the last step means Next.
  if (kind === 'booking' && bookingStep(form) !== 'note') {
    bookingMove(form, 1);
    return;
  }
  const payload = formPayload(form);
  if ('problem' in payload) {
    const el = form.elements.namedItem(payload.focus);
    const target = el instanceof RadioNodeList ? el[0] : el;
    const step = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-step]') : null;
    if (kind === 'booking' && step)
      bookingGo(form, (step.dataset['step'] ?? 'topic') as BookingStep);
    show(form, MESSAGES[payload.problem], 'err');
    if (target instanceof HTMLElement) target.focus();
    return;
  }
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  if (kind === 'booking') bookingBusy(form, true);
  try {
    const { send } = await import('./send');
    await send(CALLABLES[kind], payload.data);
    track('generate_lead', { form: kind });
    if (kind === 'booking') {
      bookingDone(form, payload.data);
      return;
    }
    form.reset();
    // Sent: the button stays off, so the same form isn't sent twice (owner, 2026-11-04).
    show(form, MESSAGES[kind], 'ok');
  } catch (error) {
    // Uniform answers (§4): a field the server refused, or anything else. Try again is allowed.
    if (kind === 'booking') bookingBusy(form, false);
    show(
      form,
      errorCode(error) === 'functions/invalid-argument' ? MESSAGES.incomplete : MESSAGES.failed,
      'err',
    );
    if (button) button.disabled = false;
  }
}

/** Shows the parts that belong to the answers chosen: in person or Zoom, a spreadsheet. */
export function bookingParts(form: HTMLFormElement) {
  const chosen = new Set(['topic', 'meeting', 'importMethod'].map((name) => field(form, name)));
  for (const part of form.querySelectorAll<HTMLElement>('[data-when]')) {
    part.hidden = !chosen.has(part.dataset['when'] ?? '');
  }
}

/**
 * The Book page asks one question at a time (owner, 2026-11-23): what it's about, the inventory
 * (import help only), how to meet, the city (in person) and two times, about you, then a note and
 * Send. Next turns on once the step's required answers are in.
 */
const BOOKING_STEPS = ['topic', 'import', 'meeting', 'when', 'about', 'note'] as const;
export type BookingStep = (typeof BOOKING_STEPS)[number];

/** The steps this person goes through: the inventory questions only for import help. */
export function bookingSteps(form: HTMLFormElement): BookingStep[] {
  return BOOKING_STEPS.filter((s) => s !== 'import' || field(form, 'topic') === 'import_help');
}

/** The step on screen. */
export function bookingStep(form: HTMLFormElement): BookingStep {
  const shown = form.querySelector<HTMLElement>('[data-step]:not([hidden])')?.dataset['step'];
  return BOOKING_STEPS.find((s) => s === shown) ?? 'topic';
}

const todayOf = (form: HTMLFormElement) => form.dataset['today'] ?? torontoToday(Date.now());

/** Whether a step's required answers are in; and what's wrong with an answer given but not valid. */
export function bookingStepState(
  form: HTMLFormElement,
  step: BookingStep,
  today = todayOf(form),
): { ready: boolean; problem?: keyof typeof MESSAGES } {
  const has = (...names: string[]) => names.every((name) => field(form, name) !== '');
  switch (step) {
    case 'topic':
      return { ready: has('topic') };
    case 'import':
      return { ready: has('importMethod', 'itemCount') };
    case 'meeting':
      return { ready: has('meeting') };
    case 'when': {
      const times = ['1', '2'].map((n) => ({
        date: field(form, `date${n}`),
        period: field(form, `period${n}`),
      }));
      const [a, b] = times;
      const same = a !== undefined && b !== undefined && a.date === b.date && a.period === b.period;
      if (
        times.some((t) => t.date !== '' && !bookingDateOk(t.date, today)) ||
        (same && a.date !== '')
      ) {
        return { ready: false, problem: 'bookingDates' };
      }
      const place = field(form, 'meeting') !== 'in_person' || has('city');
      return { ready: place && has('date1', 'date2') };
    }
    case 'about': {
      const email = field(form, 'email');
      if (email !== '' && !EMAIL.test(email)) return { ready: false, problem: 'email' };
      if (!phoneOk(field(form, 'phone'))) return { ready: false, problem: 'phone' };
      return { ready: has('name', 'email', 'business', 'industry', 'locations', 'teamSize') };
    }
    case 'note':
      return { ready: true };
  }
}

/**
 * Draws the step on screen: the count, the step list and bar, Back / Next / Send, and Next on only
 * when the step is complete. A problem is shown after a field is left (`change`), and cleared as
 * soon as it's fixed.
 */
function bookingDraw(form: HTMLFormElement, showProblem = false) {
  bookingParts(form);
  const steps = bookingSteps(form);
  const step = bookingStep(form);
  const at = Math.max(0, steps.indexOf(step));
  const last = at === steps.length - 1;
  const text = (selector: string, value: string) => {
    const el = form.querySelector(selector);
    if (el) el.textContent = value;
  };
  text('[data-step-now]', String(at + 1));
  text('[data-step-total]', String(steps.length));
  for (const li of form.querySelectorAll<HTMLElement>('.book-steps li')) {
    const i = steps.indexOf(li.dataset['for'] as BookingStep);
    li.hidden = i < 0;
    li.dataset['state'] = i < at ? 'done' : i === at ? 'current' : 'todo';
    if (i === at) text('[data-step-name]', li.textContent);
  }
  const bar = form.querySelector<HTMLElement>('.book-bar span');
  if (bar) bar.style.width = `${String(((at + 1) / steps.length) * 100)}%`;
  const button = (name: string) => form.querySelector<HTMLButtonElement>(`[data-${name}]`);
  const back = button('back');
  const next = button('next');
  const send = button('send');
  if (back) back.hidden = at === 0;
  if (next) next.hidden = last;
  if (send) send.hidden = !last;
  const state = bookingStepState(form, step);
  if (next) next.disabled = !state.ready;
  const msg = form.querySelector<HTMLElement>(`[data-step="${step}"] [data-step-msg]`);
  if (msg && (showProblem || state.problem === undefined)) {
    msg.textContent = state.problem === undefined ? '' : MESSAGES[state.problem];
  }
}

/** Shows one step, from the right (Next) or the left (Back), and moves focus to its question. */
export function bookingGo(form: HTMLFormElement, step: BookingStep, back = false, focus = true) {
  for (const section of form.querySelectorAll<HTMLElement>('[data-step]')) {
    const on = section.dataset['step'] === step;
    section.hidden = !on;
    section.classList.toggle('from-back', on && back);
  }
  show(form, '', 'ok');
  bookingDraw(form);
  if (!focus) return;
  form.querySelector<HTMLElement>(`[data-step="${step}"] h2`)?.focus({ preventScroll: true });
  if (form.getBoundingClientRect().top < 0) form.scrollIntoView({ block: 'start' });
}

/** Next (1) or Back (-1). Next only from a complete step. */
export function bookingMove(form: HTMLFormElement, by: 1 | -1) {
  const steps = bookingSteps(form);
  const at = steps.indexOf(bookingStep(form));
  if (by === 1 && !bookingStepState(form, steps[at] ?? 'topic').ready) {
    bookingDraw(form, true);
    return;
  }
  const to = steps[at + by];
  if (to !== undefined) bookingGo(form, to, by === -1);
}

/** Sending: a spinner and "Sending…" on the button, and Back off until the answer comes. */
function bookingBusy(form: HTMLFormElement, busy: boolean) {
  const send = form.querySelector<HTMLButtonElement>('[data-send]');
  send?.classList.toggle('is-busy', busy);
  const label = send?.querySelector('[data-send-label]');
  if (label) label.textContent = busy ? 'Sending…' : 'Send request';
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
  const back = form.querySelector<HTMLButtonElement>('[data-back]');
  if (back) back.disabled = busy;
}

const DAY_TEXT = new Intl.DateTimeFormat('en-CA', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
});

/** Sent: the form gives way to the thank-you, which repeats the meeting, the city and the times. */
function bookingDone(form: HTMLFormElement, data: Record<string, unknown>) {
  const done = form.parentElement?.querySelector<HTMLElement>('[data-book-done]');
  const periods = new Map(
    [...form.querySelectorAll<HTMLOptionElement>('select[name="period1"] option')].map((o) => [
      o.value,
      o.textContent.trim(),
    ]),
  );
  const times = (data['times'] as Array<{ date: string; period: string }> | undefined) ?? [];
  const city = typeof data['city'] === 'string' ? data['city'] : '';
  form.reset();
  bookingBusy(form, false);
  bookingGo(form, 'topic', false, false);
  if (!done) return;
  const put = (name: string, value: string) => {
    const el = done.querySelector(`[data-done="${name}"]`);
    if (el) el.textContent = value;
  };
  put('email', typeof data['email'] === 'string' ? data['email'] : '');
  put(
    'meeting',
    data['meeting'] === 'in_person' ? 'In-person visit, about 1 hour' : 'Zoom call, 30 minutes',
  );
  put('city', city);
  const cityRow = done.querySelector<HTMLElement>('[data-done-row="city"]');
  if (cityRow) cityRow.hidden = city === '';
  const list = done.querySelector('[data-done="times"]');
  list?.replaceChildren(
    ...times.map((t) => {
      const li = document.createElement('li');
      li.textContent = `${DAY_TEXT.format(new Date(keyMs(t.date)))} · ${periods.get(t.period) ?? ''}`;
      return li;
    }),
  );
  form.hidden = true;
  done.hidden = false;
  done.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  if (done.getBoundingClientRect().top < 0) done.scrollIntoView({ block: 'start' });
}

/** The Book page's form: one step at a time, and the days offered are the allowed ones. */
export function bookingForms(scope: ParentNode = document, nowMs = Date.now()) {
  const today = torontoToday(nowMs);
  for (const form of scope.querySelectorAll<HTMLFormElement>('form[data-form="booking"]')) {
    form.dataset['today'] = today;
    for (const input of form.querySelectorAll<HTMLInputElement>('input[type="date"]')) {
      input.min = keyOf(keyMs(today) + DAY_MS);
      input.max = keyOf(keyMs(today) + BOOKING_DAYS_AHEAD * DAY_MS);
    }
    form.addEventListener('input', () => {
      bookingDraw(form);
    });
    form.addEventListener('change', () => {
      bookingDraw(form, true);
    });
    form.querySelector('[data-next]')?.addEventListener('click', () => {
      bookingMove(form, 1);
    });
    form.querySelector('[data-back]')?.addEventListener('click', () => {
      bookingMove(form, -1);
    });
    bookingGo(form, 'topic', false, false);
  }
}

function menu() {
  const button = document.querySelector<HTMLButtonElement>('.pb-burger, .menu-btn');
  const nav = document.getElementById('site-nav');
  if (!button || !nav) return;
  // The phone menu (D-211): an icon button, so its name is its aria-label, not its text.
  const icon = button.querySelector('svg') !== null;
  const label = (open: boolean) => {
    if (icon) button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    else button.textContent = open ? 'Close' : 'Menu';
  };
  const close = () => {
    nav.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    label(false);
  };
  button.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    label(open);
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
 * An inline video (the dental offices page): a drawn cover and a play button until clicked, then YouTube's privacy-enhanced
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
 * The home page's Watch the demo button: opens the video in a dialog with YouTube's privacy-enhanced
 * player, loaded only on click; closing the dialog removes the player so the video stops.
 */
export function demos(scope: ParentNode = document) {
  for (const button of scope.querySelectorAll<HTMLButtonElement>('button[data-demo]')) {
    const id = button.dataset['demo'] ?? '';
    const dialog = button.closest('section')?.querySelector<HTMLDialogElement>('dialog.hx-dialog');
    const holder = dialog?.querySelector<HTMLElement>('.hx-dialog-frame');
    if (!VIDEO_ID.test(id) || !dialog || !holder) continue;
    button.addEventListener('click', () => {
      const frame = document.createElement('iframe');
      frame.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&playsinline=1`;
      frame.title = 'Pilotbin demo video';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      holder.replaceChildren(frame);
      dialog.showModal();
    });
    dialog.addEventListener('close', () => {
      holder.replaceChildren();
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

/**
 * The home page's motion (D-211): the SMS alert drops in shortly after the page loads, each
 * section fades up the first time it scrolls into view, and the cost chart's bars grow. All of it
 * is CSS transitions switched on by an `is-in` class; without IntersectionObserver everything is
 * shown at once, and reduced motion is handled in the CSS.
 */
export function homeMotion(scope: ParentNode = document) {
  const toast = scope.querySelector('.pb-sms-toast');
  if (toast) {
    // It waits for the page to load and for the phone to be on screen (on a phone the hero's
    // phone is below the fold), then drops in a moment later so the visitor sees it arrive.
    const phone = toast.parentElement ?? toast;
    const show = () => {
      window.setTimeout(() => {
        toast.classList.add('is-in');
      }, 600);
    };
    const whenSeen = () => {
      if (!('IntersectionObserver' in window)) {
        show();
        return;
      }
      const seen = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          seen.disconnect();
          show();
        },
        { threshold: 0.5 },
      );
      seen.observe(phone);
    };
    if (document.readyState === 'complete') whenSeen();
    else window.addEventListener('load', whenSeen, { once: true });
  }
  // Every other page (D-212) but Privacy and Terms: its sections after the top fade up the same way.
  const others = [
    ...scope.querySelectorAll('#main main:not(.pb, .legal) > section:not(:first-child)'),
  ];
  for (const el of others) el.classList.add('pb-reveal');
  const targets = [...scope.querySelectorAll('.pb-rv, .pb-cost-chart'), ...others];
  if (!('IntersectionObserver' in window)) {
    for (const el of targets) el.classList.add('is-in');
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12 },
  );
  for (const el of targets) observer.observe(el);
}

export function start() {
  analytics(SITE_CONFIG.measurementId);
  homeMotion();
  menu();
  billing();
  planLinks();
  copyButtons();
  videos();
  demos();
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
