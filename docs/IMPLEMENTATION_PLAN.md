# Pilotbin — Implementation Plan

Status: **Draft v0.1 (2026-10-18) — plan only. Nothing is implemented.**
Related: [PRODUCT_SPEC](PRODUCT_SPEC.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [SECURITY](SECURITY.md) · [TEST_STRATEGY](TEST_STRATEGY.md) · [AI_DEVELOPMENT_GUIDE](AI_DEVELOPMENT_GUIDE.md)

The plan is ordered to guide an AI coding assistant **one verified vertical slice at a time**. A phase is complete only when **all** its acceptance criteria are met **and** its required tests pass (TEST_STRATEGY §13).

---

## 0. Ground rules for every phase
1. Read the relevant docs first; if a change contradicts them, update the docs in the same PR.
2. Slice vertically: schema + shared types + rules + indexes + function + UI + tests together.
3. Every new callable: standard test battery (TEST_STRATEGY §5), entry in the operation manifest with its entitlement class, audit where applicable.
4. Every new collection: schema doc, Zod schema, rules, rules tests, indexes.
5. Small PRs (≈ one feature slice); CI green before merge.
6. Record new decisions/open questions in DECISIONS.md.
7. No Stripe/notification delivery/Capacitor work until their phases.

## 1. Phase overview and dependencies

```mermaid
flowchart LR
  P0["P0 Foundations & spikes"] --> P1["P1 Auth, tenancy core,<br/>rules harness, callable wrapper"]
  P1 --> P2["P2 Members & settings,<br/>audit, entitlement resolver"]
  P2 --> P3["P3 Reference data & items"]
  P3 --> P4["P4 Stock & movements,<br/>low-stock, integrity"]
  P4 --> P5["P5 Dashboard"]
  P4 --> P6["P6 Low-stock reports,<br/>ordering & receiving"]
  P4 --> P7["P7 Import"]
  P3 --> P8["P8 Export & lifecycle,<br/>trial expiry"]
  P4 --> P9["P9 In-app notifications"]
  P5 --> P10["P10 Hardening & private beta"]
  P6 --> P10
  P7 --> P10
  P8 --> P10
  P9 --> P10
  P10 --> P11["P11 Stripe billing<br/>(before public launch)"]
  P10 --> P12["P12 Email/push/SMS"]
  P10 --> P13["P13 Capacitor apps"]
  P7 --> P14["P14 AI-assisted import"]
```

P5–P9 may run partly in parallel after P4 if staffed; a single AI assistant should do them sequentially in the listed order.

---

## Phase 0 — Foundations and risk spikes

**Goal:** a verified, reproducible toolchain and answers to the architecture's biggest unknowns, before feature work.

**Prerequisites/owner decisions:** U-001 (region) confirmed before creating Firebase projects; GitHub repo created; Google Cloud billing account (Blaze plan is required for Cloud Functions/Secret Manager/Cloud Tasks).

**Status (2026-10-18):** Tasks 1–4 implemented locally, plus the CI workflow from task 7 (`.github/workflows/ci.yml`, not yet run on GitHub). Verified locally: typecheck, lint, format check, unit tests (8), web + functions builds, emulator suite (6 deny-all rules tests + 3 `ping` smoke tests). Rules tests shown to fail under allow-all rules (mutation check, 2026-10-18). Task 9 done (`README.md`, `CLAUDE.md`, `.env.example`; the `scripts/seed-config` skeleton moved into Phase 1 task 5, D-031). Task 5 (Spike B) done: static export is a GO and the owner chose query-string company routes (D-010 "Spike B result", D-042); spike code removed from the repo. Deferred (D-030): task 6 (Spike C, not blocking), task 8 (hosting + headers, with the first real deploy; Firebase Hosting since D-141), dev dry-run deploy (no cloud project yet). Findings: D-001 (Spike A), D-029.

**Tasks**
1. Create GitHub repo; pnpm workspace (`apps/web`, `functions`, `packages/shared`); `tsconfig.base.json` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`; ESLint (incl. import-boundary rules; ban `firebase-admin` in `apps/web`), Prettier, EditorConfig; Husky/lint-staged optional.
2. Pin current stable versions after verifying compatibility on install (observed registry latest on 2026-10-18, **not yet install-tested**: Next 16.4.x, React 19.3.x, Tailwind 4.3.x, firebase 13.x, firebase-admin 14.5.x, firebase-functions 7.4.x, firebase-tools 15.34.x, Zod 4.6.x, Vitest 5.0.x, Playwright 1.64.x, `@firebase/rules-unit-testing` 6.0.x, exceljs 4.4.x; TypeScript: registry shows 7.x as latest — confirm toolchain compatibility (Next, ESLint, Vitest, firebase-functions) before choosing; fall back to the newest 5.x/6.x if needed).
3. Firebase project config: `firebase.json` (emulators for auth, firestore, functions, storage; ports), `.firebaserc` aliases (placeholders), empty deny-all `firestore.rules`/`storage.rules`, `firestore.indexes.json`.
4. **Spike A — Functions in a pnpm monorepo:** a `ping` callable importing `packages/shared`, bundled with tsup, runs in the emulator; document the working deploy recipe (dry-run deploy to `dev` if available).
5. **Spike B — Capacitor-compatible Next.js:** prove `output: 'export'` build for the authenticated subtree (`/login`, `/c/[companyId]/dashboard` as client components with dynamic params handled client-side, e.g. via a catch-all shell route + `generateStaticParams` strategy). Write the finding to DECISIONS (confirm/adjust D-010).
6. **Spike C — Rules `get()` cost:** tiny rules + emulator test measuring reads for list queries with membership `get()`; record in DECISIONS (R-06). **Done as Phase 1 task 9 (D-060).**
7. CI workflow (GitHub Actions): install, typecheck, lint, unit tests; emulator job skeleton.
8. ~~Vercel project linked~~ **Firebase Hosting (D-141, replaced Vercel):** `firebase.json` → `hosting` with the baseline security headers, caching and a predeploy build check; `.github/workflows/deploy-web.yml` (PR previews on staging, `main` to staging, reviewed manual production), off until the cloud setup in ENVIRONMENT_SETUP §6. Built 2026-11-01; not yet deployed. The full CSP stays in Phase 10.
9. Seed script skeleton (`scripts/seed-config`), `README` with run instructions, `CLAUDE.md` pointing to the AI guide.

**Acceptance criteria**
- Fresh clone → `pnpm i && pnpm -w typecheck && pnpm -w test` passes locally and in CI.
- Emulator suite starts; the `ping` callable returns a value computed from `packages/shared`.
- Spike findings documented with a go/no-go for D-001, D-010, R-06.
- No secrets in repo; `.env.example` lists variable **names** only.

**Tests required:** a trivial shared-package unit test, one emulator smoke test (callable), CI green.

---

## Phase 1 — Authentication, tenancy core, rules harness

**Goal:** a signed-in user can create a company and land in a company-scoped shell; isolation is provably enforced.

**Prerequisite:** Phase 0 Spike B (static-export routing) settled before any UI route (D-030) — done: D-042.

**Status (2026-10-20):** Task 1 implemented and verified locally (static export, `lib/env.ts`, `lib/firebase`, App Check flag, `companyHref`/`readCompanyId`, `CompanyGate` with the no-access screen; see D-042, D-043). Task 2 implemented and verified locally against the emulators (sign-up/in/out, verification via Firebase's default action page, password reset, Google via the emulator's fake IdP only, `ensureProfile`, and the non-company part of the task 4 wrapper; see D-044, D-045). Task 3 implemented and verified (permission matrix, strict Phase 1 document schemas, `createCompany` input schema, collection registry; D-046). Task 4 implemented and verified against the emulators (`withCompanyContext`, audit writer, repository helpers, deploy-proof test probe, tenant-isolation suite; D-047). Task 5 implemented and verified against the emulators (`createCompany`, config seed fixture and `scripts/seed-config.mjs`; D-048). Task 6 implemented and verified against the emulators (Firestore rules v1, `plans` server-only, verified email required; D-050); its tests already include task 7's actor fixtures and registry coverage test, leaving task 7 the CI rules-coverage artifact. Task 7 done: rules-coverage artifact and gate in CI, Storage deny-all confirmed with a stronger test (D-052). Dev and test emulators are separate (D-051). Task 8 implemented and verified locally (2026-10-20): design system option A, `/onboarding/` automatic routing, `/companies/` switcher, create-company form with a requestId kept across reloads, the `/c` shell with company name; auth screens restyled (D-056). Trial tracking (one trial per person, keyed claims, `repeatTrialDays`; D-057), `updateCompany` (company profile, backend only; D-058) and the access-mode resolver pulled forward from Phase 2 (D-059) implemented and verified locally (2026-10-20), and rolled out to `pilotbin-dev` (2026-10-20, owner; see the checklist below). Task 9 done on the emulator (2026-10-20): one dependent read per request, once per query regardless of results; acceptable (D-060). Billed counts still to confirm on `pilotbin-dev` (checklist below).

**Cloud setup checklist for `pilotbin-dev`** (owner creates the project, D-039; each item verified there, not assumed). The project exists (2026-10-19: `northamerica-northeast2`, Firestore, Storage, Email/Password, Google, enumeration protection switched on). Deploy steps and the concrete test for each item: [CLOUD_DEV_RUNBOOK.md](CLOUD_DEV_RUNBOOK.md) (D-053).
- [x] First deploy done: rules (runbook 1a), config seed (1b), functions in `northamerica-northeast2` (1c). **2026-10-20:** all three run by the owner against `pilotbin-dev`.
- [x] Forged/unsigned ID tokens are rejected by deployed callables (D-044) — runbook check 1. **2026-10-20:** forged token → 401, no data written (other variants not reported; runbook §4 results).
- [x] App Check registered (reCAPTCHA Enterprise site key) and enforced on callables, then Firestore and Storage (D-039, D-043) — check 2. **2026-10-20:** Firestore confirmed (200 → 403). Storage enforced, but not yet isolated from its deny-all rules. Firestore/Storage enforcement had to be switched on by hand; Auth enforcement (preview) left on Monitoring (runbook §10). **2026-10-24:** Storage isolated by `cloud-check-photos` (D-094): an upload and a direct signed-in read without App Check are refused, the same with it succeed.
- [x] Email enumeration protection verified in behaviour, not just switched on; password policy (length ≥ 10) on (SECURITY §2, D-045) — check 3. **2026-10-20:** enumeration protection confirmed (same `INVALID_LOGIN_CREDENTIALS`). The password policy is set by the owner: **Require enforcement, minimum length 10**, matching `PASSWORD_MIN_LENGTH` in `packages/shared`. The app shows the rule up front and maps `auth/password-does-not-meet-requirements` to a friendly message at sign-up and sign-in (runbook §10).
- [x] Real Google sign-in works (OAuth client, authorized domains) (D-045) — check 4. **2026-10-20:** works and creates the profile.
- [ ] Rules `get()` billed cost confirmed on `pilotbin-dev` (D-060). Run a fixed set of reads with a test account, then compare `firestore.googleapis.com/document/read_count` (Cloud Monitoring, about 3 minutes delay) with the emulator model: N + 1 per company list, 2 per company document get. Also check own-member-document reads, denied requests and a listener session.
- [x] Phase 2 slice 1 (D-061–D-065) rolled out to `pilotbin-dev` (runbook §7). **2026-10-20 (owner):** functions deployed, `--add-missing` applied, console checks passed (new config keys present with existing values unchanged, `plans/starter` and `plans/business` inactive, company creation works).
- [x] Phase 2 slice 2a (D-066, rate limiting) rolled out to `pilotbin-dev` (runbook §8). **2026-10-20 (owner):** rules, indexes and functions deployed; `rateLimits` counters are written; the TTL policy on `rateLimits.expiresAt` is **Serving**; with `companyCreationsPerHourPerUser` at 1, a second company showed "Too many attempts" (value restored to 5).
- [x] Phase 2 slice 3 (D-067, members, invites and settings) rolled out to `pilotbin-dev` (runbook §9). **2026-10-21 (owner):** the three composite indexes Enabled; rules and functions deployed; `meta/usage` backfilled (11 companies, then 11 `ok`); `scripts/cloud-check-members.mjs` passed all eight checks.
- [x] D-057–D-059 rolled out to `pilotbin-dev` (runbook §6): `TRIAL_CLAIM_HMAC_KEY` set in Secret Manager, rules and functions deployed, `repeatTrialDays` added with `--add-missing`. **2026-10-20 (owner, console):** `trialClaims` holds the hashed claims, and a repeat company starts `trial_expired` and read-only.
- [x] Verification and reset emails arrive and the default action page continues to `/check-email/` (D-041) — check 5. **2026-10-20:** both emails arrive. Built and tested against the emulators; `pilotbin-dev` is created once the local auth flow works (D-039).

**Tasks**
1. Firebase client init (`lib/firebase`), emulator connection switch (`NEXT_PUBLIC_USE_EMULATORS`), App Check wiring behind a flag (enforced in cloud, off in the emulator; tested both ways; D-039).
2. Auth UI: sign-up, login, password reset, Google sign-in (emulator), email verification via Firebase's default action page (D-041); auth state hook; `ensureProfile` call after sign-in; route guard (client-side, UX only).
3. Shared: base Zod schemas, error codes, permission matrix skeleton, `Clock` interface, operation classes (ARCHITECTURE §7.3), config schemas for `platformConfig/global` and `plans`.
4. Functions core: `callable` wrapper with token/App Check/validation/rate-limit **stub** (D-037)/error mapping; required operation class + operation manifest (D-032); `withCompanyContext`; audit writer; repository base helpers; structured logger with `requestId`; **test-only probe callable** in a separate entry point excluded from the production bundle, with a test proving exclusion (D-032).
5. Config seed (D-031): `platformConfig/global` + `plans/trial` emulator fixture and `scripts/seed-config`. `ensureProfile` (D-033) and `createCompany` (transaction: ensure profile, per-user cap, deterministic ID, company, manager membership, mirror, subscription `trialing` with `trialDays × 24 h` for a person's first trial (a repeat gets `repeatTrialDays`; 0 = `trial_expired`, read-only; the keyed trial claims are written in the same transaction, D-057), default units from config, audit; D-034–D-036).
6. Firestore rules v1 (deny-all default + paths for `users`, `companies`, `members`, `memberships`, `billing`, `auditLog`; `platformConfig` denied, D-040; `plans` denied, D-050; `trialClaims` denied, D-057), Storage rules deny-all, `firestore.indexes.json` baseline.
7. **Rules test harness** with actor fixtures (SECURITY §4 plus Anon and Mallory) and the schema-registry coverage test.
8. Onboarding screens: create company (name only, D-035); company switcher; `/c` layout (company from `?company=`, D-042; the `CompanyGate` from task 1) loads membership & company doc. UI builds on the design system ([docs/design/DESIGN_SYSTEM.md](design/DESIGN_SYSTEM.md), option A, D-056): tokens only, via the Tailwind utilities in `apps/web/app/globals.css`; the two-tone focus ring stays plain CSS, not an `@theme` token, and no transition may include `outline-color`.
9. Measure and record rules `get()` read cost on the emulator (R-06 follow-up; billed cost on `pilotbin-dev` later).

**Acceptance criteria**
- A new verified user can create a company; for a person's first company the trial dates equal `platformConfig.trialDays` (a repeat gets `repeatTrialDays`, D-057); unverified users cannot.
- Direct SDK writes to every tenant path fail; cross-tenant reads fail (all actors in the fixture matrix).
- Every callable passes the standard battery; unknown keys rejected.
- UI is responsive and axe-clean on login/onboarding.

**Tests required:** rules tests (Phase-1 paths, 100 % of listed paths), integration tests for `createCompany`, component tests for auth forms, E2E journey 1 (partial). **In the repo since 2026-10-20:** `tests/e2e/journey-1.e2e.test.ts` (`pnpm test:e2e`, CI job `e2e`, `playwright-core` 1.64.0 per D-045), emulators only. The first run on GitHub's runner is still to be confirmed after the next push.

---

## Phase 2 — Members, settings, audit, entitlement resolver

**Goal:** team management, company settings, audit trail, and the server-side entitlement mechanism that all later writes use.

**Tasks**
1. Shared: `resolveEntitlement`, operation classes, limit lookup (`getLimit`), plans/config schemas; wrapper integration (every write declares a class; operation manifest). **Done early (D-059):** the resolver (`resolveAccessMode`), the class policy, and wrapper and in-transaction enforcement for company-scoped operations. **Slice 1 (2026-10-20, D-061):** `getLimit`/`effectiveLimits`/`withinLimit` (shared), `readPlanLimits`/`assertWithinLimit` (functions; plan from the subscription, overrides win, fail closed), `PLAN_LIMIT_EXCEEDED`; exercised through the test probe `probePlanLimit` until `inviteMember` uses it.
2. Extend the Phase 1 config seed (D-031): placeholder `plans` tiers, remaining `platformConfig/global` fields; run against `dev`. **Slice 1 (2026-10-20):** inactive `plans/starter` and `plans/business`; config adds the remaining optional fields plus `rateLimits`, `inviteExpiryDays`, `recentSignInMinutes`, `trialBannerDays` (D-062–D-065), each becoming required in the slice that reads it. Running it on `pilotbin-dev` is runbook §7.
2a. **Real rate limiting** replacing the Phase 1 stub (D-037): per-uid and per-company limits in the callable wrapper, with tests. **Built and verified on the emulators (2026-10-20, D-066):** one per-user budget for every callable (checked before input validation; contention counts as over the limit), company creations per user per hour inside the `createCompany` transaction, the per-company invite quota ready for `inviteMember` (tested through the probe), `RATE_LIMITED` with `retryAfterSeconds`, TTL-expired counters. Rolled out to `pilotbin-dev` on 2026-10-20 (runbook §8).
3. Callables: `inviteMember`, `revokeInvite`, `acceptInvite`, `updateMemberRole`, `removeMember`, `leaveCompany`, `updateCompanySettings` (units, follow-up, low-stock and notification defaults; the profile fields are `updateCompany`, D-058), `getEntitlement`. **Slice 3, built and verified on the emulators (2026-10-20, D-067):** all eight callables; `updateCompanySettings` covers units, negative stock and follow-up (low-stock and notification defaults come with their features). Rolled out to `pilotbin-dev` on 2026-10-21 (runbook §9).
4. Last-manager protection; plan limit `maxMembers`; recent-login (`auth_time`) enforcement. **Slice 3 (D-067):** last-manager query inside the transaction (20 parallel rounds on the emulator); `meta/usage` counts pending invites (created by `createCompany`, backfilled by `scripts/operator/backfill-usage.mjs`, fail closed when missing); recent sign-in for role changes, removal and inviting a manager.
5. UI: members page (invite link copy for MVP), role change/removal, settings page (name and time zone, negative stock, follow-up timing in days; units are not edited here and "employee policy" is dropped, D-070, D-071), trial banner using `getEntitlement`. **Slice 4a, built and verified on the emulators (2026-10-21, D-068):** the `/c` navigation, entitlement context, trial banner and blocked screen; the members page (invite link shown once, pending invites, role changes and removal with re-authentication, leave, former members); `/invite/` with the pending-invite flow through sign-in and sign-up; E2E journey 2 (invite part). **Slice 4b, built and verified on the emulators (2026-10-21, D-068):** the settings page (profile, units, stock, follow-up timing; managers only; per-section versions with silent rebase or a conflict choice; read-only disabled) and E2E journey 2 (settings part, banners, read-only and suspended).
   - The company time zone must be editable here: onboarding takes it from the device without asking (D-035, D-056), so settings is where a wrong zone gets fixed.
6. Audit log page (manager) with pagination. **Built and verified on the emulators (2026-10-21, D-069), not yet deployed:** `/c/activity/` ("Activity", managers only; employees get a notice and nothing is read); 25 entries at a time, newest first with the document-ID tie-break, **Load older entries** and **Refresh**, one-time reads, no filters; one sentence per action from allowlisted fields; invitee emails looked up from the invites, with fallback wording; malformed entries skipped and counted.
7. Scheduler `sweepTrials` (trial → `trial_expired`, display hint) and the first operator scripts in `scripts/operator/` (`extend-trial`, `suspend-company`: IAM-authenticated, dry-run by default on prod, audited in `operatorAuditLog` + company `auditLog`). There is no platform-admin claim, role, callable, or UI (D-024). **Built and verified on the emulators (2026-10-21, D-069); rolled out to `pilotbin-dev` and verified on 2026-10-21 (runbook §11, trials check all PASS):** hourly `sweepTrials` (:05 UTC, no retries, 2,000 per run; status, hint, one `system` audit entry and one `trial.expired` event per expiry); `pnpm operator extend-trial | suspend-company | unsuspend-company` (TypeScript in `functions/src/operator/`, bundled by tsup; dry run by default, typed confirmation, `pilotbin-dev` only, audited to `operatorAuditLog` and the company `auditLog`); the guarded trials cloud check (runbook §11).
8. Rules v2 for invites, usage, and settings. **Slice 3 (D-067):** invites readable by managers; `meta/usage` `get` by managers, other `meta` documents denied; settings live on the company document (members read it).
9. **Settings simplification (D-070), built and verified on the emulators (2026-10-22); rolled out to `pilotbin-dev` and migrated on 2026-10-22 (11 companies; runbook §12), and the shim removed:** no phone or address; no Units section (new companies get eight default units; the item form's "Other" grows the list); follow-up timing in whole days (1 / 1 / 5). A tolerant shared read kept old documents working until `pnpm operator migrate-company-settings` had run; both are now removed.

**Acceptance criteria**
- Role matrix enforced server-side; removed members lose access immediately; last-manager rule holds under concurrent attempts.
- A company past `trialEndsAt` is denied writes even if `sweepTrials` hasn't run; read-only banner appears; export class still allowed (stub until P8). **Write denial already met early (D-059):** the resolver and the wrapper and in-transaction checks; the banner remains.
- Audit entries appear for all actions listed in FR-AUD-01 implemented so far.

**Tests required:** resolver unit tests (full table; done early, D-059), contract test over the operation manifest (all modes), member/invite integration tests incl. races, rules tests for new paths, E2E journey 2.

---

## Phase 3 — Reference data and inventory items

**Goal:** managers can model their inventory; everyone can browse and search it.

**Status (2026-10-22):** Slice 1 of the approved order (D-072) implemented and verified locally: task 1 (schemas for categories, suppliers, locations, custom fields and items; quantity precision helpers; the name key), task 2 (uniqueness guards with `reserveUnique`, exercised through the test-only `probeNameClaim` until the Phase 3 callables use it), and rules v3 (members read the five new collections; `uniq` is server-only; no client writes). **Slice 2 (2026-10-22, D-073):** task 3 for categories, suppliers and locations (`createReferenceEntry`, `updateReferenceEntry`, `archiveReferenceEntry`, `restoreReferenceEntry`; idempotent create, 500 per kind, audit by field name only), and the reference-data part of task 6 (the Catalog page, managers only); the slice 1 probe is removed. **Slice 3 (2026-10-22, D-074):** custom fields (the task 3 callables `createCustomField`, `updateCustomField`, `archiveCustomField`, `restoreCustomField`; the shared custom-value rules for items; the Custom fields tab of the Catalog page). **Slice 4 (2026-10-22, D-075):** the item callables (task 3 items part and task 7): initial movement, `itemCount`, SKU guards, "Other" units, unit-change confirmation, `stockMovements` rules; back end only (the item screens are slice 6). **Slice 5 (2026-10-22, D-076):** task 5: the item list query shapes, 32 composite indexes with a guard test, prefix search, paging and the read-cost budget; the web page fetcher (used by slice 6). **UI foundation (D-078)** and **employees create items and categories (D-077)** done. **Slice 6a (2026-10-22, D-079):** the item list and an item's page (task 6, first part). **Slice 6b (2026-10-22, D-080):** the add and edit forms. Phase 3 tasks 1–3, 5 and 7, and task 6 apart from photos, are built; photos (task 4 and the photo part of task 6) come in slice 7. **Slice 7a built (2026-10-24, D-094):** item photos, back end: every member adds, replaces and removes a photo; `createUploadIntent`, `attachItemPhoto`, `removeItemPhoto`; Storage rules v1; the server's JPEG check and metadata stripping; race tests. **Slice 7b built (2026-10-24, D-094):** the photo UI: the item page's photo with Add, Replace and Remove for every member; thumbnails in the list; re-encoding in the browser with the orientation fallback; the photo on Add item, sent after the save. **Slice 7c built (2026-10-24, D-094):** `cloud-check-photos` and the rollout steps (runbook §15); retries reuse the upload session. **Rolled out to `pilotbin-dev` (2026-10-24, owner):** `cloud-check-photos` 10 of 10 `PASS`; upload, thumbnails and remove checked by hand in the cloud-dev app; the phone checks (runbook §15.6) still to do. **Slice 8 prepared (2026-10-22, D-081):** the rollout order in runbook §13 and the items cloud check (`cloud-check-items`); the rollout to `pilotbin-dev` comes before slice 7. Not deployed.

**Tasks**
1. Shared schemas: item, category, supplier, location, custom field; quantity precision helpers (first version); normalization (`nameLower`, `skuLower`).
2. Uniqueness guards (`uniq` docs) and transaction helpers.
3. Callables: CRUD/archive for categories, suppliers, locations, custom fields; `createItem`, `updateItem`, `archiveItem`, `restoreItem` (initial quantity ⇒ `initial` movement stub completed in P4 — **create the movement in this phase** to avoid items without history); `createUploadIntent` + `attachItemPhoto`.
4. Storage rules v1 (intent-based uploads) + the photo pipeline: the browser re-encodes to JPEG; the server checks the files and strips their metadata (D-072, D-094).
5. Indexes for item list/search/facets (DATABASE_SCHEMA §5).
6. UI: item list (search prefix, filters, sort, pagination), item detail/edit, create item, photo upload, reference-data management, custom fields UI. Empty states, loading, errors, mobile-first.
   - **Unit field (FR-INV-03a, D-049, D-070):** a dropdown of the company's units (new companies start with each, pair, box, pack, case, roll, kg and litre), with **"Other"** as the last option. This is the only way a company's list grows: the settings page no longer edits units. "Other" shows a text box plus a precision choice (default 0) and is never stored. The label is validated in the shared schema (trimmed, ≤ 40 characters, no control characters, unique ignoring case; a match with an existing unit uses that unit). `createItem`/`updateItem` add the new `{ label, precision }` to `settings.units` in the same transaction as the item write, refused at the 100-unit cap. Picking a unit pre-fills the item's precision from the unit's default. Custom labels go through export sanitization (FR-LIFE-05). Tests: schema tests including control characters; an integration test that the unit and the item are written atomically, and that a concurrent identical custom unit is added once; the cap boundary; an export test with a formula-like custom label.
7. Plan limit `maxItems` enforcement via `meta/usage`.

**Acceptance criteria**
- Items can be created/edited/archived with all fields in FR-INV-01; SKU unique case-insensitively; plan limits enforced at boundary.
- Search/filter/sort work with the documented facet strategy; read-cost budget for the list meets target.
- Photos are re-encoded in the browser and checked and stripped on the server (D-094); direct upload without intent is denied.
- Unit change guarded and audited (FR-INV-09).
- "Other" custom units work as FR-INV-03a describes, with the unit-list cap enforced at the boundary.

**Tests required:** schema/unit tests, integration battery per callable, race tests (SKU/name uniqueness, plan limit), storage rules tests, component/a11y tests, E2E journey 3 (items part).

**Closeout (2026-10-27).** Built and rolled out to `pilotbin-dev`. "Who" is who closes what is left: **owner** (by hand or in the cloud), **Claude** (a test or a doc), or the phase it is deferred to. Sizes: XS under an hour, S up to half a day. `cloud-check-items` lines are as of its 25-line version (runbook §13.5).

| # | Task or criterion | What proves it | Not proven, partial or deferred | Kind and size | Who |
|---|---|---|---|---|---|
| 1 | Shared schemas; quantity precision; `nameLower`, `skuLower` | Registry fixtures and strict-schema tests (`documents.test.ts`, `inventory/*.test.ts`); the name key's tests | — | — | — |
| 2 | Uniqueness guards (`uniq`), transaction helpers | Emulator `uniqueness-guards.test.ts` (races on names and SKUs); `items.test.ts` (SKU guard kept and recreated on restore); cloud line 3 | — | — | — |
| 3 | Callables: reference data, custom fields, items; photos' upload intent and attach | Emulator `reference-data.test.ts`, `custom-fields.test.ts`, `items.test.ts`, `photos.test.ts`; tenant-isolation and entitlement-contract suites; cloud lines 2, 3, 6, 12–14; `cloud-check-photos` 10 of 10 | — | — | — |
| 4 | Storage rules v1; the photo pipeline (D-094) | `storage-rules.test.ts`; emulator `photos.test.ts` (JPEG check, metadata stripped, race); web re-encode tests; E2E `journey-5-photos`; `cloud-check-photos` (App Check on Storage, tokened URL); by hand §15.6 | §15.6's Android HEIC step skipped (no Android phone) | By hand, XS | Owner |
| 5 | Item list indexes (DATABASE_SCHEMA §5) | 32 item indexes derived from 48 shapes, checked both ways (`item-list.test.ts`); rules `item-list-queries.test.ts`; cloud lines 4–5 under the real indexes; 49 READY | The list's read cost is modelled in the shared budget test, not measured in billing | Optional, XS | Owner |
| 6 | UI: list, item page, add and edit, photos, Catalog, custom fields, units | Component and axe tests (`items-view`, `item-detail-view`, `item-form`, `reference-list`, `item-photo` …); E2E `journey-3-*`, `journey-5-photos`, `journey-7-duplicate`; by hand §13.6, §15.6–§21 | — | — | — |
| 7 | `maxItems` via `meta/usage` | Emulator `plan-limits.test.ts`, `items.test.ts` (itemCount on create, archive and restore); cloud lines 7–8 (the race at the limit, the count) | — | — | — |
| A1 | All FR-INV-01 fields; SKU unique ignoring case; plan limits at the boundary | `items.test.ts`; `uniqueness-guards.test.ts`; `plan-limits.test.ts`; cloud lines 2, 3, 7 | — | — | — |
| A2 | Search, filter and sort with the facet strategy; read budget | `item-list.test.ts` (shapes, prefix search, paging); cloud lines 4–5 | The read budget as billed (see 5) | Optional, XS | Owner |
| A3 | Photos re-encoded in the browser, checked and stripped on the server; no upload without an intent | `photos.test.ts`; `storage-rules.test.ts`; `cloud-check-photos` | Android HEIC (see 4) | By hand, XS | Owner |
| A4 | Unit change guarded and audited (FR-INV-09) | `items.test.ts` ("unit change over the wire"); E2E `journey-3-catalog` | — | — | — |
| A5 | "Other" units with the 100-unit cap (FR-INV-03a) | Shared unit schema tests; `items.test.ts` (atomic with the item, audited, the cap) | Export sanitisation of custom labels (FR-LIFE-05): exports aren't built | Deferred, exports phase | Phase of exports |

---

## Phase 4 — Stock adjustments, movement history, low-stock

**Goal:** trustworthy quantities with full history and correct low-stock detection.

**Status (2026-10-22):** design approved (D-083). **4a built:** the shared stock rules, `adjustStock`, the low-stock event, the History indexes, and the concurrency suite. **4b built (D-084):** the item page's Used, Add stock and Set counted quantity. **4c built (D-085):** an item's History. Not deployed. **The owner's two changes (D-086, D-087):** one Update button, and a note on movements. **Rolled out to `pilotbin-dev` (2026-10-23, owner):** 38 indexes READY, 26 functions, the items cloud check 12 of 12, before and again after the Update/note/History functions were deployed (between the two, the old `adjustStock` refused the check's note: `INVALID_INPUT` on the stock line); the Update dialog, the note and History checked by hand. **4d part 1 built (D-091):** `correctMovement` and History's Correct action. **4d part 2 built (D-092):** the daily `integrityCheck` job. **4d rolled out to `pilotbin-dev` (2026-10-23, owner, runbook §14):** 39 indexes READY, 28 functions, the `integrityCheck` scheduler job ENABLED (`15 3 * * *` UTC), the items cloud check 14 of 14 (corrections and one forced integrity run included); the by-hand Correct check not reported yet; the integrity alerts not set up (production checklist, runbook §10). **Closed out (2026-10-23, below).** The "please confirm quantity" spec is recorded as D-093 (not built). **Next:** photos (Phase 3 slice 7), design note first.

**Owner slices after Phase 4, rolled out to `pilotbin-dev` (2026-10-25, owner):** members for managers only (D-096); the order link (D-097); Duplicate (D-098); the item page redesign (D-099); organised History (D-100); Usage (D-101). `cloud-check-items` 18 of 18 after D-097 (runbook §17); the by-hand checks of runbook §15.6 (all but the Android HEIC step, still open) and §16.3–§21.4 done and passing. **Dropped (D-102):** the planned "Leave company" slice: employees don't leave by themselves; managers remove members. **Built after that, and rolled out to `pilotbin-dev` (2026-10-26, owner):** the suspended screen without Leave and `leaveCompany` refusing employees (D-102; functions deploy, runbook §22); Copy link without the Clipboard API (D-103); the verify-in-another-browser messaging (D-104); a custom Auth sender domain on the production checklist (runbook §10); the header and account menu (D-105); only managers create more companies (D-106; functions deploy, runbook §23); the check-email page noticing verification itself (D-108; runbook §24). **Decided, not built:** no "invitations waiting for you" (D-107). **By-hand checks:** all of the earlier sections' (runbook §15.6 to §21) done (owner, 2026-10-26), except §15.6's Android HEIC step, skipped (no Android phone). `cloud-check-items` 22 of 22; the by-hand checks of runbook §22.3, §23.4 and §24.1 done and passing (owner). **D-093, slice by slice (design approved, D-109):** slice 1 (schemas, rules, the `confirmRequests` index, 47 READY, and the `items.confirmRequestId` exemption) rolled out (owner, 2026-10-26, runbook §25). Slice 2 (the send and cancel callables, the answer and archive hooks, and the broken-request follow-up) rolled out (owner, 2026-10-26, runbook §26): `cloud-check-items` 23 of 23. Slice 3 (the manager's screens) built (runbook §27, by-hand checks open). **Changed before slice 4 (owner, D-110, D-111):** at most 100 open requests, counted by `count()` in the send transaction; a request goes to everyone or to 1–20 chosen people, and members see only theirs; Ask to confirm on each Items row. Slice 2a (the audience's data: schemas, rules, two indexes, 49) rolled out (owner, 2026-10-27, runbook §28): the probe all OK, 49 READY, `cloud-check-items` 23 of 23. Slice 2b (the server: the audience checked and stored, 100 open by `count()`, audit and event) rolled out (owner, 2026-10-27, runbook §29): the open dev requests cancelled, `cloud-check-items` 24 of 24. Slice 3b (the manager's screens) pushed and green, `cloud-check-items` 24 of 24 (owner, 2026-10-27). Slice 4 (the members' screens) pushed and green (owner, 2026-10-27). Slice 5 (Usage's "of which counted", and `cloud-check-items` line 23 of 25) rolled out (owner, 2026-10-27, runbook §32): `cloud-check-items` 25 of 25. **D-093 is built and rolled out to `pilotbin-dev`** (2026-10-27): slices 1 `f27f016`/`cbf25b3`, 2 `fe13b4b`/`5c78564`/`92ef2e5`, 3 `f07a602`, 2a `8303212`, 2b `a6c2a9e`, 3b `6d79190`, 4 `7fb76b0`, 5 `95b754e`; what was not measured is in D-111. The items check then names what a failed cleanup left, and lists or sweeps earlier runs' leftovers (D-113). By-hand checks of runbook §30.1, §31.2 and §32.3 done (owner, 2026-10-27). **Polish (D-114), web only, built (runbook §34):** order links without `https://`, a neutral focus ring, Show password, one status on the item page, "± Update". **Custom fields on some items (D-115), functions and web, built (runbook §35; functions first, then the web app):** `appliesTo` (`all` or `some`, absent = all), required only with `all`, the fields under Description on the item forms with a managers-only Add custom field, "—" for an empty field on the item page; `cloud-check-items` 26 lines.

**Tasks**
1. Shared: final quantity math (integer-scaled), low-stock rule.
2. `adjustStock` (delta/set modes, idempotency, negative-stock rule; the role matrix applies, and there is no separate "employee policy", D-071), `correctMovement`.
3. The low-stock event: `item.low_stock` only, written in the `adjustStock` transaction itself, on the step from not low to low (deterministic ID per movement). No trigger, and no separate `item.out_of_stock` (D-083).
4. `integrityCheck` job (D-092: quantity vs the sum of its movements, with a second look; reports drift to logs/alerts, repairs nothing).
5. UI: quick adjust (sheet/dialog optimized for phones), set-count flow, item history tab with pagination, low-stock badges/filter.
6. Rules/indexes for `stockMovements`, `events` (server-only).

**Acceptance criteria**
- Every quantity change has exactly one movement with all required fields; no update/delete path exists (rules + code scan).
- Concurrency suite (TEST_STRATEGY §6) passes; double-submits are idempotent.
- Low-stock events fire once per transition.

**Tests required:** unit (math/properties), integration battery, **concurrency tests**, rules tests, component tests, E2E journey 3 (stock part).

**Closeout (2026-10-23, reviewed by the owner).** Built, rolled out to `pilotbin-dev` and proven there; no real security or correctness hole found. Sizes: XS under an hour, S up to half a day.

"Who" and the cloud line numbers as in the Phase 3 closeout above (updated 2026-10-27).

| # | Task or criterion | What proves it | Not proven, partial or deferred | Kind and size | Who |
|---|---|---|---|---|---|
| 1 | Quantity math, low-stock rule | `precision.test.ts`; shared `stock.test.ts` (1,000 small changes land exactly; low only on the step to low) | No randomised property tests; the 1,000-step loop stands in | Optional, XS | Claude |
| 2 | `adjustStock` | Unit `stock.test.ts`, `adjust-stock.test.ts`; emulator `stock.test.ts`, `confirm-requests.test.ts` (answers mixed in); cloud line 15 | — | — | — |
| 2b | `correctMovement` (D-091) | Unit `correction.test.ts`; emulator `stock.test.ts`, including two managers correcting one movement at once (exactly one wins, the other `ALREADY_CORRECTED`), added after the closeout; `correct-movement.test.ts`, `item-history.test.tsx`; E2E `journey-4-stock`; cloud line 16 | — (the by-hand Correct check, runbook §14.4, done and passed, owner, 2026-10-27) | — | — |
| 3 | Low-stock event | Unit (staying low, retries, re-crossing); emulator crossing race; cloud line 15 | No consumer until the Phase 9 dispatcher (skips events older than 24 h, D-069) | Deferred, Phase 9 | Phase 9 |
| 4 | `integrityCheck` (D-092) | Unit, rotation and emulator tests; 11 mutants caught; cloud line 24 (one forced run each time the check runs) | No scheduled 03:15 run checked in the logs; neither alert set up (runbook §33); the missed-run alert as specified can't be built (a 23.5-hour absence limit, §33.4): decided, twice-daily runs with a 23.5-hour alert, deferred to Phase 10, and a weekly hand-check on `pilotbin-dev` until then; scale and read cost unmeasured | Unrecorded, XS; drift alert, XS; missed-run alert and scale, Deferred, Phase 10 | Owner (the 03:15 check, the drift alert, the weekly hand-check); Phase 10 (missed-run alert, scale) |
| 5 | UI: Update dialog, History with paging, low-stock badge and filter | `stock-actions.test.tsx`, `item-history.test.tsx`, `history-pager.test.ts`, `describe-movement.test.ts`; E2E `journey-4-stock`, `journey-13-member-confirm`; screenshots; by hand §16.3–§21.4 and §30–§32 | §13.6 by hand reported only for Update, the note and History | By hand, XS | Owner |
| 6 | Rules and indexes | Registry-driven `firestore-rules.test.ts` (members read movements, no client writes, `events` denied); coverage gate; R-06 guard; index guard tests; cloud line 6; 49 READY | The rules' billed read cost (D-060; and the request item's request read, D-111) | Optional, XS | Owner |
| A1 | One movement per change, all fields | Strict schemas; emulator chain checks; cloud lines 6, 15 | — | — | — |
| A2 | No update or delete path (rules and code scan) | Rules tests; cloud line 6; the code scan `movement-writes.test.ts` (only the movement repo creates movements; nothing updates or deletes one), added after the closeout | — | — | — |
| A3 | Concurrency suite (TEST_STRATEGY §6) | Items 1–4 and the double tap, emulator (10 racers, D-083; TEST_STRATEGY says 10 since the closeout); cloud line 15; confirm-request races (six managers at the cap, answers and sends at once, D-110) | Items 5, 6 and 10–12 belong to Phases 6–7; 7 and 8 are proven in Phases 2–3; 9 runs over the race item in cloud line 24 | Deferred, Phases 6–7 | Phases 6–7 |
| A4 | Idempotent double submits | Unit and emulator retries; E2E double tap; correction retries (unit, cloud line 16); Confirm's double tap (D-111) | — | — | — |
| A5 | History for managers and employees | E2E `journey-4-stock`, `journey-13-member-confirm`; rules (audit log managers only); by hand on dev | — | — | — |
| A6 | E2E journey 3, stock part | `journey-4-stock.e2e.test.ts` | — | — | — |

**Open after Phase 4, with who closes each (updated 2026-10-27):**
- **The integrity alerts and the scheduled run** (runbook §33): the drift alert and checking a 03:15 run, owner; the missed-run alert can't be built as written (§33.4): **decided** (owner, 2026-10-27): twice-daily runs with an alert after 23.5 hours without a healthy run, in Phase 10; until then the weekly hand-check on `pilotbin-dev`.
- ~~**The 9-character sign-up refusal** (Terminal check, runbook §10)~~ done and passed (owner, 2026-10-27).
- ~~**The 9-character new password on a reset** (Firebase's hosted page, runbook §10)~~ done and passed (owner, 2026-10-27).
- ~~**The App Engine answer**~~ confirmed (owner, 2026-10-27): the deploy never asked for an App Engine app; §11's record stands.
- ~~**The stray project `pilotbin`**~~ closed (owner, 2026-10-27): a bare, unused project, kept; production was later set up in `pilotbin-prod` instead, and `pilotbin` stays unused. A duplicate reCAPTCHA key named like the dev key was found in it; the app never used it (`apps/web/.env.cloud.local` and App Check use `pilotbin-dev`'s key). The stray key was deleted and billing unlinked on 2026-10-27. What production needs from it is on the pre-launch list below.
- ~~**The by-hand Correct check** (runbook §14.4)~~ done and passed (owner, 2026-10-27).
- **Android HEIC** (§15.6): skipped, no Android phone. Owner, XS, before launch.
- ~~Storage App Check, not isolated from the deny-all rules~~ closed 2026-10-24 by `cloud-check-photos` (control runs on an upload and a direct read).
- **The rules' billed read cost** (D-060, and since D-111 a request item's read of its request): owner, XS (the checklist item above).
- **Not measured for D-093** (D-111): `count()` locking in production; the banner's freshness. Owner, when real use shows it.

**What later phases depend on:**
- photos: D-072's client-side re-encode with no new dependency;
- "please confirm quantity": D-087's recorded mode;
- Phase 6: U-016;
- Phase 9: the 24-hour event age;
- Phase 10: alerts, the integrity job's scale, App Check, the password policy;
- still open: U-005 and U-008.

---

## Phase 5 — Dashboard and summaries

**Tasks:** dashboard route with `count()` aggregations (active, low, out-of-stock, pending low-stock reports (0 until P6), Ordered/overdue items (0 until P6)), low-stock list with quick actions, recent activity; read-budget instrumentation.
**Acceptance:** numbers match fixtures; page within read-cost budget; responsive/accessible.
**Tests:** integration for queries/rules (aggregations allowed to members), component tests, E2E.

**Status (2026-10-27):** **Slice 1 built (D-116), not deployed:** the dashboard's count cards (active, low-stock, out-of-stock items; `count()` over each Items list's filter, linking to it), the Items list's Out of stock filter, the Inventory checks cards (items to confirm for every member; open requests with the soonest due date for managers), the read budget (DATABASE_SCHEMA §7.1, held by a test) and the reads per page load for every screen (§7.2). **Deviation:** the pending-report and Ordered/overdue cards wait for Phase 6, which brings their data; no "Ask to confirm" shortcut (the sheet has no whole-company scope). Rollout: runbook §36 (the web app only). **Slice 2 built (D-117), not deployed:** Home first and the landing page for every role (More on phones for a manager's Members and Settings), the low-stock list with ± Update, recent activity; the read budget updated. Rollout: runbook §37 (the web app only). **Slice 3 built (D-118), not deployed:** a vibrant dashboard (each box its accent, the stock cards small squares in one row, heading icons, coloured chips, "Inventory check requests"), the header's bell (items to confirm; open requests for managers; the shell reads the counts once per page), coloured navigation (each section its hue; the current page bold, filled and with an edge bar). Rollout: runbook §38 (the web app only). **Items polish 2 (D-119), not deployed:** Delete item (archive) in the row menu for managers, unset details hidden on the item page, Add item with a photo tile first, removable fields remembered per device, red asterisks for required fields, no Decimals on a new item, the "+ / −" Update icon, Add item on the dashboard. Rollout: runbook §39 (the web app only). **Phase 5 complete (2026-10-28).**

---

## Phase 6 — Low-stock reports, ordering, and receiving

**Goal:** the owner's flow end to end: any member reports low stock → manager marks **Ordered** with an **arrival estimate** visible to everyone → any member can send a throttled **Follow-up** while pending (D-125) → any member records items received and quantity updates. Design: `docs/design/phase-6-restock.md` (approved, D-125), in four slices.

**Tasks**
1. Shared (pure, table-tested): request status machine, follow-up throttle rule, `procurement` derivation, overdue rule.
2. Callables (ARCHITECTURE §6.4/§12): `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest`, `rejectPurchaseRequest`, `markOrdered` (one or many requests; arrival estimate **required**; order grouping when several), `updateExpectedArrival`, `receiveItem` (any member; partial or complete). Each runs in a transaction updating the request, `items.procurement` (also the one-open-request guard, D-125), request history, and (for receiving) the stock movement.
3. Events and in-app notifications: `request.created` and `request.follow_up` → managers; `request.ordered`, `request.eta_changed`, `request.received`, `request.rejected` → reporter (events in Phase 6; notifications in Phase 9). No overdue job in Phase 6 (D-125): `order.overdue` is reserved for Phase 9.
4. UI: "Report low stock" on item and dashboard; item badges "Reported" / "Ordered · arrives <date>" / "Overdue" for all users; request queue for managers with multi-select "Mark as Ordered" (arrival-estimate picker, optional supplier/quantity); Follow-up button disabled until allowed (shows when it becomes available); "Receive" flow (quantity, "order complete?"); prompt "Mark order as received?" when a member increases an Ordered item's quantity.
5. Rules/indexes: requests, history, and orders readable by all members; all client writes denied; indexes per DATABASE_SCHEMA §5.

**Acceptance criteria**
- Statuses and transitions follow FR-LOW-02/03 and FR-PUR-01..07; invalid transitions are rejected.
- After **Mark as Ordered**, every member sees "Ordered" and the arrival estimate on the item, list, and dashboard; read-only companies cannot do any of these actions.
- Follow-up: refused before the waiting period (shared by the report: anyone's follow-up restarts it, D-125), for non-pending requests, and beyond the company's maximum; any active member's succeeds otherwise and writes one event for managers.
- Receiving updates quantity via a `delivery` movement attributed to the user; complete clears the Ordered status; partial keeps it with quantity received so far.
- Only one open request per item, even under concurrent reports.
- Employees cannot order, reject, or edit estimates.

**Tests required:** integration batteries; state-machine tests (all valid/invalid transitions); follow-up throttling with an injected clock; concurrency (parallel reports for one item, parallel receives, receive vs adjust, double `markOrdered`); rules tests; E2E journey 4.

**Status:** design approved (D-125). **Slice 4 built (manager and receiving screens, web only), not deployed (D-128):** Items → Restock with Reported, On order and Closed (counts on the first two), select mode and Mark as ordered (1–50; two or more make one order), Don't order, Change arrival date, Cancel order, Receive delivery (partial, complete, the 20th, a close at 0), the Update dialog's "Is this the order arriving?" (nothing preselected), the item page's Restock card actions, Archive off on order, History's delivery line, Activity's Restock sentences, the bell lines to their tabs; rollout runbook §47. **Slices 1 and 2 deployed (owner).** **Slice 3 built (report screens, web only), approved (D-126):** the Report low stock sheet from the item page, the Items rows' "⋯" and the dashboard's low-stock list; the item page's Restock card; badges (and same-size chips on the dashboard's low-stock rows; no dashboard Restock section, owner); the managers' bell lines; read-only wording; the follow-up setting's label; rollout runbook §45. **Slice 2 built (ordering and receiving on the server), not deployed:** `markOrdered` (one, several as an order group, or an item nobody reported), `updateExpectedArrival` (≤ 10), `receiveItem` (delivery movement, partial, complete, ≤ 20, `expectedQuantity`), cancelling an order, deliveries not correctable; rollout runbook §44. **Slice 1 deployed (2026-10-29, restock check 11 of 11):** the shared schemas and rules, the rules and 3 indexes, `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest` (pending), `rejectPurchaseRequest`, the archive split, the seven rate-limit keys, `cloud-check-restock`; rollout runbook §43.

---


## Phase 7 — Excel/CSV import

**Status:** design approved (D-133, amended by D-136: Unit cost in, "Order up to" out). **Slice 1 built (D-140), not deployed (shared only, nothing to deploy):** the shared foundations of task 1 (row normalization, classification and diffs, number/date/yes-no parsing in both decimal styles, header detection, synonyms, `suggestMapping`, template signatures, the problem report with formula neutralization, the import codes and words). **Slice 2 built (D-142), not deployed (nothing calls it yet):** the readers (ZIP inspection, the xlsx reader, the CSV reader, the budgets) on yauzl 3.4.0, sax 1.6.1 and papaparse 5.7.0, bundled into `lib/`; the hostile fixture suite generated at test time. **Slice 3 built (D-143), not deployed (owner rollout: CLOUD_DEV_RUNBOOK §55):** upload and parse on the server: `createImportJob`, `startParse`, `cancelImport`, the import lock, the `import_source` intent, the Storage rule for `importFiles/` and the Firestore read rules for jobs, their rows and templates, four rate-limit keys, the 12 refusal codes thrown and mapped on the web, `cloud-check-imports`. **Slice 4 built (D-144), not deployed (owner rollout: CLOUD_DEV_RUNBOOK §56):** the preview and saved mappings on the server: `runPreview` (row documents by outcome with `baseVersion` and `baseQuantity`, nothing written to items), the bounded problem report and `downloadImportReport`, `saveImportTemplate` and `deleteImportTemplate`; no rules, index or config change; `cloud-check-imports` gains the preview and mappings lines. **Slice 5 built (D-153), not deployed:** the commit on the server: `commitImport`, `resumeImport`, the private `importChunk` Cloud Tasks function (new references first, one transaction per row document, Changed meanwhile, the quantity modes, costs, pause and resume, cancel during a commit, one `import.completed` event and audit); owner steps in CLOUD_DEV_RUNBOOK §62 (the Cloud Tasks API first). Rolled out to `pilotbin-dev` (owner, 2026-11-04): the dev cloud check passed. **Slice 6 design approved (D-159), built in two commits. 6a built, not deployed (the web, and the duplicate problem's key and value from the shared classifier):** Items → Import, Past imports, and one import's page from File to Preview (sheet, columns with saved mappings, options with no preselected quantity mode or decimal answer, the preview's pages and problem report). **6b built, not deployed (owner steps: CLOUD_DEV_RUNBOOK §63):** the confirm sheet, progress, Stop and Resume, the result, Activity and History sentences for imports, and the server's `result` on the job, the report-download fix and `import.resumed`.

**Tasks**
1. Shared import helpers (header detection, mapping heuristics, normalization, row schema) with fixtures.
2. Upload intents for `import_source`; `createImportJob`, `startParse` (ZIP pre-inspection, limits, exceljs/CSV parsing, no formula evaluation).
3. Mapping UI (worksheet, header row, column mapping, options, quantity mode with plain-language explanations); templates (`saveImportTemplate`).
4. `runPreview` (classification, diffs, base versions, error report CSV), preview UI with pagination and filters.
5. `commitImport` via Cloud Tasks chunks with checkpoints, deterministic movement IDs, conflict detection, aggregated usage updates, one summary event.
6. Import history, error report download via signed URL (audited).
7. Plan limits (file size, rows) and entitlement.

**Acceptance criteria**
- All fixture files behave per TEST_STRATEGY §7; hostile files rejected safely within budgets.
- Default quantity mode is `set`; `add` only when explicitly selected; nothing writes before confirmation.
- Interrupted commits resume without duplicates; concurrent edits become conflicts.
- Exactly one post-import shortage summary; no per-item alerts.

**Tests required:** full import suite, concurrency (§6.6), rules/storage tests, E2E journey 5, performance run (5,000 rows) recorded.

---

## Phase 8 — Export, lifecycle, trial-expiry experience

**Ahead of the phase (D-120):** deactivating and reactivating a company. **Slice A built (server), not deployed:** the company status, the resolver, the two callables, the mirrors, audit and event, `cloud-check-lifecycle`; rollout runbook §40. Deployed (2026-10-28): the lifecycle check 8 of 8. **Slice B built (web), not deployed:** the reason-aware read-only wording, Deactivate and Reactivate, the company list and "Show deactivated companies (N)", the employee notice, the bell hidden; rollout runbook §42.

**Export built (D-173), not deployed:** `exportData` (items, and stock history when asked, as `.xlsx`, managers only, nothing stored), the Export dialog, journey 29, `cloud-check-exports`; rollout RELEASE_RUNBOOK §11. CSV and the other lists (suppliers, categories, locations, requests, orders) are not built.

**Tasks:** ~~`requestExport`/`buildExport` (CSV/XLSX, formula-safe; managers only), signed URLs, retention cleanup~~ (replaced by D-173); read-only UX polish for expired trials; **company deletion** (re-auth + typed confirmation + final export offer + cancellable grace, default 7 days) and `processCompanyDeletion` (removes all company data, files, and membership mirrors; leaves a PII-free tombstone); `deleteMyAccount`; finalize operator scripts (`extend-trial`, `suspend-company`/`unsuspend-company`, `update-plan`) with dry-run and audit; `sweepTrials` reminders (T-7/T-3/T-1 in-app events).
**Acceptance:** export works for managers in `read_only` (employees denied); data remains after expiry; deletion grace/cancel flows work and deletion is complete, **including the company's photo files in Storage** (`companies/{cid}/items/…/photos/…` and `staging/{cid}/…`, D-094), not only its documents; a deletion request returns the creator's company slot at once, and a restore without a free slot is refused with `COMPANY_LIMIT_REACHED` (D-057); operator-script actions are audited in both logs and no client path can reach them.
**Company slot and restore (D-057; rules decided 2026-10-20):**
- The deletion **request** lowers the creator's (`createdBy`) `companiesCreatedCount` by 1, in the same transaction that sets `deletion_pending`. Never below 0; skipped if the creator's account is gone.
- **Restore** during grace re-takes the creator's slot in its transaction. Without a free slot it is refused with `COMPANY_LIMIT_REACHED` and the company stays pending.
- Trial claims are never touched, so a deleted company gives back its slot but not its trial.

**Tests:** lifecycle integration tests (incl. complete deletion and tombstone), operator-script tests against the emulator, E2E journey 6. **Slot tests (D-057), with `maxCompaniesPerUser: 1` seeded:**
- delete → create succeeds immediately, and the new company gets the repeat trial;
- the counter goes 1 → 0 → 1;
- a manager who is not the creator requests deletion: the creator's counter goes down, the requester's does not;
- a repeated or concurrent deletion request lowers the counter once;
- the counter never goes below 0, and a deleted creator account is skipped;
- restore with a free slot succeeds and takes it;
- restore without a free slot gets `COMPANY_LIMIT_REACHED`, the company stays pending and nothing else changes;
- requesting deletion of the other company frees the slot, and the restore then succeeds;
- the final purge does not change the counter again;
- trial claims are unchanged by delete, restore and purge.

Mutation checks:
- release at purge instead of request;
- decrement the requester instead of the creator;
- no floor at 0;
- restore without a slot check;
- double release on a repeated request;
- deletion touching claims.

---

## Phase 9 — In-app notifications

**Tasks:** dispatcher function (event → recipients via defaults/preferences → `notifications` + `deliveries` for `in_app`), notification inbox UI (read/unread, deep links), preference schema/callable with minimal UI (company defaults for managers), dedupe keys, retention job.
**Acceptance:** duplicate trigger runs produce one notification; import produces a single summary; users see only their notifications; preferences stored for future channels.
**Tests:** integration (fan-out, dedupe, retries), rules tests, component/E2E.

---

## Phase 10 — Hardening and private beta

**Tasks:** enforce App Check; full CSP/security headers audit; rate-limit tuning; error reporting/monitoring/alerts/budgets, including `integrityCheck` running twice a day with an alert after 23.5 hours without a healthy run (owner, 2026-10-27; runbook §33.4); backup (PITR + scheduled) and **restore drill**; performance and read-cost review; accessibility audit incl. manual screen-reader pass; load/stress runs; staging smoke automation; privacy policy/terms drafts (U-005); runbooks; onboarding emails minimal (manual) ; feature flags; manual trial-extension procedure (U-002); dependency audit.
**Acceptance criteria:** all test suites green in CI; restore drill documented; monitoring/alerts live; no critical/high findings open; beta customers can use the product within trial limits.

**Pre-launch checklist** (each item verified, not assumed):
- [ ] Real per-uid/per-company rate limits live in the callable wrapper — the Phase 1 stub is gone (D-037, D-066). Limit values reviewed against real traffic.
- [ ] Firestore TTL policies on `rateLimits.expiresAt`, `siteContactMessages.deleteAt` and `siteBookingRequests.deleteAt` (D-203) are **ACTIVE** in every cloud project (D-066, D-164; RELEASE_RUNBOOK §7.0 step 4). `firestore.indexes.json` declares both, so a `firestore:indexes` deploy turns them on; check them after every indexes deploy.
- [ ] The member and invite composite indexes (`members (status, role)`, `invites (email, status)`, `invites (status, expiresAt)`) are built in every cloud project, and parallel demotions were checked there (D-067, runbook §9).
- [ ] The UI handles `RECENT_SIGN_IN_REQUIRED` by re-authenticating and force-refreshing the ID token before retrying (D-067 amendment e).
- [ ] **The closed beta (D-169):** `featureFlags.companyCreation` is `false` (a boolean) in `pilotbin-prod` and `true` in `pilotbin-dev`, set by hand before the functions that read it are deployed (RELEASE_RUNBOOK §9.1). Each beta customer is added with `pnpm beta-access` (§9.2). Set it to `true` only for the public launch, after billing (Phase 11).
- [ ] A dedicated support address (not a personal inbox) is set as `NEXT_PUBLIC_SUPPORT_EMAIL` in every cloud build, so the trial banner and blocked screen show "Contact us to extend" (D-068). Verify the line appears on a blocked company.
- [ ] Operator scripts run as the impersonated `pilotbin-operator` service account (only `roles/datastore.user`; you hold `roles/iam.serviceAccountTokenCreator` on it), not a personal account, and production is added to `OPERATOR_PROJECTS` by a deliberate change (D-069 decision 6).
- [ ] Cloud Scheduler API enabled and the `sweepTrials` job present in every cloud project (`5 * * * *`, UTC, ENABLED), with the `billing (status, trialEndsAt)` collection-group index built (D-069, runbook §11).
- [x] The follow-up/phone migration shim is removed (2026-10-22, after `pilotbin-dev` was migrated: 11 companies converted, then "Nothing to migrate."): the tolerant read in `companyDocSchema` (`upgradeLegacyCompany`) and `pnpm operator migrate-company-settings` are deleted, after `pilotbin-dev` is migrated and no stored company has old fields (D-070, runbook §12).
- [ ] App Check enforced on callables, Firestore, and Storage in every cloud project (D-039). Firestore and Storage enforcement is **off by default** and must be switched on by hand in each project's console, then verified by a request; Authentication enforcement (preview) is on Monitoring and needs a decision (CLOUD_DEV_RUNBOOK §10).
- [ ] Custom email action route (`/verify-email`, password reset) on the custom domain replaces Firebase's default action page (D-041).
- [ ] Security headers allow item photos (D-094): `img-src` `https://firebasestorage.googleapis.com` and `blob:`, `connect-src` `https://firebasestorage.googleapis.com`; checked with no CSP violation while adding, replacing and removing a photo (runbook §10).
- [ ] No test-only entry point (probe callable) in any deployed bundle (D-032).
- [ ] No App Check debug token in any build or hosting environment. **Production's** App Check debug-token list is always empty. **`pilotbin-dev`'s** is empty except while a cloud check runs, and is cleaned up straight afterwards, because `pilotbin-dev` is also staging, a public site (D-095, D-149, runbook §10).
- [ ] The long-lived cloud-dev App Check debug token (D-095) is deleted from `pilotbin-dev` (App Check → Apps → the web app → Manage debug tokens) and from `apps/web/.env.cloud.local`: phone tests now use staging (`https://staging.pilotbin.com`) with the real reCAPTCHA key (D-149).
- [ ] Restore drills (backup, export or point-in-time recovery) run in a scratch project made for the drill, never in `pilotbin-dev`: it holds staging's data (D-149).
- [ ] Test import.completed double-finish against the emulator (D-153 surviving mutation).
- [ ] `deploy-web.yml` builds with `scripts/build-web.mjs` instead of its own `NEXT_PUBLIC_*` list, so CI builds from `firebase/web-apps.json` like a release by hand; its `staging` environment builds `pilotbin-dev`'s entry (staging is `pilotbin-dev` since D-149; D-147, RELEASE_RUNBOOK §1).
- [ ] 53 composite indexes `READY` (49 when written; 53 since D-137) and the `items.confirmRequestId` exemption in every cloud project; confirm requests' rules and indexes deployed before their functions (D-093, D-111, runbook §10).
- [ ] The `integrityCheck` drift alert set up (runbook §33.3); the missed-run alert built as decided (Phase 10: `integrityCheck` twice a day, an alert after 23.5 hours without a healthy run, §33.4).
- [x] ~~The production project `pilotbin`~~: production is `pilotbin-prod`, with its own reCAPTCHA Enterprise key and web config (D-147). The bare project `pilotbin` was never used: nothing points at it and nothing is deployed to it (runbook §10).
- [ ] Firebase Auth password policy in every cloud project: **Require enforcement**, minimum length **10** (equal to `PASSWORD_MIN_LENGTH`; change both together). Verify that a 9-character sign-up is refused with `auth/password-does-not-meet-requirements` (runbook §10).
- [ ] Trial-claim retention: a scheduled cleanup deletes `trialClaims` 3 years after `lastClaimedAt` (D-057).
- [ ] Privacy policy describes trial claims: purpose, keyed hashing, kept after account deletion, 3-year retention, Canada (U-005, D-057).
- [ ] `TRIAL_CLAIM_HMAC_KEY` set in Secret Manager in every cloud project, never the emulator key (D-057).

---

## Phase 11 — Stripe Billing (required before public launch)
Design in ARCHITECTURE §7.4. Tasks: Stripe products/prices from `plans`; `createCheckoutSession`/`createPortalSession`; `stripeWebhook` (signature verification, idempotent `billingEvents`, ordering); grace period handling; invoice/receipt links via Portal; billing UI; reconciliation job; dunning emails (with P12 or Stripe emails); Stripe test-mode E2E.
**Acceptance:** all entitlement scenarios (TEST_STRATEGY §8) pass with real Stripe test events/CLI fixtures; clients cannot alter billing state; manual overrides audited.

## Phase 12 — Email, push, SMS delivery
Provider selection (U-011); the event dispatcher must skip events older than 24 hours (`EVENT_MAX_AGE_HOURS`, D-069), since `sweepTrials` writes `trial.expired` events from Phase 2 on; trial-ending reminders (T-7/T-3/T-1, deferred by D-069); email templates + adapter; device registration; push via FCM/APNs (needs P13 for native tokens); SMS adapter with consent/opt-out; retry/backoff/failure handling; delivery dashboards; per-channel caps; preference UI for channels/alert types.

## Phase 13 — Capacitor packaging
Package the existing static export (`apps/web/out`, D-042), Capacitor iOS/Android projects, native auth flows (Google), App Check native providers, push token registration, deep links, store assets/privacy forms, release pipeline.

## Phase 14 — AI-assisted import (optional)
Server-side proposal of mapping for unfamiliar layouts; user must confirm; feature-flagged, plan-gated, provider-agnostic, no mandatory dependency; PII/data-processing review (U-005).

---

## Appendix A — Definition of Done (per slice)
- [ ] Docs updated (spec/schema/security/decisions as applicable)
- [ ] Shared schemas + types updated
- [ ] Rules + rules tests (or "no rules change" noted)
- [ ] Indexes updated and reviewed
- [ ] Callables/triggers with entitlement class + audit + idempotency
- [ ] Standard test battery + feature tests
- [ ] UI: responsive, accessible, loading/empty/error states
- [ ] Read-cost impact reviewed
- [ ] CI green; commands and results reported honestly

## Appendix B — Recommended first implementation task
**Phase 0, Task 1–4:** create the pnpm monorepo skeleton with strict TypeScript, lint/format, CI, the Firebase emulator configuration with deny-all rules, and **Spike A** (a `ping` callable that imports a function from `packages/shared`, bundled and running in the emulator, covered by one test). It is small, low-risk, and de-risks the build/deploy structure everything else sits on.
