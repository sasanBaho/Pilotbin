# Pilotbin design system and task 8 flow (proposal, revision 2, 2026-10-20)

Status: **superseded on 2026-10-29 by Graphite & tangerine (D-127)**, which replaced the Dusk direction (D-078, 2026-10-22): navy header, blue primary, orange attention, mock-ups in [`dusk/`](dusk/). The tokens and their dark values live in `apps/web/app/globals.css` and are listed in DECISIONS D-078; contrast is checked by `apps/web/app/theme-contrast.test.ts`. What follows is the earlier proposal (option A, D-056), kept for its reasoning (§1) and screen flow (§5), which still apply.

Previously: **adopted 2026-10-20 with option A** (D-056); the app's tokens live in `apps/web/app/globals.css`. Preview: open
[`design-system-preview.html`](design-system-preview.html) in a browser (works offline). It has
switches for option A or B and for light, dark or system theme, and shows both options side by
side. Nothing here is product code yet.

**Revision 2:** the green brand is replaced by blue and purple, as two options to choose from (§2).
The focus ring is now a two-tone ring that is neither blue nor purple (§3). Status colours stay
semantic and separate from the brand. Unchanged: system fonts, 4 px spacing, 48 px controls, no new
dependencies, the screen flow (§5) and the open decisions (§6).

## 1. Who it is for, and what follows from that

Small-business owners and their staff who are not technical, often on a phone in a shop or
stockroom, sometimes on a desktop in the back office. So:

- **Plain and calm, not clever.** One column, one primary action per screen, words over icons,
  labels that say what happens ("Create company", not "Submit").
- **Big, forgiving targets.** Controls are 48 px tall (44 px is the floor anywhere). Full-width
  buttons on phones.
- **Readable everywhere.** 16 px body text, nothing under 14 px, sizes in `rem` so the phone's
  text-size setting applies. Every text and button pair passes WCAG AA in both themes and both
  options.
- **Works offline and fast.** System fonts (no web-font download, fine inside Capacitor), inline
  SVG icons, no animation library.
- **No new dependencies.** Tailwind v4 (already installed) plus CSS variables, so the D-045
  supply-chain check does not come up.

## 2. Brand colour: two options

Both use indigo/violet for the main action, with blue and purple as supporting colours. They differ
in which of the two leads.

| Role | **A: mostly blue, purple accents** | **B: mostly purple, blue accents** |
|---|---|---|
| Primary button (light) | `#4F46E5` indigo, white text **6.29:1**; hover `#4338CA` **7.90:1** | `#7C3AED` violet, white text **5.70:1**; hover `#6D28D9` **7.10:1** |
| Primary button (dark) | `#818CF8`, text `#1E1B4B` **5.36:1**; hover `#A5B4FC` **8.02:1** | `#A78BFA`, text `#2E1065` **5.60:1**; hover `#C4B5FD` **8.25:1** |
| Links (light / dark) | blue `#2563EB` **5.17:1** on surface, **4.94:1** on page / `#93C5FD` **8.11 / 9.90:1** | violet `#6D28D9` **7.10 / 6.79:1** / `#C4B5FD` **7.92 / 9.67:1** |
| Brand tint (badges, avatars) | `#1E40AF` on `#EFF6FF` **8.01:1** / `#BFDBFE` on `#172554` **10.34:1** | `#5B21B6` on `#F5F3FF` **8.19:1** / `#DDD6FE` on `#2E1065` **10.97:1** |
| Accent (small badges only) | purple `#6D28D9` on `#F5F3FF` **6.48:1** / **10.97:1** | blue `#1E40AF` on `#EFF6FF` **8.01:1** / **10.34:1** |
| Gradient (decorative) | `#2563EB` → `#4F46E5` → `#7C3AED` | `#7C3AED` → `#6D28D9` → `#2563EB` |

The tightest pair is option A's blue link on the page background, at 4.94:1. It passes AA (4.5:1)
with little margin. If you pick A and want more margin, links can use `#1D4ED8` (6.41:1).

**Gradient rules.** Only for large decorative areas: the logo mark, a thin band above the header,
and empty-state illustrations. Never behind body or small text. White text was checked anyway:
it is at least 5.17:1 at every point of the light gradient and at least 6.70:1 on the dark one
(`#1D4ED8` → `#6D28D9`), so a large white heading on a header band would be allowed.

## 3. Neutrals, status and focus (shared by both options)

| Token | Light | Dark | Contrast (light / dark) |
|---|---|---|---|
| `bg` / `surface` | `#F8FAFC` / `#FFFFFF` | `#0F172A` / `#1E293B` | Page and cards |
| `fg` | `#0F172A` | `#F1F5F9` | 17.85 / 13.35 on surface |
| `fg-muted` | `#475569` | `#CBD5E1` | 7.58 / 9.85 |
| `border` | `#E2E8F0` | `#334155` | Decorative only |
| `border-strong` | `#64748B` | `#94A3B8` | 4.76 / 5.71 (inputs need 3:1) |
| `disabled` | `#475569` on `#E2E8F0` | `#CBD5E1` on `#334155` | 6.15 / 6.97 (kept readable) |
| **Success: green** | `#166534` on `#F0FDF4` | `#BBF7D0` on `#052E16` | 6.81 / 12.30 |
| **Warning: amber** | `#92400E` on `#FFFBEB` | `#FDE68A` on `#451A03` | 6.84 / 12.03 |
| **Error: red** | `#991B1B` on `#FEF2F2`; field `#B91C1C` | `#FECACA` on `#450A0A`; field `#FCA5A5` | 7.60, 6.47 / 11.16, 7.71 |
| **Info: neutral slate** | `#334155` on `#F1F5F9` | `#E2E8F0` on `#334155` | 9.45 / 8.40 |

Status colours never come from the brand. Info moved from blue to neutral slate, so an
information message can't be mistaken for a brand element or a link.

**Focus ring: two-tone, neutral (D-114, 2026-10-27: the outer ring is slate, `#334155` light and `#CBD5E1` dark; the burnt orange below read as the error red on a focused field).** It is a 2 px inner ring in the page colour, then a 3 px outer ring:
- **Light:** white inside, near-black `#0F172A` outside.
- **Dark:** near-black inside, amber `#FCD34D` outside.

The inner ring separates the outer one from any fill, so the ring reads the same on indigo,
violet, white and dark controls.

| Pair | Light | Dark |
|---|---|---|
| Outer ring vs page | 17.06:1 | 12.38:1 |
| Inner ring vs primary button (A / B) | 6.29 / 5.70:1 | 5.98 / 6.56:1 |
| Outer vs inner | 17.85:1 | 12.38:1 |

It is drawn with `outline` (outer) plus `box-shadow` (inner), so Windows high-contrast mode still
shows the outline. The preview shows it on:
- primary, secondary and link buttons;
- text fields, including one with an error;
- inline links;
- company rows;
- the toggle buttons;
- the scrollable tables.

**Type:** system font stack; `sm` 14, `base` 16, `lg` 18, `xl` 20, `2xl` 24 (phone page title),
`3xl` 30 (desktop page title); body line height 1.5, headings 1.25; weights 400, 600, 700.

**Space:** 4 px base: 4, 8, 12, 16, 24, 32, 48, 64. **Radius:** 8 (controls), 12 (cards).
**Layout:** onboarding is a single column, max 440 px; on desktop it sits in a centred card.
**Motion:** 150 ms colour transitions only; spinners and skeleton shimmer stop under
`prefers-reduced-motion`. **Dark mode:** follows the system setting.

**In the app:**
- **Tokens:** they go into `app/globals.css` as Tailwind v4 `@theme` variables (for example
  `--color-primary`), so components use `bg-primary` and `text-fg-muted`, never raw hex.
- **Dark mode:** dark values override the same variables under `prefers-color-scheme: dark`.
- **The chosen option:** only that option's values ship, not both.
- **Existing components:** `components/ui` moves to the tokens, so the task 2 auth screens pick up
  the new look without being rewritten.
- **Focus ring (fixed 2026-10-20):** its two colours are plain CSS variables on `:root`, not `@theme` tokens. Tailwind emits only the theme variables some utility uses, so as tokens they were undefined in light mode. No transition may include `outline-color` (use `transition-[background-color,border-color,color]`, not `transition-colors`), or the ring fades in from the text colour.

**Accents (D-118, 2026-10-28):** each dashboard box and each navigation section has its own hue, as tokens in `apps/web/app/globals.css` (`box-*`, `tile-*`), light and dark, checked by `theme-contrast.test.ts` (text 4.5:1, icons and borders 3:1 on their tints). Red (rose) only for out of stock and errors. The current navigation entry is bold, its tile filled, with an edge bar and `aria-current`, never colour alone.

**Required fields (D-119, 2026-10-28):** a required field has a red asterisk (the `danger` token) beside its label, with `aria-required` and a visually hidden "required"; optional fields say nothing (no "(optional)" anywhere on the item form or its Other… unit and New category… dialogs). Starting quantity is required but starts at 0 and stays unmarked (owner).

## 4. Components and states

- **Button:** primary / secondary / link. States: hover, keyboard focus, disabled, busy (disabled
  + spinner + busy label, same width).
- **Text field:** visible label, optional hint, error below the input with an icon and text
  (never colour alone), linked by `aria-describedby`, `aria-invalid`; validation on blur and on
  submit, not on every keystroke; character counter only near the limit.
- **Alerts:** error (`role="alert"`), success and info (`role="status"`), warning. One form-level
  alert at the top of the form, focused or announced when it appears.
- **Loading:** a status line with spinner after 300 ms (no flash on fast loads) plus skeleton rows
  shaped like the final content.
- **Empty state:** icon, what is missing, why it matters, one action.
- **Company row:** a whole-row link (64 px tall) with initial, name and role.

## 5. Task 8 screen flow

Everything below is UX. What a user can read or create is decided by the rules and the
callables; the screens never treat the client as the authority on role or membership.

```
sign in ──► /onboarding/  (RequireAuth: signed out → /login/, unverified → /check-email/)
              │
              ├─ loading memberships ……… spinner + skeleton
              ├─ read failed ……………………… "Something went wrong" + Try again + Sign out
              ├─ 0 active memberships ……… Create company form
              │     ├─ submitting ……………… button disabled + "Creating your company…"
              │     ├─ success ……………………… → /c/dashboard/?company=<id>
              │     ├─ COMPANY_LIMIT_REACHED → friendly limit message (+ link to companies if any)
              │     └─ any other failure … one generic message; Try again reuses the requestId
              ├─ 1 active membership ……… straight to /c/dashboard/?company=<id>
              └─ 2+ active memberships …… picker (+ "Create another company")
```

1. **Not verified:** the existing `/check-email/` screen (task 2) already has the resend button
   with a 60 s cooldown, "I've verified my email" (forces a token refresh) and sign out. I
   propose restyling it rather than building a second one. `/onboarding/` already sends unverified
   users there.
2. **Verified, no companies:** "Create your company": company name only (D-035, 2–80 characters
   after normalisation, the shared `companyNameSchema`). The timezone comes from the browser and is
   shown as a read-only line ("Time zone: America/Toronto (from this device)") so nothing is
   hidden. On success, go to the dashboard with the returned company ID.
3. **Verified, has companies:** the list comes from `users/{uid}/memberships` (self-readable,
   D-050), showing only `status: 'active'`. With exactly one, go straight in. With two or more,
   show the picker. The `/c` gate re-checks membership on arrival either way.
4. **At the cap:** "You've reached the limit for new companies. Your plan includes one company.
   With Premium, a manager can create up to 3 companies on one subscription. You can still open
   the companies you belong to." (D-200.) No numbers about other users, no internals.
5. **Errors:** one plain message per situation, never the raw code. Draft mapping:

   | Code from `createCompany` | What the user sees |
   |---|---|
   | `INVALID_INPUT` | The field error from the shared schema (the client validates first, so this is rare) |
   | `EMAIL_NOT_VERIFIED` | Sent to `/check-email/` (the token was stale or verification was undone) |
   | `EMAIL_REQUIRED` | "This account has no email address. Sign in with an email account." |
   | `COMPANY_LIMIT_REACHED` | The limit message above |
   | `UNAUTHENTICATED` | Back to sign-in ("Your session ended. Sign in again.") |
   | `RATE_LIMITED` | "Too many attempts. Wait a minute and try again." (not reachable until Phase 2) |
   | `INTERNAL`, network, timeout, App Check failure, anything unknown | "We couldn't create your company. Check your connection and try again. Trying again won't create it twice." |

**Duplicate-safe retries:** the form makes one `requestId` (a UUID) when it first submits and
keeps it until a success, also across a page reload (`sessionStorage`, per uid). Retrying after a
timeout therefore returns the same company (`created: false`) instead of making a second one. The
submit button is disabled while a call is in flight.

## 6. Where the plan and the code disagree, or leave a gap (please decide)

1. **The cap cannot be shown up front.** `maxCompaniesPerUser` lives in `platformConfig`, which is
   server-only (D-040), so the client cannot know it is at the cap before trying.
   - Proposed: show the limit state when `createCompany` returns `COMPANY_LIMIT_REACHED`.
   - Alternative: have `ensureProfile` return `canCreateCompany`, a callable change.
2. **ARCHITECTURE §6.1 step 4 is out of date.** It says the client goes to
   `/c/{cid}/dashboard`; D-042 and the code use `/c/dashboard/?company=<id>`. I would fix the doc
   in Stage 2.
3. **Company switcher route.** The plan lists a "company switcher". With "one company → straight
   in" on `/onboarding/`, a user with one company could never reach "Create another company".
   - Proposed: `/onboarding/` does the automatic routing, and a new `/companies/` always shows the
     picker and the create form. The `/c` shell links to `/companies/`.
4. **`/c` layout loads the company document.** The plan says it loads the membership and the
   company document. Today the gate reads only `members/{uid}`. Stage 2 adds the company read (for
   the name in the header), still behind the gate.
5. **`lastCompanyId`.** It exists for UX (DATABASE_SCHEMA §3.1). I would not use it to skip the
   picker, which your flow doesn't ask for. I'd defer writing it to a later task unless you want it
   now.
6. **Restyling the task 2 screens.** Moving `components/ui` to the tokens changes the look of
   `/login/`, `/signup/`, `/reset-password/` and `/check-email/` too, with no change in behaviour.
   I'd include that in Stage 2.
