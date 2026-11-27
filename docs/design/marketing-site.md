# The marketing site (www.pilotbin.com): design note

Status: **approved by the owner on 2026-11-04, with the answers in §9 and one change to the
design (§3: a separate `firebase.site.json`, so the app's Hosting stays as it is). Built on
2026-11-04 (§10 lists where the build differs from this note); nothing is deployed. Decision
D-160**. Separate from the app and the import work.

## 1. What changes

- **`apps/site`:** the owner's `pilotbin-site.html`, as a static site. It stays one page with its
  hash views (`#features`, `#pricing`, …) for now.
- **Hosting:** a second Firebase Hosting site, `pilotbin-prod-marketing` in `pilotbin-prod`, for
  `www.pilotbin.com`, configured and deployed on its own (§3). `pilotbin.com`, `pilotbin.ca` and
  `www.pilotbin.ca` redirect to it.
- **Two functions** for the forms: `joinWaitlist` and `sendContactMessage` (a third, `requestBooking`, since D-203, §10 item 14).
- **An operator script** to export and delete entries.
- **A consent line** under both forms.
- **Wording:** anything not built says "early access", "on the roadmap", "(planned)" or "before
  launch", never "coming soon" or a date; prices are "confirmed before launch" (§6, §10 item 10).
- **Search and sharing tags,** a sitemap and `robots.txt`.
- **A release runbook section** with a preview-channel check before the live deploy, and a cloud
  check for the forms.

**Unchanged:**
- The app: its `firebase.json`, its Hosting, its deploy commands, RELEASE_RUNBOOK §1–§3, and its
  rules apart from the two new denied collections (§4).
- The contact address: **hello@pilotbin.com** everywhere on the site, including the footer, the
  contact page and the FAQ. The app keeps support@pilotbin.com, and since D-171 the privacy and
  terms pages give it for app matters only (deleting an account or company, app support); the
  site test checks it appears nowhere else.
- The owner owns the privacy review, the lawyer's review, and the hello@ mailbox.

## 2. `apps/site`

- **Source:** `apps/site/src/index.html`, the page as supplied, with its CSS and script moved to
  `site.css` and `site.ts` so the page can have a strict Content-Security-Policy (no inline
  script).
- **Build:** `pnpm --filter @pilotbin/site build` bundles `site.ts` with esbuild (already in the
  repo) into `apps/site/dist/`, with the page, `robots.txt`, `sitemap.xml`, the icon, the share
  image and the fonts.
  - **No new dependency:** the forms use the Firebase JS SDK (`app`, `app-check`, `functions`),
    which `apps/web` already depends on, at the same pinned version.
- **Fonts, self-hosted** (owner, §9 Q1): Figtree, JetBrains Mono and Schibsted Grotesk as woff2
  files in `dist/fonts/`, only the weights the page uses. All three are under the SIL Open Font
  License, and their licence files go beside them. No visitor's IP address goes to Google Fonts;
  apart from Google Analytics (D-209, production only, unless the visitor turns it off), the site
  makes no third-party request until a form is sent.
- **Tests:** a page test that checks:
  - every hash link has its view;
  - no inline script;
  - every form field has a label;
  - the consent line sits under both forms;
  - no "SMS", "export" or "notification" claim appears without "on the roadmap", "planned" or
    "before launch" (§6);
  - no request goes to `fonts.googleapis.com` or `fonts.gstatic.com`.

  axe runs on every view at 390 and 1280 px, light and dark (a short E2E journey against the
  emulators). The views get screenshots for your review.

## 3. Hosting and domains: a separate config

**The site has its own `firebase.site.json`** (owner, 2026-11-04). The app's `firebase.json` is
not touched.

```json
{
  "hosting": {
    "site": "pilotbin-prod-marketing",
    "public": "apps/site/dist",
    "cleanUrls": true,
    "headers": [ … ],
    "predeploy": ["node \"$PROJECT_DIR/scripts/check-site-build.mjs\""]
  }
}
```

- **Deploying it:** `firebase deploy --config firebase.site.json --only hosting --project
  pilotbin-prod`. The `site` field sends the files to `pilotbin-prod-marketing` alone. The app's
  `firebase.json` has no `site` field and keeps deploying to the project's default site, so its
  commands and RELEASE_RUNBOOK §1–§3 don't change.
- **The site IDs:** `pilotbin-prod-marketing` in `pilotbin-prod` (the owner made it, 2026-11-04;
  IDs containing "www" were refused). It serves `www.pilotbin.com`; the ID is only the internal
  name. **Dev:** dev uses `firebase.site.dev.json`, the same with `"site":
  "pilotbin-dev-marketing"`, for `pilotbin-dev` (the owner made it, 2026-11-04). That site has no custom domain and is used for the cloud check (§8).
- **Why this works, and the one thing to prove at build:** a Hosting block may name its site
  directly instead of using deploy targets, and `--config` picks the file. The runbook's first
  step proves the preview-channel command (`hosting:channel:deploy`) honours the same `--config`
  and `site`: a dry run on `pilotbin-dev-marketing` before any production use. If it didn't, the
  fallback is `--site pilotbin-prod-marketing` on that one command; the app's config still stays as it is.
- **`check-site-build.mjs`** refuses a deploy whose `dist/` is missing, holds an inline script, or
  points to a project other than the one deployed to (as `check-hosting-build.mjs` does for the
  app).
- **Domains (owner, in the console, with DNS records at the registrar):**
  - `www.pilotbin.com` is the site's custom domain;
  - `pilotbin.com`, `pilotbin.ca` and `www.pilotbin.ca` are added to the same site as **redirect
    domains** to `https://www.pilotbin.com` (a 301 that keeps the path).
- **Headers:** the app's set (HSTS, nosniff, referrer policy, permissions policy,
  frame-ancestors). Plus a CSP:
  - `default-src 'self'`;
  - scripts from self and the reCAPTCHA Enterprise origins App Check needs;
  - connections to the functions' origin and the App Check endpoints;
  - fonts and images from self.

  Caching: the HTML is `no-cache`; the hashed assets and fonts are cached for a year.

## 4. The forms' backend

**`joinWaitlist` and `sendContactMessage`, callables** (`onCall`) in the app's functions codebase,
in `northamerica-northeast2`, deployed to `pilotbin-prod` (and `pilotbin-dev` for testing) with
the app's `firebase.json`, as every function is.

**Callable, not a raw HTTPS function:** the SDK attaches the App Check token, handles CORS, and
returns errors in one shape.

**App Check:**
- **The site's own registration:** the site is its own web app in `pilotbin-prod`, with its own
  reCAPTCHA Enterprise key, limited to `www.pilotbin.com` and the prod preview channel's exact
  host (§8).
- **Enforcement:** both functions enforce App Check (`enforceAppCheck: true`). They also use
  limited-use tokens with `consumeAppCheckToken: true`, so a captured token can't be replayed for
  a second submission.
- **Sign-in:** none. These are the only public callables without a user, and RELEASE_RUNBOOK §4's
  check lists them by name.

**The pipeline:** App Check, then strict Zod input with unknown keys refused, then the honeypot,
then the IP rate limit, then the write.

| | `joinWaitlist` | `sendContactMessage` |
|---|---|---|
| Fields | `email` (≤ 254, trimmed, NFKC, checked as an address), `shopAnswer` (optional, ≤ 1,000: "what kind of shop, and what's hardest to track"), `consentVersion`, `companyWebsite` (the honeypot), `page` (the view, ≤ 40) | `name` (≤ 100), `email`, `business` (optional, ≤ 120), `topic` (one of the five), `message` (1–2,000), `consentVersion`, `companyWebsite`, `page` |
| Stored at | `siteWaitlist/{sha256(lower-cased email)}`: the same address twice is one entry, updated (`lastSubmittedAt`, `submissions`, the latest answer), its first time kept | `siteContactMessages/{auto ID}` |
| Stored fields | the email, the answer, `consentVersion` and **the consent text shown** (the server looks it up by version, so it is the text that version of the page showed, never text sent by the browser), `page`, `createdAt`, `lastSubmittedAt`, `submissions` | the fields, the consent version and text, `createdAt`, `status: 'new'`, `deleteAt` (§4, retention) |

- **Firestore rules:** both collections deny every client read and write (`allow read, write: if
  false`), with rules tests for every actor. Only the functions and the operator script read
  them.
- **The honeypot:** a filled `companyWebsite` gets the **same success answer**, and nothing is
  written or counted.
- **Rate limits by IP:**
  - **Keys:** `request.rawRequest.ip` (the first address Google's front end saw) is hashed with a
    secret salt (`SITE_IP_SALT` in Secret Manager). The raw IP is never stored or logged.
  - **Counters:** `rateLimits/siteFormPerHourPerIp:{hash}:{window}`, with an `expiresAt` for a
    Firestore TTL policy (owner step).
  - **New `platformConfig.rateLimits` keys, each failing closed:**
    - `siteFormsPerHourPerIp`: 5, shared by both forms;
    - `siteFormsPerDayGlobal`: 500, a project-wide ceiling.

  The kill switch is `featureFlags.siteForms`; off answers unavailable.
- **Uniform answers:** the page shows one of three:
  1. Success, the same whether the address was new or already on the list (no enumeration).
  2. "That doesn't look complete": a field failed the checks. The page checks the same rules
     first, so this is rare.
  3. "We couldn't send that. Try again later, or email hello@pilotbin.com." This covers the rate
     limit, App Check, the switch off, a missing key and any fault.

  Logs record which case, without the email or message.

**Retention** (owner, §9 Q4; the owner confirms the rest with a lawyer):

| What | Kept | How it goes |
|---|---|---|
| A waitlist entry | until the person unsubscribes or asks for deletion | the operator script's `--delete` (below), run by the owner on the request |
| Its consent record (`consentVersion`, the consent text, `createdAt`) | as long as the person is emailed | on the entry, so it goes with it |
| A contact message | 12 months | `deleteAt` = `createdAt` + 12 months, removed by a Firestore TTL policy on `siteContactMessages.deleteAt` (owner step) |
| The rate-limit counters | their window | the TTL policy on `expiresAt` |

**The operator script, `export-site-forms.mjs --project <id>`** (owner, §9 Q4). It's an
IAM-authenticated operator script like the other operator tools, with no callable and no client
access.
- **`--export waitlist|contact --out <file.csv>`:** a CSV with every cell neutralised against
  formula injection (as the import report), and a printed count. It's written only to the path
  given and never logged.
- **`--delete <email>`:** removes that person's waitlist entry and any contact messages from that
  address, then prints what it removed. It's for an unsubscribe or a deletion request.
- **`--cancel <request ID>` (D-203, 2026-11-23):** marks one booking request `cancelled` (the
  person cancelled by email), with `--apply` and a typed `cancel`; it's kept until its
  `deleteAt`.
- **Refusals:** it runs against `pilotbin-dev` or `pilotbin-prod` only, by name, and refuses any
  other project or an alias.

## 5. The consent line

**Under the waitlist form (draft):**

> By joining, you agree that Pilotbin may email you about early access and the launch. We store
> your email and your answer in Canada and never sell them. To unsubscribe or have them deleted,
> email hello@pilotbin.com. [Privacy policy](#privacy)

**Under the contact form:**

> We use what you send only to reply to you, and keep it for 12 months. It's stored in Canada.
> [Privacy policy](#privacy)

- **Versions:** each line has a version (`waitlist-2026-11-1`, `contact-2026-11-1`) kept in one
  shared file. The page sends the version, and the function stores the matching text. Changing
  the wording means a new version.
- **The waitlist answer:** an optional field under the email, "What kind of shop is it, and what's
  hardest to track?", added to the hero, waitlist-page and closing forms.
- **Your lawyer's review** may change the wording. That's a new version, with no code change
  beyond the text file.

## 6. Wording: what the site says that isn't built yet

From IMPLEMENTATION_PLAN today:
- **Not built:** export (Phase 8), notifications (Phase 9), billing (Phase 11), email and SMS
  delivery (Phase 12).
- **Being built:** imports (Phase 7).

| The site says | Today | Change to |
|---|---|---|
| "You get alerted automatically by email or SMS" (hero); "Automatic low-inventory notifications by email or SMS" (features); step 2 "automatic email or SMS" | Members report low stock; the item shows Low and joins the to-do list. No email or SMS | "Low-stock items show on your to-do list. **Email alerts are coming soon; SMS alerts are planned for Premium.**" |
| Dashboard mock: "email sent 9:12 am", "SMS sent 7:40 am"; "Material costs used" chart; "Usage by product" | No cost-per-month chart and no usage-by-product panel (an item's own usage, and unit costs, exist) | The alert lines say "Reported by Maya 9:12 am". The caption becomes "Example dashboard with sample data. Cost and usage charts are coming soon." |
| "Usage and cost dashboard"; "Usage and cost analytics dashboard" (plans) | Unit costs and per-item usage, yes; the monthly totals, no | "Usage and cost dashboard **(coming soon)**: per-item usage and unit costs are in early access." |
| "Export it to Excel any time" (FAQ, trial end, about, compare, terms); "Inventory exports" (plans) | Not built (Phase 8) | "Excel export **(coming soon, before launch)**" |
| "In-app and email notifications" (plans) | Not built (Phases 9, 12) | "(coming soon)" |
| "Auto follow-up" (plans) | Follow-ups are sent by hand: whoever reported low stock can remind the managers if it isn't ordered yet (D-125) | **"Follow-up reminders"** (owner, §9 Q2) |
| "Unlimited custom fields" (plans) | Custom fields exist, and each plan caps how many | **"Custom fields"** (owner, §9 Q2) |
| "Third-party scanner support", "Low-stock SMS notifications", "Zoom call support", "Priority email support" | Not built | "(planned)" |
| "3 months / 1 year / 2 years of history" | Not enforced; History keeps everything today | "(planned)" |
| "Inventory imports" | Being built (Phase 7) | "Inventory import **(early access)**" |
| Prices, "Save about 2 months with yearly", "How is Pilotbin priced?" | No billing yet | A **"Planned pricing"** label over the plans; "Planned prices in USD, per company. They may change before launch. Taxes may apply."; the FAQ answer starts "Planned pricing:" |
| Founding offer "The first 10 companies to join get 50% off any plan for 12 months" | No billing yet | **"At launch, the first 10 companies to subscribe get 50% off any plan for 12 months."** (owner, §9 Q3), in both places it appears and in the waitlist page's list |

- **True today and unchanged:** one-button Update with a note; units; photos; locations,
  categories and custom fields; duplicate; low-stock reports, orders, arrival dates, receiving,
  follow-ups; History with filters; roles and employee switches; count requests; unit costs and
  currency; phone-first; data in Toronto (`northamerica-northeast2`).
- **Privacy and terms** stay your templates. The one factual line I'd fix: terms say "Plans renew
  automatically until cancelled", which is planned, not live.

## 7. Search and sharing

- **In the page `<head>`:** `<title>Pilotbin · Inventory for make-to-order shops</title>`, a
  description (≤ 155 characters, from the hero), `<link rel="canonical"
  href="https://www.pilotbin.com/">`, and Open Graph and Twitter tags (title, description, URL,
  `og:image` 1200×630, `og:type website`, `og:locale en_CA`). The script still sets each view's
  title when the hash changes.
- **The share image** (owner, §9 Q5): rendered from the hero (the headline, the logo and the
  dashboard mock) at 1200×630 as `og-image.png`, light theme, by a script in `apps/site/scripts/`.
  It reruns when the hero changes, so the image matches the page.
- **`sitemap.xml`** lists `https://www.pilotbin.com/` only. Hash views aren't separate URLs to a
  search engine, so they can't be listed. Real paths (`/features/`, `/pricing/`, …) are a later
  follow-up.
- **`robots.txt`:** allow everything and point to the sitemap.
- **Preview and dev hosts:** they get `X-Robots-Tag: noindex` so they're never indexed.

## 8. Release and checks

**A RELEASE_RUNBOOK section, "The marketing site"**, in the app's style. Every command names
`--project pilotbin-prod` or `--project pilotbin-dev` and the site's config, never an alias.
1. **The commit**, and `pnpm --filter @pilotbin/site build`.
2. **Once:** the dry run of §3, a preview channel on `pilotbin-dev-marketing` with `--config
   firebase.site.dev.json`, proving the site's config is honoured.
3. **Dev:** `firebase deploy --config firebase.site.dev.json --only hosting --project
   pilotbin-dev`; the cloud check (below); your look at the views.
4. **A preview channel in prod:** `firebase hosting:channel:deploy preview --config
   firebase.site.json --project pilotbin-prod --expires 7d`.
   - Check the views, the headers and both forms on the preview URL. A reCAPTCHA key takes exact
     hosts, not `*`: the first deploy prints the channel's host
     (`pilotbin-prod-marketing--preview-<hash>.web.app`, kept on later deploys), which is then
     added to the key's domains and the API key's referrers (RELEASE_RUNBOOK §7.0, §7.4).
   - A form sent from the preview is a real entry, made with a test address and deleted after with
     the export script's `--delete`.
5. **Live:** `firebase deploy --config firebase.site.json --only hosting --project
   pilotbin-prod`.
6. **After:** the live URL, the three redirect domains (301 to `https://www.pilotbin.com`, path
   kept), `robots.txt` and the sitemap, the headers, and one test submission, then deleted.
7. **Rolling back:** the console's previous release of `pilotbin-prod-marketing` (seconds). The forms'
   functions keep the app's rollback; the kill switch stops both forms at once.

**`cloud-check-site-forms.mjs --project pilotbin-dev`**, the pattern of the existing checks, with a
registered App Check debug token for dev:
1. A waitlist entry with a test address (`cloudcheck+{nonce}@pilotbin.com`): stored with its
   consent text.
2. The same address again: one entry, `submissions: 2`, the same answer to the page.
3. The honeypot filled: the success answer, nothing written.
4. A malformed email: refused, nothing written.
5. A contact message: stored, with its `deleteAt` 12 months on.
6. No App Check token: refused.
7. A client reading either collection with the REST API: denied.
8. Cleanup: the test entries deleted.

Against `pilotbin-prod`, the forms are checked from the preview channel by hand (step 4), since
debug tokens aren't used there.

**Tests:**
- the two functions' service tests (every field rule, the honeypot, uniform answers, the
  duplicate, the consent text by version, `deleteAt`, limits failing closed, the IP hash never the
  IP);
- rules tests for both collections;
- the callable battery adapted (no auth, App Check required);
- emulator integration;
- the export script (the neutralised CSV, `--delete`, refusing an unknown project or an alias);
- the site's page test and E2E journey.

**Size:** about 3 days, after the import slice 6b rollout and before slice 7.

## 9. The owner's answers (2026-11-04)

1. **Fonts:** self-hosted (§2).
2. **"Auto follow-up" and "Unlimited custom fields":** reworded to match the product, as
   "Follow-up reminders" and "Custom fields" (§6).
3. **The founding offer:** kept, as "At launch, the first 10 companies to subscribe get 50% off
   any plan for 12 months." (§6). **Removed 2026-11-27 (owner, D-210):** no discount on any
   page; the first 10 companies' free help loading their list stays. The menu has no Log in.
4. **Retention:**
   - waitlist entries until the person unsubscribes or asks for deletion;
   - contact messages 12 months;
   - consent records as long as the person is emailed;
   - the owner confirms the rest with a lawyer;
   - the export script added (§4).
5. **The share image:** rendered from the hero (§7).
6. **Hosting:** the site's ID is `pilotbin-prod-marketing` (IDs containing "www" were refused);
   a separate `firebase.site.json`, deployed with `--config`, so the app's
   `firebase.json`, its commands and RELEASE_RUNBOOK §1–§3 stay as they are (§3).
7. **When:** built after the import slice 6b rollout and before slice 7.

## 10. As built (2026-11-04): where the build differs from this note

For the owner to accept or change:

1. **The caller's address (§4):** not `request.rawRequest.ip`. Under Express's `trust proxy`, that
   is the *first* `X-Forwarded-For` entry, which a caller can set, so it would let anyone walk
   around the per-IP limit. Google's front end appends the address it saw as the *last* entry, so
   the functions use that (falling back to `rawRequest.ip`; a fixed stand-in in the emulator).
   `cloud-check-site-forms` sends a forged header and checks it counts on the caller's own
   counter.
2. **`--delete` (§4):** shows what it would remove, and removes it only with `--apply` and a typed
   `delete`, like the other operator commands.
3. **Contrast (§2's axe pass):** the page's own colours failed axe in 44 places, so five tokens
   moved, each keeping its hue:
   - `--ink-3` #80868D → #666B71 (light), #7E858C → #8A9096 (dark);
   - `--tangerine` #F2711C → #E0691A (the large orange headline word now passes 3:1);
   - `--ok` → #1B7950 and `--bad` → #C03326;
   - text on tangerine buttons and badges is #1E2530 instead of white (white was 2.9:1), and the
     button's hover lightens instead of darkening.

   The two wide tables became focusable regions, so they scroll by keyboard.
4. **The optional question:** sits between the email and the button in every waitlist form.
5. **"Switched off" (§4):** a new error code, `SITE_FORMS_OFF` (`unavailable`); the page shows the
   third answer for it.
6. **No `noindex` on prod preview channels (§7):** Hosting serves one header set per config, so
   preview channels in `pilotbin-prod` get the live headers. The canonical link points at
   `https://www.pilotbin.com/`, and preview URLs expire. The dev site is `noindex`.
7. **The site's web app config** lives in `firebase/site-apps.json` (empty until the owner adds
   each project's entry, RELEASE_RUNBOOK §7.0); a cloud build refuses a project without one.
   `build.mjs --project <id> --print-entry [--app <App ID>]` shows Firebase's values next to the
   entry's, the key only as its fingerprint, with no commit or push needed (D-161).
8. **Wording (§6):** applied as in the table, plus the related lines it implies: "Only managers can
   export" became "Only managers can manage members"; the use-case cards' monthly cost lines say
   "monthly totals coming soon"; "Pin key materials to the dashboard" says "(coming soon)".
9. **The owner's changes after review (2026-11-04):**
   - **Phones (≤ 640 px):** the spreadsheet comparison stacks each row into a card naming both
     columns; Compare plans keeps its feature column in place and shows a shadow at the edge
     while there is more to scroll.
   - **Privacy:** lists the optional waitlist answer, the consent record, the salted-hash address
     count for abuse limiting, Google reCAPTCHA and App Check, and how long each kind of data is
     kept; the lawyer-review banner stays.
   - **Words:** every waitlist button says "Join the waitlist"; "A few emails: early access and
     launch. No spam."
   - **Plan limits:** no paid plan exists in the configuration yet (the seed's Starter and
     Business are inactive placeholders), so every item and member limit says "(planned)", and
     the one live plan is stated: "The free trial includes up to 500 items and 10 team members"
     (a page test checks it against `plans/trial`).
   - **One constant each** (`apps/site/site.config.mjs`): the launch date, and Ultra's member
     limit (the same on the home and pricing plans and in Compare plans; the owner confirms 5 or
     9).
10. **The owner's changes (2026-11-06):** no "coming soon" and no launch date anywhere.
    - **Not built yet** (§6's table) now says "on the roadmap" where it said "coming soon";
      Excel export says "arrives before launch". "(planned)", "(early access)", the founding
      offer, the consent text (versioned, stored by the server) and the privacy and terms
      templates are unchanged.
    - **Prices:** "Prices in USD, per company. Pricing is confirmed before launch. Taxes may
      apply." replaces the "Planned pricing" label; the FAQ answer no longer starts with it.
    - **The launch date** is gone from the page and from `site.config.mjs`: the CTA bands' tag
      says "Waitlist" and their line "Join the waitlist and get early access."
    - **The hero** opens with one line, above the badge: "Inventory management software for small
      and medium shops." ("built-in analytics" was left out: per-item usage and unit costs exist,
      the cost and usage charts don't.)
    - **The home plan cards** end with "Get early access" to `#waitlist` (the waitlist view, as the
      header button), styled as the pricing page's buttons.
    - **The menu** starts with Home (`/`); the home view's `data-nav` is `/`, so Home is the current
      item there.
11. **The new logo (owner, 2026-11-06, D-165):** the header, footer and dashboard-mock logos and
    `favicon.svg` draw the new mark (the grey and orange blocks each with one large curved corner;
    the source is `docs/design/pilotbin-logo.svg`). The theme handling is unchanged: the inline
    logos' dark and grey blocks take the text colour, and the favicon switches to light blocks in
    dark mode. `og-image.png` was re-rendered (`apps/site/scripts/render-og-image.mjs`). A page
    test checks that every logo matches the favicon's shapes.
12. **The owner's changes (2026-11-08, D-168):** generic wording, direct legal URLs, and the
    privacy page made to match the code.
    - **Wording:** the site names its audience as small and medium-sized businesses, not shops.
      The hero line is "Inventory management software for small and medium-sized businesses.", the
      badge "For owners & managers", and the title "Pilotbin · Inventory for small and medium-sized
      businesses" (with the description and share tags). "Who it's for" opens with dental offices
      and clinics and restaurant kitchens, each claiming only what the app does; the eight
      make-to-order cards stay. The optional question says "What kind of business is it, and
      what's hardest to track?"; the field is still `shopAnswer`, and the consent texts are
      unchanged. Lines that describe the product (a note with the job name, the sample
      dashboard's sign-shop data, About's founder story) keep their words. A page test refuses
      "shop" in any text a visitor reads. `og-image.png` is unchanged: its text didn't change.
    - **`/privacy` and `/terms`:** each has its own URL, so it can be typed or shared. Both Hosting
      configs rewrite `/privacy`, `/privacy/`, `/terms` and `/terms/` to `/index.html`, and the
      script shows the view the path names when there is no hash (a hash still wins). The footer's
      Legal links go to the two paths; neither is in the menu. Both still carry the home page's
      canonical link, and `sitemap.xml` still lists only `/`.
    - **Privacy:** the page says it covers the website and its two forms, not the app. It says we
      don't store internet addresses in our database and that our cloud provider's request logs
      may record them for a limited time (Cloud Run's request logs can hold the caller's IP; no
      retention is stated); the counts are deleted "within a few days" (the TTL is the window end
      plus a day, and Firestore deletes within about a day after that); it adds what a repeated
      waitlist entry records (`lastSubmittedAt`, `submissions`), says "stored in Canada", and
      says "If we add any service provider that handles this data, we'll update this page.". The account and
      export lines are gone. A new "Email from Pilotbin" section says what we send, that every
      email names Pilotbin with a mailing address and how to unsubscribe, how to unsubscribe
      (reply "unsubscribe" or write to hello@pilotbin.com; removed promptly, within 10 business
      days at most), and that the consent record is kept as long as we email. The "Template only"
      banner is gone from both legal pages (owner, 2026-11-08).
    - **The sender (`SENDER` in `site.config.mjs`):** Pilotbin, hello@pilotbin.com, Ontario,
      Canada, and `mailingAddress`, empty until the owner fills it in. The privacy page shows the
      sender block and the contact page the region; each shows the mailing address only when it
      is set (`{{#mailingAddress}}…{{/mailingAddress}}`; every value is HTML-escaped). A page
      test covers both cases. Public text says "Ontario, Canada" where it said Toronto.
      **Since D-186:** no PO box and no separate mailing address; one `operatorAddress` value
      (`OPERATOR_ADDRESS`, "Ontario, Canada") on the privacy, terms and contact pages.
13. **The home video (owner, 2026-11-16, D-197):** a YouTube video right under the hero's
    headline. The page draws the cover (logo, "See how Pilotbin works", play button); a click
    loads the privacy-enhanced player in its place, so YouTube gets no request before then. A
    "Watch on YouTube" link sits under it. `frame-src` allows `https://www.youtube-nocookie.com`.
    - **Dental offices page (owner, 2026-11-25):** the same click-to-play block (video
      `-L9pY452CXE`) in its own section between the hero and "Why dental offices run out of
      supplies". Its cover is the video's YouTube thumbnail, saved in the site
      (`public/images/industries/dental-offices-video.webp`), so it still loads nothing from
      YouTube before play and the CSP is unchanged. A new thumbnail on YouTube means replacing
      that file.
14. **The Book page (owner, 2026-11-22, D-203):** a third form, `#book`, asking for a free Zoom
    call (30 minutes) or an in-person visit in the GTA (about an hour), to learn about Pilotbin or
    to get help importing the inventory. The person gives two preferred times (Monday to
    Saturday, tomorrow to 30 days on, Toronto time, a part of the day each) and we confirm one by
    email within a business day; no scheduler, nothing loaded before the send.
    - **`requestBooking`:** §4's pipeline (App Check limited-use, strict input, honeypot, the
      shared limits and switch), then `siteBookingRequests/{auto ID}` (server-only, TTL on
      `deleteAt`, 12 months) and, after the transaction, one email to hello@pilotbin.com through
      Resend with Reply-To the person (`emailStatus`: pending, sent or failed). A failed email still
      answers success.
    - **Fields:** topic; import method and item count (import help only); Zoom or in person; the
      city (in person only, from `GTA_CITIES`); the times; name, email, business, phone (optional),
      industry, locations, team size, note (optional). Every list is one shared constant; the page
      test checks the page's options against it, and the page's day rule against the server's.
    - **Steps (owner, 2026-11-23):** one question on screen at a time (what it's about; the
      inventory, import help only; how to meet; the city for a visit, then the times; about you;
      the note and Send), a step count and bar, Next on only when the step is complete, a spinner
      while sending, then a thank-you panel repeating the meeting and times. "What to expect" sits
      under the form. The thank-you says "Need to change or cancel? Reply to our email, or write
      to hello@pilotbin.com."; there's no cancel link. The owner marks a cancelled request with
      `site-forms --cancel <request ID>`.
    - **Home, under the video (owner, 2026-11-23):** "Not sure which plan is right for your
      business? Book a free 30-minute call and we'll help you choose the monthly plan that fits."
      with a Book a call button (`.hero-call`). The answer cards' radio rings are darker and
      thicker, so they read as choices.
    - **Consent line** `booking-2026-11-1`: "We use what you send only to arrange the meeting with
      you, and keep it for 12 months. It's stored in Canada."
    - **Links:** the home hero, Pricing, Contact and the footer.
    - **Toronto:** the Book page names Toronto for its time zone, the GTA and the city list; the page
      test still refuses "Toronto" elsewhere outside the privacy page.
