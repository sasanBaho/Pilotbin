/**
 * The site's script (the owner's page script, moved out of the HTML for the CSP): the menu, the
 * hash views, the pricing toggle, the copy button and the two forms. Firebase is loaded only when
 * a form is sent (./send).
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

const MESSAGES = {
  waitlist: 'You’re on the list. We’ll email you when your early access is ready.',
  contact: 'Thanks. Your message is in, and we reply within one business day.',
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
  return el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
    ? el.value.normalize('NFKC').trim()
    : '';
}

function currentView(): string {
  return document.querySelector<HTMLElement>('.view:not([hidden])')?.dataset['view'] ?? 'home';
}

/** The payload, as the functions' strict input schemas take it, or why it can't be sent. */
export function formPayload(
  form: HTMLFormElement,
): { data: Record<string, string> } | { problem: keyof typeof MESSAGES; focus: string } {
  const kind = form.dataset['form'];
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

export async function submit(form: HTMLFormElement): Promise<void> {
  const kind = form.dataset['form'] === 'contact' ? 'contact' : 'waitlist';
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
    await send(kind === 'waitlist' ? 'joinWaitlist' : 'sendContactMessage', payload.data);
    form.reset();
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

/**
 * The pricing page's plan buttons go to sign-up with the plan, period and currency shown, which
 * the app keeps for its billing page and Stripe Checkout (D-178).
 */
export function planLinks(scope: ParentNode = document) {
  const yearly = scope.querySelector('.billing')?.classList.contains('is-yearly') ?? false;
  const currency =
    scope.querySelector<HTMLElement>('.currency button[aria-pressed="true"]')?.dataset[
      'currency'
    ] ?? 'usd';
  for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[data-plan]')) {
    const url = new URL(link.href);
    url.searchParams.set('plan', link.dataset['plan'] ?? '');
    url.searchParams.set('billing', yearly ? 'yearly' : 'monthly');
    url.searchParams.set('currency', currency);
    link.href = url.toString();
  }
}

/** The pricing page's USD / CAD toggle: the note and the plan buttons follow it. */
function currencyToggle() {
  const choose = (group: Element, value: string) => {
    for (const b of group.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', b.dataset['currency'] === value ? 'true' : 'false');
    }
    const scope = group.closest('.view') ?? document;
    for (const el of scope.querySelectorAll('[data-currency-name]')) {
      el.textContent = value.toUpperCase();
    }
    planLinks(scope);
  };
  let languages: readonly string[] = [];
  try {
    languages = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  } catch {
    // No languages: USD.
  }
  for (const group of document.querySelectorAll('.currency')) {
    choose(group, defaultCurrency(languages));
    for (const button of group.querySelectorAll<HTMLButtonElement>('button')) {
      button.addEventListener('click', () => {
        choose(group, button.dataset['currency'] ?? 'usd');
      });
    }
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
  currencyToggle();
  copyButtons();
  videos();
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
