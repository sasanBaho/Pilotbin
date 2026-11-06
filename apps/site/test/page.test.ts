// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import {
  joinWaitlistInputSchema,
  sendContactMessageInputSchema,
  SITE_CONSENT_TEXTS,
  type SiteConsentVersion,
} from '@pilotbin/shared';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { inlineProblems } from '../../../scripts/lib/site-build.mjs';
import { fillPage, ULTRA_MEMBERS } from '../site.config.mjs';

vi.stubGlobal('__SITE_CONFIG__', {
  mode: 'emulator',
  projectId: 'demo-pilotbin',
  apiKey: 'demo-key',
  appId: 'demo-app',
  appCheckSiteKey: '',
  region: 'northamerica-northeast2',
  functionsEmulator: '127.0.0.1:5001',
});
// The forms' network module: each test says how the send ends.
const sent = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../src/send', () => sent);
const { formPayload, route, submit } = await import('../src/site');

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
    expect(links.length).toBeGreaterThan(40);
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
      'contact',
      ...Array<string>(9).fill('waitlist'),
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

  it('every waitlist form asks the optional shop question, within the server’s limit', () => {
    for (const form of document.querySelectorAll('form[data-form="waitlist"]')) {
      const answer = form.querySelector('textarea[name="shopAnswer"]');
      expect(answer?.getAttribute('maxlength')).toBe('1000');
      expect(answer?.hasAttribute('required')).toBe(false);
    }
  });

  it('claims nothing that isn’t built: SMS, export and notifications always say so (§6)', () => {
    const blocks = [...document.querySelectorAll('p, li, td, h1, h2, h3, h4, summary, small, b')]
      .filter((el) => el.querySelector('p, li, td') === null)
      .map(text);
    const unqualified = blocks.filter(
      (t) =>
        /\bSMS\b|export|notification/i.test(t) &&
        !t.endsWith('?') &&
        !/on the roadmap|planned|before launch/i.test(t),
    );
    expect(unqualified).toEqual([]);
  });

  it('says hello@pilotbin.com, never the app’s support address', () => {
    expect(HTML).toContain('hello@pilotbin.com');
    expect(HTML).not.toContain('support@pilotbin.com');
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
    expect(document.title).toBe('Pilotbin · Inventory for make-to-order shops');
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
    // Home, Pricing and Compare plans say the same.
    expect(SOURCE.match(/\{\{ultraMembers\}\}/g)?.length).toBe(3);
    expect(HTML.split(ULTRA_MEMBERS).length - 1).toBe(3);
  });

  it('every plan’s item and member limit is marked planned; the trial is the live plan', () => {
    const lines = [...document.querySelectorAll('.feat.limits li, .plans-table td:first-child')]
      .map(text)
      .filter((t) => /unique items|team members/i.test(t));
    expect(lines.length).toBe(14);
    for (const line of lines) expect(line, line).toMatch(/\(planned\)/);
    const trial = SEED['plans/trial']?.limits;
    const live = `The free trial includes up to ${String(trial?.maxItems)} items and ${String(trial?.maxMembers)} team members.`;
    const notes = [...document.querySelectorAll('.trial-limits')].map(text);
    expect(notes.length).toBe(5);
    for (const note of notes) expect(note).toBe(live);
  });

  it('every waitlist button says Join the waitlist; the list promises a few emails', () => {
    const buttons = [
      ...document.querySelectorAll('form[data-form="waitlist"] button[type="submit"]'),
    ];
    expect(buttons.length).toBe(9);
    for (const b of buttons) expect(text(b)).toBe('Join the waitlist');
    expect(HTML).not.toContain('Claim my spot');
    expect(HTML).toContain('A few emails: early access and launch. No spam.');
  });

  it('the privacy page names the answer, the IP hash, reCAPTCHA and how long each is kept', () => {
    const privacy = text(document.querySelector('[data-view="privacy"]') as Element);
    for (const words of [
      'What kind of shop is it',
      'salted hash',
      'Google reCAPTCHA',
      'App Check',
      'until you unsubscribe or ask us to delete it',
      'Contact messages: 12 months',
      'Template only. Have this reviewed by a lawyer before launch.',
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

  it('the hero says what the product is, above the badge, and keeps its headline', () => {
    const copy = document.querySelector('[data-view="home"] .hero-copy') as Element;
    expect([...copy.children].map((el) => el.className || el.tagName)).toEqual([
      'hero-what',
      'tag',
      'H1',
      'lede',
    ]);
    expect(text(copy.querySelector('.hero-what') as Element)).toBe(
      'Inventory management software for small and medium shops.',
    );
    expect(text(copy.querySelector('h1') as Element)).toBe(
      "Know what's on the shelf before the job starts.",
    );
  });

  it('every home plan card ends with Get early access, to the waitlist', () => {
    const cards = [...document.querySelectorAll('[data-view="home"] .plan')];
    expect(cards.map((card) => text(card.querySelector('h3') as Element))).toEqual([
      'Starter',
      'Ultra',
      'Premium',
    ]);
    for (const card of cards) {
      const last = card.lastElementChild as HTMLAnchorElement;
      expect(text(last)).toBe('Get early access');
      expect(last.getAttribute('href')).toBe('#waitlist');
      expect(last.classList.contains('btn')).toBe(true);
    }
    expect(document.querySelector('[data-view="waitlist"]')).not.toBeNull();
  });

  it('Home is the first menu item, and is current on the home view only', () => {
    const links = [...document.querySelectorAll('#site-nav a')];
    expect(links.map(text)).toEqual([
      'Home',
      'Features',
      "Who it's for",
      'Pricing',
      'FAQ',
      'Contact',
      'Get early access',
    ]);
    expect(links[0]?.getAttribute('href')).toBe('/');
    const current = () =>
      [...document.querySelectorAll('#site-nav a[aria-current="page"]')].map(text);
    location.hash = '';
    route();
    expect(current()).toEqual(['Home']);
    location.hash = '#pricing';
    route();
    expect(current()).toEqual(['Pricing']);
    location.hash = '';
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
    expect(logos).toHaveLength(3);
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
    const form = document.querySelector<HTMLInputElement>('#wl-hero')?.form;
    if (!form) throw new Error('no hero form');
    (form.elements.namedItem('email') as HTMLInputElement).value = 'sam@example';
    expect(formPayload(form)).toEqual({ problem: 'email', focus: 'email' });
  });
});
