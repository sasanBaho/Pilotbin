// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import {
  BOOKING_DAYS_AHEAD,
  BOOKING_TIME_ZONE,
  bookingDateAllowed,
  CURRENT_BOOKING_CONSENT,
  GTA_CITIES,
  joinWaitlistInputSchema,
  requestBookingInputSchema,
  SITE_BOOKING_MEETINGS,
  SITE_BOOKING_PERIODS,
  SITE_BOOKING_TOPICS,
  SITE_IMPORT_METHODS,
  SITE_INDUSTRIES,
  SITE_ITEM_COUNTS,
  SITE_LOCATION_COUNTS,
  SITE_TEAM_SIZES,
  zonedDayKey,
  addDays,
  OPERATOR,
  OPERATOR_ADDRESS,
  OPERATOR_LEGAL_NAME,
  OPERATOR_PLACEHOLDER_MARK,
  TRIAL_DAYS,
  sendContactMessageInputSchema,
  SITE_CONSENT_TEXTS,
  type SiteConsentVersion,
  TERMS_VERSION,
} from '@pilotbin/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OPERATOR_PLACEHOLDER_MARK as SCRIPT_PLACEHOLDER_MARK,
  operatorPlaceholderProblems,
} from '../../../scripts/lib/operator-final.mjs';
import { inlineProblems, parsePageSource, separatePage } from '../../../scripts/lib/site-build.mjs';
import {
  fillPage,
  OPERATOR_INFO,
  PAGE_VALUES,
  SENDER,
  TERMS_VERSION as SITE_TERMS_VERSION,
  ULTRA_MEMBERS,
} from '../site.config.mjs';

vi.stubGlobal('__SITE_CONFIG__', {
  mode: 'emulator',
  projectId: 'demo-pilotbin',
  apiKey: 'demo-key',
  appId: 'demo-app',
  appCheckSiteKey: '',
  region: 'northamerica-northeast2',
  functionsEmulator: '127.0.0.1:5001',
  measurementId: '',
});
// The forms' network module: each test says how the send ends.
const sent = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../src/send', () => sent);
const {
  bookingDateOk,
  bookingForms,
  bookingGo,
  bookingMove,
  bookingParts,
  bookingStep,
  defaultCurrency,
  formPayload,
  planLinks,
  route,
  submit,
  demos,
  torontoToday,
  videos,
} = await import('../src/site');

/** The marketing site's page (docs/design/marketing-site.md §2, §5, §6). */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SOURCE = read('../src/index.html');
const HTML = fillPage(SOURCE);
const CSS = read('../src/site.css');
const SCRIPTS = read('../src/site.ts') + read('../src/send.ts');

beforeAll(() => {
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    HTML,
    'text/html',
  ).documentElement.innerHTML;
});

const views = () => [...document.querySelectorAll<HTMLElement>('.view')];
const text = (el: Element) => el.textContent.replace(/\s+/g, ' ').trim();

describe('the page', () => {
  it('has no inline script, style or event handler (the CSP allows none)', () => {
    expect(inlineProblems(HTML)).toEqual([]);
  });

  it('every hash link has its view, or names an element of the page', () => {
    const ids = new Set(views().map((v) => v.dataset['view']));
    const links = [...document.querySelectorAll('a[href^="#"]')].map((a) =>
      (a.getAttribute('href') ?? '').slice(1),
    );
    expect(links.length).toBeGreaterThan(30);
    for (const id of links) {
      expect(ids.has(id) || document.getElementById(id) !== null, `#${id}`).toBe(true);
    }
  });

  it('every view has a title, and its id is one the functions accept as `page`', () => {
    expect(views().map((v) => v.dataset['view'])).toEqual([
      'home',
      'features',
      'pricing',
      'use-cases',
      'faq',
      'contact',
      'book',
      'about',
      'waitlist',
      'compare-spreadsheets',
      'privacy',
      'terms',
    ]);
    for (const view of views()) {
      expect(view.dataset['title'], view.dataset['view']).toMatch(/Pilotbin/);
      expect(view.dataset['view']).toMatch(/^[a-z][a-z-]{0,39}$/);
    }
  });

  // The launch home (D-211): the industry chips wrap, so the list needs no scrolling or focus.
  it('the home’s industry chips are a named list', () => {
    const strip = document.querySelector('[data-view="home"] .pb-chips');
    const title = document.getElementById(strip?.getAttribute('aria-labelledby') ?? '');
    expect(text(title as Element)).toBe('Built for businesses that run on supplies');
    expect(strip?.querySelectorAll('li').length).toBe(8);
  });

  it('every form field has a label (the honeypots aside, hidden from everyone)', () => {
    const fields = [...document.querySelectorAll('form input, form textarea, form select')];
    expect(fields.length).toBeGreaterThan(20);
    for (const el of fields) {
      if (el.closest('.hp')) {
        expect(el.closest('.hp')?.getAttribute('aria-hidden')).toBe('true');
        expect(el.getAttribute('tabindex')).toBe('-1');
        continue;
      }
      const label = document.querySelector(`label[for="${el.id}"]`);
      expect(label, el.id).not.toBeNull();
      expect(text(label as Element), el.id).not.toBe('');
    }
  });

  it('the consent line sits under every form, with the text the server stores for its version', () => {
    const forms = [...document.querySelectorAll<HTMLFormElement>('form[data-form]')];
    expect(forms.map((f) => f.dataset['form']).sort()).toEqual([
      'booking',
      'contact',
      'waitlist', // the old #waitlist view, kept for old links (D-205)
    ]);
    for (const form of forms) {
      const version = form.dataset['consent'] as SiteConsentVersion;
      expect(version.startsWith(form.dataset['form'] ?? '')).toBe(true);
      const line = form.querySelector('.consent');
      expect(line, version).not.toBeNull();
      const link = line?.querySelector('a[href="#privacy"]');
      expect(link && text(link)).toBe('Privacy policy');
      expect(text(line as Element).replace(/ Privacy policy$/, '')).toBe(
        SITE_CONSENT_TEXTS[version],
      );
      // Under the fields: nothing but the message and the button after it.
      const fields = [...form.querySelectorAll('input:not(.hp input), textarea')];
      const last = fields.at(-1);
      expect(
        last && last.compareDocumentPosition(line as Element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('every waitlist form asks the optional business question, within the server’s limit', () => {
    for (const form of document.querySelectorAll('form[data-form="waitlist"]')) {
      const answer = form.querySelector('textarea[name="shopAnswer"]');
      expect(answer?.getAttribute('maxlength')).toBe('1000');
      expect(answer?.hasAttribute('required')).toBe(false);
      const label = document.querySelector(`label[for="${answer?.id ?? ''}"]`) as Element;
      expect(text(label)).toBe(
        'What kind of business is it, and what’s hardest to track? (optional)',
      );
    }
  });

  it('names its audience as small and medium-sized businesses, not shops (owner, 2026-11-07)', () => {
    // Text a visitor reads, the head's tags and the views' titles; never the field's name.
    const head = [...document.head.querySelectorAll('title, meta[content]')].map(
      (el) => el.getAttribute('content') ?? el.textContent,
    );
    const titles = views().map((v) => v.dataset['title'] ?? '');
    const placeholders = [...document.querySelectorAll('[placeholder]')].map(
      (el) => el.getAttribute('placeholder') ?? '',
    );
    const visible = [text(document.body), ...head, ...titles, ...placeholders];
    for (const t of visible) expect(t).not.toMatch(/\bshops?\b|make-to-order shops/i);
    expect(text(document.querySelector('[data-view="home"] .pb-hero-copy p') as Element)).toMatch(
      /small and medium-sized businesses/iu,
    );
  });

  // Owner, 2026-11-22: nothing on the site says "planned" (replacing D-174 §6's rule that SMS and
  // notifications always did).
  // The same day: no feature is called unfinished ("on the roadmap", "(early access)", "in early
  // access"). The waitlist's "Get early access" and the Terms' beta section are about joining,
  // not a feature, and stay.
  it('says "planned" nowhere, and calls no feature unfinished', () => {
    expect(HTML).not.toMatch(/planned|on the roadmap|\(early\s+access\)|in early\s+access/i);
    expect(HTML).not.toContain('class="roadmap"');
  });

  it('says hello@pilotbin.com; the app’s support address only for the app, on the legal pages', () => {
    expect(HTML).toContain('hello@pilotbin.com');
    const outside = HTML.replace(
      /<div\s+class="view"\s+data-view="(privacy|terms)"[\s\S]*?<\/main>/gu,
      '',
    );
    expect(outside).not.toContain('support@pilotbin.com');
    for (const view of ['privacy', 'terms']) {
      const page = document.querySelector(`[data-view="${view}"]`) as Element;
      const lines = [...page.querySelectorAll('p, li')]
        .map(text)
        .filter((t) => t.includes('support@pilotbin.com'));
      expect(lines.length, view).toBeGreaterThan(0);
      for (const line of lines) expect(line, view).toMatch(/app|account|company/u);
    }
  });

  it('makes no request to Google Fonts: the fonts are self-hosted', () => {
    for (const source of [HTML, CSS, SCRIPTS]) {
      expect(source).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    }
    expect(CSS).toMatch(/@font-face \{\s*font-family: 'Figtree';[^}]*url\('\/fonts\//);
  });

  it('has the search and sharing tags (§7)', () => {
    const meta = (selector: string) =>
      document.head.querySelector(selector)?.getAttribute('content');
    expect(document.title).toBe('Pilotbin · Inventory management software with low-stock alerts');
    expect((meta('meta[name="description"]') ?? '').length).toBeLessThanOrEqual(155);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://www.pilotbin.com/',
    );
    expect(meta('meta[property="og:image"]')).toBe('https://www.pilotbin.com/og-image.png');
    expect(meta('meta[property="og:locale"]')).toBe('en_CA');
    expect(meta('meta[name="twitter:card"]')).toBe('summary_large_image');
  });
});

describe('owner’s changes (2026-11-04)', () => {
  const SEED = JSON.parse(read('../../../scripts/seed/config.json')) as Record<
    string,
    { limits?: { maxItems: number; maxMembers: number } }
  >;

  it('Ultra’s member limit is one constant', () => {
    expect(HTML).not.toContain('{{');
    expect(() => fillPage('{{nope}}')).toThrow(/unknown value/);
    // Pricing and Compare plans say the same (the home has no plan cards since D-211).
    expect(SOURCE.match(/\{\{ultraMembers\}\}/g)?.length).toBe(2);
    expect(HTML.split(ULTRA_MEMBERS).length - 1).toBe(2);
  });

  it('the plans’ member limits are the paid plans’ (D-178): Starter 3, Ultra 7, Premium 15', () => {
    expect(ULTRA_MEMBERS).toBe(`Up to ${String(SEED['plans/ultra']?.limits?.maxMembers)}`);
    const premium = `Up to ${String(SEED['plans/premium']?.limits?.maxMembers)}`;
    expect(HTML.split(`<b>${premium}</b> team members`).length - 1).toBe(1);
    expect(HTML).toContain(`<td>${premium}</td>`);
    expect(SEED['plans/starter']?.limits?.maxMembers).toBe(3);
    expect(HTML.split('<b>1–3</b> team members').length - 1).toBe(1);
    expect(HTML).not.toContain('10+');
    expect(HTML).not.toContain('Up to 9');
  });

  it('every plan’s item and member limit is stated plainly; the trial is the live plan', () => {
    const lines = [...document.querySelectorAll('.feat.limits li, .plans-table td:first-child')]
      .map(text)
      .filter((t) => /unique items|team members/i.test(t));
    expect(lines.length).toBe(8);
    for (const line of lines) expect(line, line).not.toMatch(/planned/i);
    const trial = SEED['plans/trial']?.limits;
    const live = `The free trial includes up to ${String(trial?.maxItems)} items and ${String(trial?.maxMembers)} team members.`;
    const notes = [...document.querySelectorAll('.trial-limits')].map(text);
    expect(notes.length).toBe(2);
    for (const note of notes) expect(note).toBe(live);
  });

  it('the old waitlist view still says Join the waitlist; every other button is Start free trial (D-205)', () => {
    const buttons = [
      ...document.querySelectorAll('form[data-form="waitlist"] button[type="submit"]'),
    ];
    expect(buttons.length).toBe(1);
    expect(HTML).not.toContain('href="#waitlist"');
    expect(HTML).not.toContain('Get early access');
    for (const b of buttons) expect(text(b)).toBe('Join the waitlist');
    expect(HTML).not.toContain('Claim my spot');
    expect(HTML).toContain('A few emails: early access and launch. No spam.');
  });

  it('the privacy page names the answer, the IP hash, reCAPTCHA and how long each is kept', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    for (const words of [
      'What kind of business is it',
      'salted hash',
      'Google reCAPTCHA',
      'App Check',
      'until you unsubscribe or ask us to delete it',
      'Contact messages: 12 months',
    ]) {
      expect(privacy, words).toContain(words);
    }
  });

  it('the spreadsheet comparison labels both answers for the stacked phone layout', () => {
    const rows = [...document.querySelectorAll('table.vs tbody tr')];
    expect(rows.length).toBe(7);
    for (const row of rows) {
      const labels = [...row.querySelectorAll('td')].map((td) => td.getAttribute('data-label'));
      expect(labels).toEqual([null, 'Spreadsheet', 'Pilotbin']);
    }
  });
});

describe('owner’s changes (2026-11-06)', () => {
  it('says nothing is coming soon, and gives no launch date', () => {
    expect(HTML).not.toMatch(/coming soon|public launch|opens to the public|January 2027/i);
  });

  it('the hero: one headline, Start free trial, Watch the demo and the trial note (D-211)', () => {
    const copy = document.querySelector('[data-view="home"] .pb-hero-copy') as Element;
    expect(document.querySelectorAll('[data-view="home"] h1').length).toBe(1);
    expect(text(copy.querySelector('h1') as Element)).toBe(
      'Inventory management that warns you before you run out.',
    );
    const main = copy.querySelector('a.pb-pill-o') as HTMLAnchorElement;
    expect(text(main)).toBe('Start free trial');
    expect(main.getAttribute('href')).toBe('https://app.pilotbin.com/signup/');
    expect(text(copy.querySelector('button[data-demo]') as Element)).toBe('Watch the demo');
    expect(text(copy)).toContain(
      'No credit card needed. 30-day free trial. Real support from the founder.',
    );
  });

  it('every Start free trial on the home page goes to sign-up (D-211)', () => {
    const links = [...document.querySelectorAll('[data-view="home"] a')].filter((a) =>
      /^(Start free trial|Try it free)$/u.test(text(a)),
    );
    expect(links.length).toBe(6);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('https://app.pilotbin.com/signup/');
    }
    expect(document.querySelector('[data-view="waitlist"]')).not.toBeNull();
  });

  // 2026-11-27 (owner): no 50% launch offer anywhere on the site, the industry pages included.
  it('offers no launch discount on any page', () => {
    const pages = readdirSync(`${process.cwd()}/src/pages`, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.html'))
      .map((f) => read(`../src/pages/${f}`));
    for (const html of [SOURCE, ...pages]) {
      expect(html).not.toMatch(/LAUNCH50|50% off|half price|50%<\/span>/iu);
    }
  });

  it('the menu: Features, Industries, Pricing, FAQ and Book a call; Log in and Try it free beside it (D-211)', () => {
    const links = [...document.querySelectorAll('#site-nav a')];
    expect(links.map(text)).toEqual(['Features', 'Industries', 'Pricing', 'FAQ', 'Book a call']);
    const header = document.querySelector('header') as Element;
    expect(header.querySelector('a[href="https://app.pilotbin.com/"]')?.textContent).toBe('Log in');
    expect(header.querySelector('a[href="https://app.pilotbin.com/signup/"]')?.textContent).toBe(
      'Try it free',
    );
    const current = () =>
      [...document.querySelectorAll('#site-nav a[aria-current="page"]')].map(text);
    location.hash = '';
    route();
    expect(current()).toEqual([]);
    location.hash = '#pricing';
    route();
    expect(current()).toEqual(['Pricing']);
    location.hash = '';
  });
});

describe('the home demo video (owner, 2026-11-16; dialog since D-205)', () => {
  const hero = () => document.querySelector<HTMLElement>('[data-view="home"] .pb-hero');

  it('Watch the demo sits under the main action, and nothing loads from YouTube yet', () => {
    const button = hero()?.querySelector<HTMLButtonElement>('button[data-demo]');
    expect(button?.dataset['demo']).toBe('9cISZqmeRNk');
    expect(text(button as Element)).toContain('Watch the demo');
    expect(hero()?.querySelector('iframe, img')).toBeNull();
    expect(hero()?.querySelector('dialog a')?.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=9cISZqmeRNk',
    );
  });

  it('a click opens the privacy-enhanced player in a dialog, which the CSP allows; closing removes it', () => {
    const scope = document.createElement('div');
    scope.innerHTML = hero()?.outerHTML ?? '';
    const dialog = scope.querySelector('dialog') as HTMLDialogElement;
    dialog.showModal = () => {
      dialog.setAttribute('open', '');
    };
    demos(scope);
    scope.querySelector<HTMLButtonElement>('button[data-demo]')?.click();
    const frame = dialog.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/9cISZqmeRNk?autoplay=1&rel=0&playsinline=1',
    );
    expect(dialog.hasAttribute('open')).toBe(true);
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.querySelector('iframe')).toBeNull();
    for (const file of ['firebase.site.json', 'firebase.site.dev.json']) {
      const config = read(`../../../${file}`);
      expect(config).toContain('https://www.youtube-nocookie.com;');
      // No YouTube image either: the cover is drawn by the page (Analytics' hosts only, D-209).
      expect(config).toMatch(/img-src 'self'[^;]*;/);
      expect(config).not.toMatch(/img-src[^;]*(youtube|ytimg)/);
    }
  });

  // 2026-11-27 (owner): Close was dark text on the dark bar, visible only on hover.
  it("the dialog's Close is light text on its dark bar", () => {
    const css = read('../src/site.css');
    expect(hero()?.querySelector('dialog .btn-ghost')?.textContent).toBe('Close');
    expect(css).toMatch(/\.hx-dialog \.btn-ghost \{\s*color: var\(--on-graphite\);/u);
    expect(css).toMatch(/\.hx-dialog \{[^}]*background: var\(--graphite\);/u);
  });

  it('ignores a malformed video id', () => {
    const scope = document.createElement('div');
    scope.innerHTML =
      hero()?.outerHTML.replace('data-demo="9cISZqmeRNk"', 'data-demo="x&quot;&gt;"') ?? '';
    const dialog = scope.querySelector('dialog') as HTMLDialogElement;
    dialog.showModal = () => {
      dialog.setAttribute('open', '');
    };
    demos(scope);
    scope.querySelector<HTMLButtonElement>('button[data-demo]')?.click();
    expect(scope.querySelector('iframe')).toBeNull();
  });
});

describe('the logo (owner, 2026-11-06)', () => {
  const shapes = (svg: Element) =>
    [...svg.querySelectorAll('rect, path')].map((shape) => shape.tagName.toLowerCase());
  const curves = (svg: Element) =>
    [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d'));
  const favicon = new DOMParser().parseFromString(
    read('../public/favicon.svg'),
    'image/svg+xml',
  ).documentElement;

  it('every logo on the page, and the favicon, is the same five-block mark', () => {
    const logos = [...document.querySelectorAll('svg.logo')];
    expect(logos).toHaveLength(2); // header and footer
    for (const svg of [...logos, favicon]) {
      // Three squares down the left; the grey and the orange block, each with one large curve.
      expect(shapes(svg)).toEqual(['rect', 'rect', 'rect', 'path', 'path']);
      expect(curves(svg)).toEqual(curves(favicon));
    }
    expect(curves(favicon).every((d) => d?.includes('A458 458'))).toBe(true);
  });

  it('follows the theme: the dark and grey blocks take the text colour, the orange stays', () => {
    for (const svg of document.querySelectorAll('svg.logo')) {
      const fills = [...svg.querySelectorAll('rect, path')].map((s) => s.getAttribute('fill'));
      expect(fills).toEqual([...Array<string>(4).fill('currentColor'), '#E27838']);
    }
  });
});

describe('the status message and the button (owner, 2026-11-04)', () => {
  const visibleForm = (selector: string) => {
    const form = document.querySelector<HTMLFormElement>(`.view:not([hidden]) ${selector}`);
    if (!form) throw new Error(`no ${selector}`);
    return form;
  };
  const button = (form: HTMLFormElement) =>
    form.querySelector<HTMLButtonElement>('button[type="submit"]') as HTMLButtonElement;
  const status = (form: HTMLFormElement) => form.querySelector('.form-msg') as HTMLElement;

  it('every form’s status message comes directly after its submit button', () => {
    for (const form of document.querySelectorAll<HTMLFormElement>('form[data-form]')) {
      const holder = button(form).parentElement as HTMLElement;
      expect(holder.lastElementChild, form.dataset['form']).toBe(button(form));
      expect(holder.nextElementSibling, form.dataset['form']).toBe(status(form));
    }
  });

  it('sent: the success message, and the button stays disabled', async () => {
    location.hash = '#waitlist';
    route();
    const form = visibleForm('form[data-form="waitlist"]');
    (form.elements.namedItem('email') as HTMLInputElement).value = 'sam@example.com';
    sent.send.mockResolvedValueOnce({ ok: true });
    await submit(form);
    expect(sent.send).toHaveBeenCalledWith(
      'joinWaitlist',
      expect.objectContaining({ page: 'waitlist' }),
    );
    expect(status(form).className).toBe('form-msg ok');
    expect(button(form).disabled).toBe(true);
  });

  it('refused: the message, and the button comes back for another try', async () => {
    location.hash = '#contact';
    route();
    const form = visibleForm('form[data-form="contact"]');
    for (const [name, value] of [
      ['name', 'Sam Lee'],
      ['email', 'sam@example.com'],
      ['message', 'Hello'],
    ]) {
      (form.elements.namedItem(name as string) as HTMLInputElement).value = value as string;
    }
    sent.send.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'functions/unavailable' }),
    );
    await submit(form);
    expect(status(form).textContent).toBe(
      'We couldn’t send that. Try again later, or email hello@pilotbin.com.',
    );
    expect(button(form).disabled).toBe(false);
    form.reset();
  });
});

describe('the script', () => {
  beforeEach(() => {
    location.hash = '';
  });

  it('shows one view per hash, and keeps it for the skip link’s #main', () => {
    location.hash = '#pricing';
    route();
    expect(
      views()
        .filter((v) => !v.hidden)
        .map((v) => v.dataset['view']),
    ).toEqual(['pricing']);
    expect(document.title).toBe('Pricing · Pilotbin');
    location.hash = '#main';
    route();
    expect(
      views()
        .filter((v) => !v.hidden)
        .map((v) => v.dataset['view']),
    ).toEqual(['pricing']);
    location.hash = '#nowhere';
    route();
    expect(
      views()
        .filter((v) => !v.hidden)
        .map((v) => v.dataset['view']),
    ).toEqual(['home']);
  });

  it('/privacy and /terms show their view when typed or shared; a hash still wins', () => {
    const shown = () =>
      views()
        .filter((v) => !v.hidden)
        .map((v) => v.dataset['view']);
    for (const [path, view, title] of [
      ['/privacy', 'privacy', 'Privacy policy · Pilotbin'],
      ['/terms/', 'terms', 'Terms of service · Pilotbin'],
    ] as const) {
      history.replaceState(null, '', path);
      route();
      expect(shown(), path).toEqual([view]);
      expect(document.title).toBe(title);
    }
    history.replaceState(null, '', '/terms#pricing');
    route();
    expect(shown()).toEqual(['pricing']);
    // Only these two paths: any other is home, as before.
    history.replaceState(null, '', '/features');
    route();
    expect(shown()).toEqual(['home']);
    history.replaceState(null, '', '/');
  });

  it('the footer links Privacy and Terms by their paths, under every view; the menu doesn’t', () => {
    const footer = document.querySelector('footer') as Element;
    // One footer, outside the views, so every view shows it.
    expect(document.querySelectorAll('footer')).toHaveLength(1);
    expect(footer.closest('.view')).toBeNull();
    const legal = [...footer.querySelectorAll('a')].filter((a) =>
      ['Privacy', 'Terms'].includes(text(a)),
    );
    expect(legal.map((a) => [text(a), a.getAttribute('href')])).toEqual([
      ['Privacy', '/privacy'],
      ['Terms', '/terms'],
    ]);
    const menu = [...document.querySelectorAll('#site-nav a')].map(
      (a) => a.getAttribute('href') ?? '',
    );
    expect(menu.some((href) => /privacy|terms/.test(href))).toBe(false);
  });

  it('a waitlist form sends exactly what joinWaitlist accepts', () => {
    location.hash = '#waitlist';
    route();
    const form = document.querySelector<HTMLInputElement>('#wl-page')?.form;
    if (!form) throw new Error('no waitlist page form');
    (form.elements.namedItem('email') as HTMLInputElement).value = ' Sam@Example.com ';
    const payload = formPayload(form);
    expect(payload).toEqual({
      data: {
        email: 'Sam@Example.com',
        consentVersion: 'waitlist-2026-11-1',
        companyWebsite: '',
        page: 'waitlist',
      },
    });
    if ('data' in payload)
      expect(joinWaitlistInputSchema.safeParse(payload.data).success).toBe(true);
    (form.elements.namedItem('shopAnswer') as HTMLTextAreaElement).value = 'Sign shop';
    const withAnswer = formPayload(form);
    expect('data' in withAnswer && withAnswer.data['shopAnswer']).toBe('Sign shop');
  });

  it('the contact form sends exactly what sendContactMessage accepts', () => {
    location.hash = '#contact';
    route();
    const form = document.querySelector<HTMLFormElement>('form[data-form="contact"]');
    if (!form) throw new Error('no contact form');
    const set = (name: string, value: string) => {
      (form.elements.namedItem(name) as HTMLInputElement).value = value;
    };
    set('email', 'sam@example.com');
    expect(formPayload(form)).toMatchObject({ problem: 'incomplete', focus: 'name' });
    set('name', 'Sam Lee');
    expect(formPayload(form)).toMatchObject({ problem: 'incomplete', focus: 'message' });
    set('message', 'We run a sign shop.');
    const payload = formPayload(form);
    if (!('data' in payload)) throw new Error('expected a payload');
    expect(payload.data).toMatchObject({ topic: 'Early access', page: 'contact' });
    expect(sendContactMessageInputSchema.safeParse(payload.data).success).toBe(true);
  });

  it('refuses an incomplete address before sending anything', () => {
    const form = document.querySelector<HTMLInputElement>('#wl-page')?.form;
    if (!form) throw new Error('no waitlist form');
    (form.elements.namedItem('email') as HTMLInputElement).value = 'sam@example';
    expect(formPayload(form)).toEqual({ problem: 'email', focus: 'email' });
  });
});

describe('owner’s changes (2026-11-08)', () => {
  /** A view of the page filled with `values`. */
  const viewOf = (values: Readonly<Record<string, string>>, view: string) =>
    new DOMParser()
      .parseFromString(fillPage(SOURCE, values), 'text/html')
      .querySelector(`[data-view="${view}"]`) as Element;
  /** The privacy page's sender block, one entry per line. */
  const senderLines = (values: Readonly<Record<string, string>>) =>
    (viewOf(values, 'privacy').querySelector('address.sender')?.innerHTML ?? '')
      .split(/<br\s*\/?>/u)
      .map((line) => line.replace(/\s+/g, ' ').trim());

  it('the privacy page is about the forms, with the statements the code bears out', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    for (const words of [
      'This policy covers this website, with its three forms',
      // D-203: the Book page's request, kept 12 months and emailed to us through Resend.
      'Booking requests: 12 months, then deleted automatically.',
      'Each booking request is also emailed to us at hello@pilotbin.com through Resend',
      'and the Pilotbin app at app.pilotbin.com',
      "when you first joined, when you last sent the form, how many times you've sent it",
      "We don't store internet addresses in our database",
      'request logs may record your internet address for a limited time',
      'deleted automatically within a few days',
      'stored in our database on Google Cloud in Toronto, Ontario, Canada',
      "If we add any service provider that handles this data, we'll update this page.",
    ]) {
      expect(privacy, words).toContain(words);
    }
    // 'Toronto' was here until 2026-11-13 (D-187): see the Toronto test below.
    for (const gone of ['never store or log', 'about a day', 'Account:']) {
      expect(privacy, gone).not.toContain(gone);
    }
  });

  it('the privacy page says what we email and how to unsubscribe', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    for (const words of [
      'Email from Pilotbin',
      'Every waitlist email will name Pilotbin and its operator, give our address and how to contact us, and tell you how to unsubscribe.',
      'reply "unsubscribe" or write to hello@pilotbin.com',
      'within 10 business days at most',
      'We keep the record of your agreement for as long as we may email you.',
    ]) {
      expect(privacy, words).toContain(words);
    }
  });

  // D-171: both pages cover the app, each statement checked against the code and config.
  it('both legal pages carry the Terms version the app asks people to agree to', () => {
    for (const view of ['privacy', 'terms']) {
      const lede = document.querySelector(`[data-view="${view}"] .lede`) as Element;
      expect(text(lede), view).toBe(`Last updated ${TERMS_VERSION}.`);
    }
  });

  it('the privacy page covers the app, with the statements the code bears out', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    for (const words of [
      'PIPEDA',
      'Your password is handled by Firebase Authentication; we never see or store it.',
      'which version of our Terms and this policy you agreed to, when, and how (at sign-up or in the app)',
      'items with their details, quantities, custom fields, unit costs and photos',
      'the spreadsheet files you import and their results',
      // Analytics, unless turned off (D-209); see its own block below.
      'The app uses Google Analytics',
      "We don't send invitation emails",
      'northamerica-northeast2',
      'may store and process them outside Canada',
      'Firebase App Check with Google reCAPTCHA Enterprise',
      'It sets no cookies of its own;',
      "they can't be changed or removed in the app, and are deleted when the company is deleted",
      "An upload that's never added to an item is deleted after 1 day.",
      'deleted 30 days after upload',
      'for 3 years after your last trial',
      'designed to leave out what you type, email addresses and passwords',
      "unless you're its last manager",
      "There's no button yet to delete your account, or a company and its data.",
    ]) {
      expect(privacy, words).toContain(words);
    }
  });

  it('the terms cover the beta, the trial, billing, the data, liability and Ontario law', () => {
    const terms = text(document.querySelector('[data-view="terms"]') as Element);
    for (const words of [
      'Pilotbin is in a beta.',
      'provided "as is" and "as available"',
      'there is no service-level agreement or guaranteed uptime',
      '30-day free trial, with no credit card, one per person',
      'the company becomes read-only',
      'Paid plans',
      'belongs to that company',
      'A manager can export it to Excel at any time',
      'Acceptable use',
      'asks you to agree before you continue',
      'Limitation of liability',
      'the courts of Ontario',
    ]) {
      expect(terms, words).toContain(words);
    }
    for (const gone of [
      "Billing hasn't started",
      'nothing is charged during the beta',
      'planned before launch',
      'which during the beta is nothing',
      'can delete the company and its data',
    ]) {
      expect(terms, gone).not.toContain(gone);
    }
  });

  it('neither legal page carries the template banner', () => {
    for (const view of ['privacy', 'terms']) {
      const page = document.querySelector(`[data-view="${view}"]`) as Element;
      expect(text(page), view).not.toMatch(/Template only|reviewed by a lawyer/u);
      expect(page.querySelector('.note'), view).toBeNull();
    }
  });

  // Amended 2026-11-13 (D-187): the privacy page names Toronto where it says where data is
  // stored (northamerica-northeast2); nowhere else.
  it('Toronto only where the privacy page says where data is stored; elsewhere Ontario, Canada', () => {
    // The Book page (D-203) names Toronto for its time zone, the Greater Toronto Area and the city
    // list; nowhere does it say where Pilotbin or its data is.
    const withoutPrivacy = HTML.replace(
      /<div\s+class="view"\s+data-view="privacy"[\s\S]*?<\/main>/u,
      '',
    ).replace(/<div\s+class="view"\s+data-view="book"[\s\S]*?<\/main>/u, '');
    expect(withoutPrivacy).not.toMatch(/Toronto/u);
    const book = text(document.querySelector('[data-view="book"]') as Element);
    expect(book).toContain('Toronto time');
    expect(book).not.toMatch(/(based|stored|located) in Toronto/u);
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    expect(privacy.match(/Toronto/gu)).toHaveLength(2);
    expect(privacy).toContain(
      'run on Google Cloud (Firebase) in Toronto, Ontario, Canada (its northamerica-northeast2 region)',
    );
    expect(SENDER.address).toBe('Ontario, Canada');
    expect(text(document.querySelector('footer') as Element)).toContain('Made in Ontario, Canada.');
  });

  it('the sender shows on privacy and contact with the operator address (no PO box, D-186)', () => {
    expect(SENDER).toEqual({
      name: 'Pilotbin',
      email: 'hello@pilotbin.com',
      address: OPERATOR_ADDRESS,
    });
    expect(OPERATOR_ADDRESS).toBe('Ontario, Canada');
    expect(senderLines(PAGE_VALUES)).toEqual(['Pilotbin', 'hello@pilotbin.com', 'Ontario, Canada']);
    const contact = text(viewOf(PAGE_VALUES, 'contact'));
    expect(contact).toContain('Based in Ontario, Canada');
    expect(contact).not.toContain('Mailing address');
    expect(HTML).not.toMatch(/PO BOX|PO box|TO BE CONFIRMED/u);

    // A real address later is the one constant; every value is escaped text, never markup.
    const address = 'PO Box 12, Example, ON A1A 1A1 <&>';
    const set = { ...PAGE_VALUES, operatorAddress: address };
    expect(senderLines(set)).toEqual([
      'Pilotbin',
      'hello@pilotbin.com',
      'PO Box 12, Example, ON A1A 1A1 &lt;&amp;&gt;',
    ]);
    expect(text(viewOf(set, 'contact'))).toContain(`Based in ${address}`);
    expect(fillPage(SOURCE, set)).toContain('PO Box 12, Example, ON A1A 1A1 &#60;&#38;&#62;');
  });
});

describe('prices in USD or CAD (D-178)', () => {
  it('CAD for a browser set to Canadian English or French, USD otherwise (no IP lookup)', () => {
    expect(defaultCurrency(['en-CA', 'en'])).toBe('cad');
    expect(defaultCurrency(['fr-CA'])).toBe('cad');
    expect(defaultCurrency(['en-US', 'fr-FR'])).toBe('usd');
    expect(defaultCurrency([])).toBe('usd');
  });

  it('no note says USD alone any more', () => {
    for (const note of [...document.querySelectorAll('.plans-note, .muted.ta-c')].map(text)) {
      if (/Prices in/.test(note)) expect(note, note).toMatch(/CAD/);
    }
  });

  it('the pricing page has no USD / CAD switch and no note over the plans (owner, 2026-11-17)', () => {
    const view = document.querySelector('[data-view="pricing"]');
    expect(view).not.toBeNull();
    expect(view?.querySelector('.currency')).toBeNull();
    expect(view?.querySelector('.plans-note')).toBeNull();
    expect(HTML).not.toContain('data-currency');
    // The saving sits beside the period toggle, in the same row.
    expect(view?.querySelector('.billing-wrap > .billing + .save')).not.toBeNull();
  });

  it('the pricing page’s plan buttons carry the plan, period and currency to sign-up', () => {
    const view = document.querySelector('[data-view="pricing"]') ?? document;
    const links = [...view.querySelectorAll<HTMLAnchorElement>('a[data-plan]')];
    expect(links.map((a) => a.dataset['plan'])).toEqual(['starter', 'ultra', 'premium']);
    view.querySelector('.billing')?.classList.add('is-yearly');
    planLinks(view, 'cad');
    for (const link of links) {
      const url = new URL(link.href);
      expect(`${url.origin}${url.pathname}`).toBe('https://app.pilotbin.com/signup/');
      expect(url.searchParams.get('billing')).toBe('yearly');
      expect(url.searchParams.get('currency')).toBe('cad');
      expect(link.textContent).toBe('Start free trial');
    }
  });
});

describe('email alerts on the site (D-180 §16)', () => {
  it('email alerts are stated as built; SMS with Ultra and Premium; no "email … on the roadmap" left', () => {
    const flat = HTML.replace(/\s+/g, ' ');
    expect(flat).not.toMatch(
      /email alerts are on the roadmap|email notifications \(on the roadmap\)/i,
    );
    expect(flat.split('Low-stock email alerts').length - 1).toBe(4);
    expect(
      flat.split('Managers get an email when an item runs low or someone reports it.').length - 1,
    ).toBe(1); // the features page (the home's alerts section says it its own way since D-211)
    expect(flat).toContain('SMS alerts come with Ultra and Premium.');
    expect(flat).toContain('Each manager can turn these emails off.');
  });
});

describe('the legal release (D-174)', () => {
  const page = (view: string) => text(document.querySelector(`[data-view="${view}"]`) as Element);

  it('the operator name, address, privacy address and version are the shared constants', () => {
    expect(OPERATOR_INFO).toEqual({
      legalName: OPERATOR_LEGAL_NAME,
      address: OPERATOR_ADDRESS,
      privacyEmail: OPERATOR.privacyEmail,
    });
    expect(OPERATOR.legalName).toBe(OPERATOR_LEGAL_NAME);
    expect(SITE_TERMS_VERSION).toBe(TERMS_VERSION);
    expect(PAGE_VALUES['termsVersion']).toBe(TERMS_VERSION);
    // The name lives in the constant only, never typed into the page itself.
    expect(SOURCE).not.toContain(OPERATOR_LEGAL_NAME);
  });

  it('both legal pages name the operator with its address, and give the privacy address', () => {
    for (const view of ['privacy', 'terms']) {
      const words = page(view);
      expect(words, view).toContain(`${OPERATOR_LEGAL_NAME}, ${OPERATOR_ADDRESS}`);
      expect(words, view).toContain(OPERATOR.privacyEmail);
      const operator = document.querySelector(`[data-view="${view}"] address.operator`);
      const lines = (operator?.innerHTML ?? '')
        .split(/<br\s*\/?>/u)
        .map((line) => line.replace(/\s+/g, ' ').trim());
      expect(lines, view).toEqual([
        `${OPERATOR_LEGAL_NAME}, operating as Pilotbin`,
        OPERATOR.privacyEmail,
        OPERATOR_ADDRESS,
      ]);
    }
  });

  it('no page says export arrives before launch any more', () => {
    expect(HTML.replace(/\s+/g, ' ')).not.toMatch(/arrives before launch|export is planned/i);
    expect(text(document.body)).toContain('Excel export');
  });

  it('the privacy page covers email, SMS, payments (not open), backups, logs, imports and deletion', () => {
    const privacy = page('privacy');
    for (const words of [
      // D-199: paid plans are open; what Stripe receives, and what we keep.
      'paid plans are handled by Stripe',
      "the subscribing manager's email address and our ID for the company",
      'we never receive the card number',
      'a record of each billing event for 90 days',
      'low-stock emails, and the email that tells us about a booking request, are sent through Resend, from its servers in the United States',
      'Low-stock text messages (SMS) are sent through Twilio',
      'through Twilio in the United States',
      'We never sell mobile numbers or text consent, or share them with anyone for marketing.',
      'may be accessible to its courts, law enforcement and national security authorities',
      // Prod's schedules (owner, 2026-11-14, D-194): daily 14 days, weekly 28, point-in-time 7.
      "Backups: the database is backed up every day, and each daily backup is kept for 14 days. It's also backed up every week, and each weekly backup is kept for 28 days. It can be restored to any moment in the last 7 days. Data deleted from the app stays in these backups until they expire, at most 28 days later. We use backups only to recover from a failure.",
      'can still be recovered by us for 7 days',
      'deleted files for 7 days',
      'Google Cloud keeps these logs for 30 days',
      'The rows read from the file are kept with the company',
      'Alert emails: our record of each one, 30 days; at Resend, the email',
      'keeps the email',
      'for 3 years after your last trial, then delete them',
      "We check that the request comes from you, delete the data, and tell you when it's done.",
      'keeps the name you had when you did something',
      "we don't keep a copy",
      'Office of the Privacy Commissioner of Canada',
    ]) {
      expect(privacy, words).toContain(words);
    }
    expect(privacy).not.toContain('Twilio is');
  });
});

describe('the legal update, phase 2 (D-186, D-187)', () => {
  const page = (view: string) => text(document.querySelector(`[data-view="${view}"]`) as Element);

  // The owner's verified facts (2026-11-13): every provider outside Toronto is named with where it
  // processes; nothing says all data stays in Canada.
  it('each provider that isn’t Toronto-only is named with its location', () => {
    const privacy = page('privacy');
    for (const words of [
      'Firebase Authentication, a Google service that may store and process them outside Canada',
      'from locations inside and outside Canada',
      'may process it outside Canada',
      'Our server logs are kept by Google Cloud, which may store them outside Canada.',
      'sent through Resend, from its servers in the United States',
      'paid plans are handled by Stripe, which stores and processes payment information in the United States and other countries',
      'through Twilio in the United States',
      // Our mailbox (owner, 2026-11-13); where its servers are isn't verified, so "may".
      'are kept by our email provider, Namecheap (Private Email), which may store them outside Canada.',
      'kept by our email provider, Namecheap (Private Email), which may store it outside Canada.',
    ]) {
      expect(privacy, words).toContain(words);
    }
    expect(privacy).not.toMatch(
      /all (of )?(your|our)? ?data (stays|is stored) in Canada|only in Canada/iu,
    );
  });

  it('the privacy page names the Privacy Officer, the providers’ reach and our accountability', () => {
    const privacy = page('privacy');
    for (const words of [
      "Our Privacy Officer is Pilotbin's founder",
      'including the Personal Information Protection and Electronic Documents Act (PIPEDA)',
      "It isn't meant for anyone under 18",
      'We remain responsible for the personal information we give these providers',
      'Our server logs are kept by Google Cloud, which may store them outside Canada.',
      'kept by our email provider, Namecheap (Private Email)',
      'Pilotbin has no administrator access inside the app.',
      'Only our founder can sign in to Pilotbin',
    ]) {
      expect(privacy, words).toContain(words);
    }
  });

  it('companies are responsible for what they put in; sensitive data is banned on both pages', () => {
    expect(page('privacy')).toContain(
      'The company is responsible for having the right to put that information in and to use it.',
    );
    for (const view of ['privacy', 'terms']) {
      expect(page(view), view).toContain(
        "Don't put patient or health records, payment card numbers, or government identification numbers",
      );
    }
  });

  it('security and breaches: only safeguards that exist; the RROSH report and a 24-month record', () => {
    const privacy = page('privacy');
    for (const words of [
      "automated tests check that one company can't reach another's data",
      'Invitations work only for the verified email address they were sent to.',
      'No online service can be perfectly secure.',
      'Where it creates a real risk of significant harm',
      'We keep a record of every such breach for at least 24 months.',
    ]) {
      expect(privacy, words).toContain(words);
    }
    // Claims the review warns against unless verified (§10): none of them is made.
    expect(privacy).not.toMatch(/certif|guarantee|24\/7|penetration test|SOC 2|ISO 27001/iu);
  });

  it('privacy requests: how, identity, 30 days with the lawful extension, limits, complaints', () => {
    const privacy = page('privacy');
    for (const words of [
      'from the email address you use with Pilotbin',
      'or tell you within those 30 days if we need longer',
      "we'll tell you what and why",
      'we may involve that company',
      "or to your province's privacy commissioner where its law applies",
    ]) {
      expect(privacy, words).toContain(words);
    }
  });

  // App Check is in monitoring mode on Firestore and Storage in prod (owner, 2026-11-13): no page
  // may say it blocks, refuses or checks every request.
  it('App Check: described as adding a token, never as blocking or checking every request', () => {
    for (const view of ['privacy', 'terms']) {
      const words = page(view);
      expect(words, view).not.toMatch(/App Check[^.]*\b(block|reject|refuse|stop|enforce)/iu);
      expect(words, view).not.toMatch(/every request[^.]*checked by Firebase App Check/iu);
    }
    expect(page('privacy')).toContain(
      "which adds a token to the app's requests so we can tell they come from our app",
    );
  });

  // 2026-11-13: the site is served by Firebase Hosting (Google), so "loads nothing from Google"
  // holds only beyond that, and the page says so.
  it('the site names Firebase Hosting before saying it loads nothing else until a form is sent', () => {
    const privacy = page('privacy');
    expect(privacy).toContain(
      'The site itself is served by Firebase Hosting, a Google service, which receives each request',
    );
    expect(privacy.indexOf('served by Firebase Hosting')).toBeLessThan(
      privacy.indexOf('the site loads nothing from Google or anyone else'),
    );
    // Our logs: a design aim, not an absolute (an unexpected error is logged by the platform).
    expect(privacy).not.toContain('never what you type');
  });

  // Option A (owner, 2026-11-13): true while prod's emailAllowlist limits who gets them, and after.
  it('low-stock emails: turned on in stages, none sent until they are on for the company', () => {
    const privacy = page('privacy');
    expect(privacy).toContain(
      "A company's managers can get an email when an item runs low or someone reports it low. We're turning these emails on in stages; until they're on for your company, none are sent. Once on, they're on for managers unless you turn them off",
    );
    expect(privacy).not.toContain("A company's managers get an email when");
    // The purpose line says the same (release 2026-11-14).
    expect(privacy).toContain(
      'emailing its managers when stock runs low (once those emails are on for the company)',
    );
  });

  it('the browser section lists what the app keeps there, not only sign-in', () => {
    const privacy = page('privacy');
    expect(privacy).toContain("your item list's search and filters");
    expect(privacy).toContain("choices you haven't finished");
  });

  it('statements that weren’t true are gone (phase 1, part 3)', () => {
    const privacy = page('privacy');
    for (const gone of [
      "can't be edited or deleted",
      'operator tools',
      'If we ever restore',
      'for a limited time, under its privacy policy',
      'mailing address',
      // The old weekly retention (before D-194).
      '98 days',
      // Never a claim that operator access is logged (Data Access audit logs are off, D-187).
      'access is logged',
      'audit log',
    ]) {
      expect(privacy, gone).not.toContain(gone);
    }
    const terms = page('terms');
    for (const gone of ['private beta', 'seller:']) {
      expect(terms, gone).not.toContain(gone);
    }
  });

  it('the terms: who may use it, data, suspension, IP, confidentiality, claims and the liability floor', () => {
    const terms = page('terms');
    for (const words of [
      'You must be at least 18, and use Pilotbin for a business',
      // D-199: the billing terms (owner, 2026-11-16).
      'A plan renews automatically at the end of each monthly or yearly',
      "Prices don't include tax: GST/HST",
      'Payments are processed by Stripe',
      'The plan stays active until the end of the period already paid for',
      "Payments aren't refundable, including for part of a period",
      'retried for up to two weeks. The company keeps working normally for 7 days',
      'at least 30 days before a new price applies',
      // D-200: Premium covers up to 3 companies.
      'Premium covers the company that subscribes and up to 2 more companies its managers create',
      'the companies it covered become read-only, with their data kept',
      '"Company data" is what a company and its members put into Pilotbin',
      'only as needed to run, secure and support Pilotbin for you, and as the law requires',
      'We may suspend an account or a company',
      'its managers can still export its data',
      'with at least 30 days',
      'a limited, non-exclusive, non-transferable right to use Pilotbin',
      'We keep your company',
      'to the extent you caused it',
      'the greater of what you paid us in the 12 months before the claim and 100 Canadian dollars',
      'such as for fraud or wilful misconduct',
      'the courts of Ontario',
    ]) {
      expect(terms, words).toContain(words);
    }
  });

  it('the legal name is the registered corporation (D-193); production still refuses the placeholder', () => {
    expect(OPERATOR_LEGAL_NAME).toBe('1000750296 Ontario Incorporated');
    expect(OPERATOR_LEGAL_NAME).not.toContain(OPERATOR_PLACEHOLDER_MARK);
    expect(SCRIPT_PLACEHOLDER_MARK).toBe(OPERATOR_PLACEHOLDER_MARK);
    // The real page passes the production guard…
    expect(HTML).toContain('1000750296 Ontario Incorporated, operating as Pilotbin');
    expect(operatorPlaceholderProblems(HTML, 'pilotbin-prod')).toEqual([]);
    // …and a page showing the placeholder would still be refused there (and allowed elsewhere).
    const placeholder = fillPage(SOURCE, { ...PAGE_VALUES, operatorName: '[LEGAL OPERATOR NAME]' });
    expect(operatorPlaceholderProblems(placeholder, 'pilotbin-prod')).toHaveLength(1);
    expect(operatorPlaceholderProblems(placeholder, 'pilotbin-dev')).toEqual([]);
    expect(operatorPlaceholderProblems(placeholder, 'demo-pilotbin')).toEqual([]);
  });
});

describe('the trial length (D-178 follow-up)', () => {
  it('every "N-day free trial" on the site is the shared TRIAL_DAYS', () => {
    const flat = HTML.replace(/\s+/g, ' ');
    const days = [...flat.matchAll(/(\d+)-day free trial/g)].map((m) => Number(m[1]));
    expect(days.length).toBeGreaterThan(0);
    for (const n of days) expect(n).toBe(TRIAL_DAYS);
    expect(flat).not.toMatch(/(7|14)-day (free )?trial|trial (lasts|of) (a|one) week/i);
  });
});

const DAY_TEXT = new Intl.DateTimeFormat('en-CA', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
});

describe('the Book page (D-203)', () => {
  // Monday 2026-11-23, 10 am in Toronto.
  const NOW = Date.UTC(2026, 10, 23, 15);
  const form = () => {
    const found = document.querySelector<HTMLFormElement>('form[data-form="booking"]');
    if (!found) throw new Error('no booking form');
    return found;
  };
  const set = (name: string, value: string) => {
    const el = form().elements.namedItem(name);
    if (el instanceof RadioNodeList) {
      for (const radio of el) radio.checked = radio.value === value;
    } else (el as HTMLInputElement).value = value;
    form().dispatchEvent(new Event('change'));
  };
  const options = (name: string) =>
    [...(form().elements.namedItem(name) as HTMLSelectElement).options]
      .filter((o) => o.value !== '')
      .map((o) => [o.value, o.textContent.trim()]);
  const radios = (name: string) =>
    [...form().querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((r) => r.value);
  const fill = () => {
    set('topic', 'learn_more');
    set('meeting', 'zoom');
    set('date1', '2026-11-24');
    set('date2', '2026-11-28');
    set('name', 'Sam Lee');
    set('email', 'sam@example.com');
    set('business', 'Northside Print');
    set('phone', '');
    set('industry', 'signs_printing');
    set('locations', 'one');
    set('teamSize', 'one_to_five');
    set('note', '');
  };

  // The whole page runs on this clock, sending too: the send step checks the dates against the
  // time it sends (formPayload), so a test on the real clock fails once its dates have passed.
  beforeAll(() => {
    vi.setSystemTime(NOW);
    location.hash = '#book';
    route();
    bookingForms(document, NOW);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it('has its view, its title and the consent version the server knows', () => {
    const view = document.querySelector<HTMLElement>('[data-view="book"]');
    expect(view?.dataset['title']).toBe('Book a call · Pilotbin');
    expect(form().dataset['consent']).toBe(CURRENT_BOOKING_CONSENT);
  });

  it('is linked from the home hero, Pricing, Contact and the footer', () => {
    for (const where of ['home', 'pricing', 'contact']) {
      expect(
        document.querySelector(`[data-view="${where}"] a[href="#book"]`),
        where,
      ).not.toBeNull();
    }
    expect(document.querySelector('footer a[href="#book"]')).not.toBeNull();
  });

  it('home: Book a free call beside Start free trial in the features and the final band (D-211)', () => {
    const calls = [...document.querySelectorAll('[data-view="home"] a[href="#book"]')].map(text);
    expect(calls.filter((t) => t === 'Book a free call').length).toBe(3);
    expect(document.querySelector('#site-nav a[href="#book"]')?.textContent).toBe('Book a call');
  });

  it('offers exactly the answers the server accepts', () => {
    expect(radios('topic')).toEqual(Object.keys(SITE_BOOKING_TOPICS));
    expect(radios('meeting')).toEqual(Object.keys(SITE_BOOKING_MEETINGS));
    expect(radios('importMethod')).toEqual(Object.keys(SITE_IMPORT_METHODS));
    expect(options('itemCount')).toEqual(Object.entries(SITE_ITEM_COUNTS));
    expect(options('industry')).toEqual(Object.entries(SITE_INDUSTRIES));
    expect(options('locations')).toEqual(Object.entries(SITE_LOCATION_COUNTS));
    expect(options('teamSize')).toEqual(Object.entries(SITE_TEAM_SIZES));
    for (const n of ['1', '2']) {
      expect(options(`period${n}`)).toEqual(Object.entries(SITE_BOOKING_PERIODS));
    }
    // Two times only (owner, 2026-11-23).
    expect(form().elements.namedItem('date3')).toBeNull();
    expect(options('city').map(([value]) => value)).toEqual([...GTA_CITIES]);
  });

  it('shows the city and the spreadsheet note only when they apply', () => {
    const part = (when: string) =>
      form().querySelector<HTMLElement>(`[data-when="${when}"]`) as HTMLElement;
    fill();
    expect(part('in_person').hidden).toBe(true);
    set('topic', 'import_help');
    set('meeting', 'in_person');
    expect(part('in_person').hidden).toBe(false);
    expect(part('spreadsheet').hidden).toBe(true);
    set('importMethod', 'spreadsheet');
    expect(part('spreadsheet').hidden).toBe(false);
    set('importMethod', 'manual');
    bookingParts(form());
  });

  describe('one question at a time (owner, 2026-11-23)', () => {
    const button = (name: string) =>
      form().querySelector<HTMLButtonElement>(`[data-${name}]`) as HTMLButtonElement;
    const shown = () =>
      [...form().querySelectorAll<HTMLElement>('[data-step]')]
        .filter((s) => !s.hidden)
        .map((s) => s.dataset['step']);
    const count = () => form().querySelector('.book-count')?.textContent.replace(/\s+/gu, ' ');
    const start = () => {
      form().reset();
      bookingGo(form(), 'topic', false, false);
    };

    it('starts at the first question, nothing chosen, Next off and no Back', () => {
      start();
      expect(shown()).toEqual(['topic']);
      expect(radios('topic').every((v) => field(v) === false)).toBe(true);
      expect(button('next').disabled).toBe(true);
      expect(button('back').hidden).toBe(true);
      expect(button('send').hidden).toBe(true);
      expect(count()).toContain('Step 1 of 5');
    });

    it('learn more: topic, meeting, when, about you, note; Next on only when a step is complete', () => {
      start();
      set('topic', 'learn_more');
      expect(button('next').disabled).toBe(false);
      button('next').click();
      expect(shown()).toEqual(['meeting']);
      expect(button('next').disabled).toBe(true);
      set('meeting', 'zoom');
      button('next').click();
      expect(shown()).toEqual(['when']);
      expect(form().querySelector<HTMLElement>('[data-when="in_person"]')?.hidden).toBe(true);
      set('date1', '2026-11-24');
      expect(button('next').disabled).toBe(true);
      set('date2', '2026-11-28');
      expect(button('next').disabled).toBe(false);
      button('next').click();
      expect(shown()).toEqual(['about']);
      for (const [name, value] of [
        ['name', 'Sam Lee'],
        ['email', 'sam@example.com'],
        ['business', 'Northside Print'],
        ['industry', 'signs_printing'],
        ['locations', 'one'],
      ]) {
        expect(button('next').disabled, name).toBe(true);
        set(name ?? '', value ?? '');
      }
      set('teamSize', 'one_to_five');
      expect(button('next').disabled).toBe(false);
      button('next').click();
      expect(shown()).toEqual(['note']);
      expect(count()).toContain('Step 5 of 5');
      expect(button('next').hidden).toBe(true);
      expect(button('send').hidden).toBe(false);
      button('back').click();
      expect(shown()).toEqual(['about']);
    });

    it('import help adds the inventory step; in person asks the city before the times', () => {
      start();
      set('topic', 'import_help');
      expect(count()).toContain('of 6');
      button('next').click();
      expect(shown()).toEqual(['import']);
      set('importMethod', 'spreadsheet');
      expect(button('next').disabled).toBe(true);
      set('itemCount', 'under_100');
      button('next').click();
      set('meeting', 'in_person');
      button('next').click();
      expect(shown()).toEqual(['when']);
      expect(form().querySelector<HTMLElement>('[data-when="in_person"]')?.hidden).toBe(false);
      set('date1', '2026-11-24');
      set('date2', '2026-11-28');
      expect(button('next').disabled).toBe(true);
      set('city', 'Ajax');
      expect(button('next').disabled).toBe(false);
    });

    it('says what’s wrong with a day or an email once it’s entered', () => {
      start();
      set('topic', 'learn_more');
      bookingMove(form(), 1);
      set('meeting', 'zoom');
      bookingMove(form(), 1);
      set('date1', '2026-11-29');
      const msg = () => form().querySelector('[data-step="when"] [data-step-msg]')?.textContent;
      expect(msg()).toBe(
        'Choose two different times, Monday to Saturday, from tomorrow up to 30 days ahead.',
      );
      set('date1', '2026-11-24');
      expect(msg()).toBe('');
      set('date2', '2026-11-24');
      expect(button('next').disabled).toBe(true);
      // Next on an incomplete step stays put.
      bookingMove(form(), 1);
      expect(bookingStep(form())).toBe('when');
    });

    it('Enter before the last step means Next, never a send', async () => {
      start();
      set('topic', 'learn_more');
      sent.send.mockClear();
      await submit(form());
      expect(shown()).toEqual(['meeting']);
      expect(sent.send).not.toHaveBeenCalled();
    });

    // A radio's checked state, by value (`radios` gives the values).
    function field(value: string) {
      return form().querySelector<HTMLInputElement>(`input[value="${value}"]`)?.checked;
    }
  });

  it('the days offered are tomorrow to 30 days on, in Toronto', () => {
    const date = form().elements.namedItem('date1') as HTMLInputElement;
    expect(date.min).toBe('2026-11-24');
    expect(date.max).toBe('2026-12-23');
  });

  it('the page’s day rule is the server’s, for every day around today, all year', () => {
    for (let d = 0; d < 366; d += 1) {
      const nowMs = Date.UTC(2026, 0, 1, 12) + d * 86_400_000;
      const today = torontoToday(nowMs);
      expect(today).toBe(zonedDayKey(nowMs, BOOKING_TIME_ZONE));
      for (let i = -2; i <= BOOKING_DAYS_AHEAD + 2; i += 1) {
        const key = addDays(today, i);
        expect(bookingDateOk(key, today), `${today} → ${key}`).toBe(bookingDateAllowed(key, today));
      }
    }
    expect(bookingDateOk('2026-02-30', '2026-02-20')).toBe(false);
  });

  it('a Zoom call to learn more sends exactly what requestBooking accepts', () => {
    fill();
    const payload = formPayload(form(), NOW);
    if (!('data' in payload)) throw new Error(`expected a payload: ${JSON.stringify(payload)}`);
    expect(payload.data).toEqual({
      topic: 'learn_more',
      meeting: 'zoom',
      times: [
        { date: '2026-11-24', period: 'morning' },
        { date: '2026-11-28', period: 'morning' },
      ],
      name: 'Sam Lee',
      email: 'sam@example.com',
      business: 'Northside Print',
      industry: 'signs_printing',
      locations: 'one',
      teamSize: 'one_to_five',
      consentVersion: 'booking-2026-11-1',
      companyWebsite: '',
      page: 'book',
    });
    expect(requestBookingInputSchema.safeParse(payload.data).success).toBe(true);
  });

  it('in person with import help sends the city and the import answers', () => {
    fill();
    set('topic', 'import_help');
    set('importMethod', 'spreadsheet');
    set('itemCount', 'from_500_to_2000');
    set('meeting', 'in_person');
    expect(formPayload(form(), NOW)).toEqual({ problem: 'incomplete', focus: 'city' });
    set('city', 'Vaughan');
    set('phone', '416 555 0123');
    set('note', 'Two shops.');
    const payload = formPayload(form(), NOW);
    if (!('data' in payload)) throw new Error('expected a payload');
    expect(payload.data).toMatchObject({
      importMethod: 'spreadsheet',
      itemCount: 'from_500_to_2000',
      city: 'Vaughan',
      phone: '416 555 0123',
      note: 'Two shops.',
    });
    expect(requestBookingInputSchema.safeParse(payload.data).success).toBe(true);
    set('city', '');
  });

  it.each([
    ['no second day', 'date2', '', 'bookingDates'],
    ['today', 'date1', '2026-11-23', 'bookingDates'],
    ['a Sunday', 'date2', '2026-11-29', 'bookingDates'],
    ['the same time twice', 'date2', '2026-11-24', 'bookingDates'],
    ['no business', 'business', '', 'incomplete'],
    ['no industry', 'industry', '', 'incomplete'],
    ['a short phone', 'phone', '555', 'phone'],
    ['an incomplete email', 'email', 'sam@example', 'email'],
    ['no topic', 'topic', '', 'incomplete'],
  ])('refuses %s before sending anything', (_label, name, value, problem) => {
    fill();
    set(name, value);
    expect(formPayload(form(), NOW)).toMatchObject({ problem, focus: name });
  });

  it('sent: a spinner while sending, then the thank-you with what was asked', async () => {
    fill();
    // The real clock: two allowed days from today, whatever today is.
    const today = torontoToday(Date.now());
    const days = Array.from({ length: 5 }, (_, i) => addDays(today, i + 1)).filter((k) =>
      bookingDateAllowed(k, today),
    );
    set('date1', days[0] ?? '');
    set('date2', days[1] ?? '');
    set('meeting', 'in_person');
    set('city', 'Ajax');
    set('period2', 'late_afternoon');
    bookingGo(form(), 'note', false, false);
    const sendButton = form().querySelector('[data-send]') as HTMLButtonElement;
    let answer: (value: unknown) => void = () => undefined;
    sent.send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const sending = submit(form());
    await vi.waitFor(() => {
      expect(sent.send).toHaveBeenCalledWith(
        'requestBooking',
        expect.objectContaining({ meeting: 'in_person', city: 'Ajax', page: 'book' }),
      );
    });
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.classList.contains('is-busy')).toBe(true);
    expect(sendButton.textContent.trim()).toBe('Sending…');
    answer({ ok: true });
    await sending;
    const done = document.querySelector<HTMLElement>('[data-book-done]') as HTMLElement;
    expect(form().hidden).toBe(true);
    expect(done.hidden).toBe(false);
    expect(document.activeElement).toBe(done.querySelector('h2'));
    expect(done.querySelector('[data-done="email"]')?.textContent).toBe('sam@example.com');
    expect(done.querySelector('[data-done="meeting"]')?.textContent).toBe(
      'In-person visit, about 1 hour',
    );
    expect(done.querySelector('[data-done="city"]')?.textContent).toBe('Ajax');
    // Cancelling is by email (owner, 2026-11-23).
    expect(done.querySelector('[data-book-change]')?.textContent.replace(/\s+/gu, ' ').trim()).toBe(
      'Need to change or cancel? Reply to our email, or write to hello@pilotbin.com.',
    );
    expect(
      [...done.querySelectorAll('[data-done="times"] li')].map((li) => li.textContent),
    ).toEqual([
      `${DAY_TEXT.format(new Date(`${days[0] ?? ''}T00:00:00Z`))} · Morning (9 am–12 pm)`,
      `${DAY_TEXT.format(new Date(`${days[1] ?? ''}T00:00:00Z`))} · Late afternoon (3–6 pm)`,
    ]);
    expect(sendButton.classList.contains('is-busy')).toBe(false);
    form().hidden = false;
    done.hidden = true;
  });

  it('a failed send stops the spinner and lets the person try again', async () => {
    fill();
    bookingGo(form(), 'note', false, false);
    sent.send.mockRejectedValueOnce(new Error('offline'));
    await submit(form());
    const sendButton = form().querySelector('[data-send]') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.classList.contains('is-busy')).toBe(false);
    expect(sendButton.textContent.trim()).toBe('Send request');
    expect(form().querySelector('.form-msg')?.textContent).toBe(
      'We couldn’t send that. Try again later, or email hello@pilotbin.com.',
    );
    expect(form().hidden).toBe(false);
  });
});

describe('the separate pages: industries (D-207)', () => {
  const files = readdirSync(`${process.cwd()}/src/pages`, {
    recursive: true,
  })
    .map(String)
    .filter((f) => f.endsWith('.html'));
  const pages = files
    .map((f) => parsePageSource(read(`../src/pages/${f}`), f))
    .filter((p) => p.path.startsWith('/industries/'));
  const sitemap = read('../public/sitemap.xml');

  it('has the hub and the industry pages, each in the sitemap and the hub; the hub in the menu and footer', () => {
    expect(pages.map((p) => p.path).sort()).toEqual([
      '/industries/',
      '/industries/bakeries',
      '/industries/cleaning-companies',
      '/industries/dental-labs',
      '/industries/dental-offices',
      '/industries/print-shops',
      '/industries/salons-spas',
      '/industries/screen-printing-embroidery',
    ]);
    const hub = read('../src/pages/industries.html');
    for (const page of pages) {
      expect(sitemap, page.path).toContain(`<loc>https://www.pilotbin.com${page.path}</loc>`);
      if (page.path !== '/industries/') expect(hub, page.path).toContain(`href="${page.path}"`);
    }
    expect(document.querySelector('footer a[href="/industries/"]')).not.toBeNull();
  });

  // D-211 (owner, 2026-11-28): Industries is back in the menu, current on its pages.
  it('the menu has Industries, marked current on the hub and the industry pages', () => {
    expect(document.querySelector('#site-nav a[href="/industries/"]')).not.toBeNull();
    for (const page of pages) {
      const doc = new DOMParser().parseFromString(separatePage(SOURCE, page), 'text/html');
      expect(
        [...doc.querySelectorAll('#site-nav [aria-current="page"]')].map((a) =>
          a.getAttribute('href'),
        ),
        page.path,
      ).toEqual(['/industries/']);
    }
  });

  // 2026-11-25 (owner): the dental offices video, right under the hero, click to play.
  it('the dental offices page has its video between the hero and "Why dental offices run out"', () => {
    const page = pages.find((p) => p.path === '/industries/dental-offices');
    const doc = new DOMParser().parseFromString(
      separatePage(SOURCE, page as (typeof pages)[number]),
      'text/html',
    );
    const box = doc.querySelector<HTMLElement>('.hx-hero + .section .hero-video');
    expect(box?.dataset['videoId']).toBe('-L9pY452CXE');
    expect(box?.closest('section')?.nextElementSibling?.querySelector('h2')?.textContent).toBe(
      'Why dental offices run out of supplies',
    );
    expect(box?.querySelector('a')?.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=-L9pY452CXE',
    );
    // The video's thumbnail, served by the site: nothing from YouTube until the visitor presses play.
    expect(box?.querySelector('.video-facade img')?.getAttribute('src')).toBe(
      '/images/industries/dental-offices-video.webp',
    );
    expect(doc.querySelector('iframe, img[src*="youtube"], img[src*="ytimg"]')).toBeNull();
    const scope = document.createElement('div');
    scope.append(document.importNode(box as HTMLElement, true));
    videos(scope);
    scope.querySelector<HTMLButtonElement>('.video-facade')?.click();
    expect(scope.querySelector('iframe')?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/-L9pY452CXE?autoplay=1&rel=0&playsinline=1',
    );
  });

  // A page never ships pointing at a photo that isn't in public/ (photos arrive separately).
  it('every image on the pages is in public/', () => {
    for (const file of files) {
      const html = read(`../src/pages/${file}`);
      for (const [, src = ''] of html.matchAll(/<img[^>]*\ssrc="(\/[^"]+)"/gu)) {
        expect(existsSync(`${process.cwd()}/public${src}`), `${file}: ${src}`).toBe(true);
      }
    }
  });

  it('each page has its own title, description, canonical URL and one headline', () => {
    for (const page of pages) {
      expect(page.title.length, page.path).toBeLessThanOrEqual(60);
      expect(page.description.length, page.path).toBeLessThanOrEqual(155);
      const doc = new DOMParser().parseFromString(separatePage(SOURCE, page), 'text/html');
      expect(doc.title).toBe(page.title);
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
        `https://www.pilotbin.com${page.path}`,
      );
      expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
        page.description,
      );
      expect(doc.querySelectorAll('h1')).toHaveLength(1);
      expect(doc.querySelectorAll('.view')).toHaveLength(0);
      // Links back to the home page's sections, never to a hash this page lacks.
      expect(doc.querySelector('#site-nav a[href="/#pricing"]')).not.toBeNull();
      expect(inlineProblems(separatePage(SOURCE, page))).toEqual([]);
    }
  });
});

describe('Google Analytics, on unless the visitor turns it off (D-209; no question, owner 2026-11-25)', () => {
  type GtagWindow = Window & { gtag?: unknown; dataLayer?: unknown[] };
  /** The data layer's entries (gtag pushes `arguments` objects) as plain arrays. */
  const layerOf = (): unknown[][] =>
    ((window as GtagWindow).dataLayer ?? []).map((args) => Array.from(args as ArrayLike<unknown>));
  const bar = () => document.getElementById('analytics-consent') as HTMLElement;
  const gaScripts = () =>
    [...document.querySelectorAll<HTMLScriptElement>('script[src*="googletagmanager"]')].map(
      (s) => s.src,
    );
  const reset = () => {
    window.localStorage.clear();
    bar().hidden = true;
    delete (window as GtagWindow).gtag;
    delete (window as GtagWindow).dataLayer;
    for (const s of document.querySelectorAll('script[src*="googletagmanager"]')) s.remove();
  };
  beforeEach(reset);
  afterAll(reset);

  it('the choice: hidden in the page, a heading, Keep on, Turn off and the privacy policy', () => {
    expect(bar().hidden).toBe(true);
    expect(text(bar().querySelector('h2') as Element)).toBe('Analytics choices');
    expect(bar().querySelector('a[href="/privacy"]')).not.toBeNull();
    expect([...bar().querySelectorAll('button')].map((b) => text(b))).toEqual([
      'Keep on',
      'Turn off',
    ]);
    expect(document.querySelector('[data-view="privacy"] [data-analytics-choices]')).not.toBeNull();
  });

  it('a build with no measurement ID loads nothing and drops "Analytics choices"', async () => {
    const { analytics } = await import('../src/analytics');
    const scope = document.createElement('div');
    scope.innerHTML = document.querySelector('[data-view="privacy"]')?.outerHTML ?? '';
    analytics('', scope);
    expect(scope.querySelector('[data-analytics-choices]')).toBeNull();
    expect(bar().hidden).toBe(true);
    expect(gaScripts()).toEqual([]);
  });

  it('no question: gtag.js loads with the ID on the first visit, and events go out', async () => {
    const { analytics, track } = await import('../src/analytics');
    const scope = document.createElement('div');
    analytics('G-TEST123', scope);
    expect(bar().hidden).toBe(true);
    expect(gaScripts()).toEqual(['https://www.googletagmanager.com/gtag/js?id=G-TEST123']);
    track('generate_lead', { form: 'contact' });
    const layer = layerOf();
    expect(layer).toContainEqual(['config', 'G-TEST123']);
    expect(layer).toContainEqual(['event', 'generate_lead', { form: 'contact' }]);
  });

  it('"Analytics choices" opens the choice; Turn off is remembered and the next visit loads nothing', async () => {
    window.localStorage.setItem('pilotbin.analytics', 'denied');
    const { analytics } = await import('../src/analytics');
    analytics('G-TEST123', document.createElement('div'));
    expect(gaScripts()).toEqual([]);
    expect(bar().hidden).toBe(true);
    const scope = document.createElement('div');
    scope.innerHTML = '<button type="button" data-analytics-choices>Analytics choices</button>';
    analytics('G-TEST123', scope);
    (scope.querySelector('[data-analytics-choices]') as HTMLButtonElement).click();
    expect(bar().hidden).toBe(false);
    (bar().querySelector('[data-consent="denied"]') as HTMLButtonElement).click();
    expect(window.localStorage.getItem('pilotbin.analytics')).toBe('denied');
    expect(bar().hidden).toBe(true);
    expect(gaScripts()).toEqual([]);
  });

  it('click_start_trial names where the link sits', async () => {
    const { trialLocation } = await import('../src/analytics');
    const at = (selector: string) => document.querySelector(selector) as Element;
    const trial = 'a[href^="https://app.pilotbin.com/signup"]';
    expect(trialLocation(at(`header ${trial}`), '/')).toBe('header');
    expect(trialLocation(at(`.pb-hero ${trial}`), '/')).toBe('hero');
    expect(trialLocation(at(`a[href*="plan=ultra"]`), '/')).toBe('pricing');
    expect(trialLocation(at(`footer ${trial}`), '/')).toBe('footer');
    const plain = document.createElement('a');
    plain.href = 'https://app.pilotbin.com/signup/';
    expect(trialLocation(plain, '/industries/print-shops')).toBe('print_shops_page');
    expect(trialLocation(plain, '/industries/')).toBe('industries_page');
  });

  it('a form that was sent counts as generate_lead, with the form only', async () => {
    const { analytics } = await import('../src/analytics');
    analytics('G-TEST123', document.createElement('div'));
    location.hash = '#contact';
    route();
    const form = document.querySelector<HTMLFormElement>(
      '.view:not([hidden]) form[data-form="contact"]',
    ) as HTMLFormElement;
    for (const [name, value] of [
      ['name', 'Sam Lee'],
      ['email', 'sam@example.com'],
      ['message', 'Hello'],
    ] as const) {
      (form.elements.namedItem(name) as HTMLInputElement).value = value;
    }
    sent.send.mockResolvedValueOnce({ ok: true });
    await submit(form);
    const layer = JSON.stringify(layerOf());
    expect(layer).toContain('["event","generate_lead",{"form":"contact"}]');
    expect(layer).not.toContain('sam@example.com');
    form.reset();
    const done = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (done) done.disabled = false;
  });

  it('the privacy policy says so, for the site and the app', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    expect(privacy).not.toContain('uses no analytics');
    expect(privacy).not.toContain('the app has no analytics');
    expect(privacy).toContain('The site uses Google Analytics, which sets its own cookies');
    expect(privacy).toContain('The app uses Google Analytics for Firebase');
    expect(privacy).toContain('turn it off at any time with Analytics choices just below');
    expect(privacy).toContain('never sends your name, email address, company name');
  });
});

describe('Pilotbin vs Sortly (D-213)', () => {
  const page = parsePageSource(
    read('../src/pages/pilotbin-vs-sortly.html'),
    'pilotbin-vs-sortly.html',
  );
  const doc = new DOMParser().parseFromString(separatePage(SOURCE, page), 'text/html');

  it('is its own page, in the sitemap and the footer, with one headline and a short title', () => {
    expect(page.path).toBe('/pilotbin-vs-sortly');
    expect(read('../public/sitemap.xml')).toContain(
      '<loc>https://www.pilotbin.com/pilotbin-vs-sortly</loc>',
    );
    expect(document.querySelector('footer a[href="/pilotbin-vs-sortly"]')).not.toBeNull();
    expect(doc.querySelectorAll('h1').length).toBe(1);
    expect(page.title.length).toBeLessThanOrEqual(60);
    expect(page.description.length).toBeLessThanOrEqual(155);
  });

  it('dates its Sortly facts and says where Sortly fits better', () => {
    const body = (doc.querySelector('main')?.textContent ?? '').replace(/\s+/gu, ' ');
    expect(body).toContain('checked November 29, 2026');
    expect(body).toContain('When Sortly may be the better fit');
    expect(doc.querySelectorAll('.vs-them').length).toBeGreaterThan(0);
  });
});
