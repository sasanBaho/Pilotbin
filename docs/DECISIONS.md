# Pilotbin — Architecture Decisions & Open Questions

Status: **Draft v0.2 (2026-10-18). Owner answers to U-001, U-002, U-003, U-004, U-010 and the extra product rules (two roles, no "reason", Ordered + arrival estimate, Follow-up, receiving) are recorded below.** Nothing is implemented or tested.

Format: ID · Decision · Context · Alternatives · Trade-offs. "Stack deviations" (the prompt asked to explain any) are marked **⚠ Deviation/Clarification**.

---

## 1. Decisions

### D-001 — pnpm monorepo: `apps/web`, `functions`, `packages/shared`

- **Context:** Next.js app and Cloud Functions need shared Zod schemas, types, and pure business rules (entitlement, low-stock, quantity rounding).
- **Decision:** One GitHub repo, pnpm workspaces (pnpm 10 is installed in the dev environment). Functions are **bundled** (tsup/esbuild) so the shared package is inlined at deploy.
- **Alternatives:** Two repos with a published shared package (overhead); copy-pasted types (drift, security-relevant duplication).
- **Trade-offs:** Firebase Functions deployment with workspace dependencies is a known friction point; mitigated by bundling. **Must be proven in the Phase 0 spike** before building on it.
- **Spike A result (2026-10-18): GO in the emulator; real deploy not yet tried (no cloud project).** Working recipe:
  - `functions/` is the Firebase `source` and is deployed as-is. Its `package.json` lists only npm-resolvable deps (`firebase-functions`, `firebase-admin`, dev `tsup`), because Cloud Build runs `npm install` and npm cannot resolve `workspace:*`.
  - `@pilotbin/shared` is therefore **not** a dependency of `functions`; it resolves through `paths` in `functions/tsconfig.json` (honored by tsc and esbuild/tsup) and is inlined into `lib/index.js` together with `zod`. Only `firebase-functions`/`firebase-admin` stay external.
  - `"gcp-build": ""` stops Cloud Build from re-running the bundle; `predeploy` builds it locally. `firebase.json` `ignore` excludes `src`, configs, maps, and `node_modules`.
  - Verified: emulator loads `ping` and the smoke test passes; a copy of the deploy artifact installs with plain `npm install --omit=dev` and loads as a gen-2 callable in `northamerica-northeast2`.
  - **Rejected during the spike:** pointing `source` at `functions/lib` with a generated `package.json`. The CLI only finds the SDK via `node_modules/.bin/firebase-functions` under the source dir or repo root, and linking `lib/node_modules → ../node_modules` to satisfy it let tsup's `clean` follow the link and delete files across the workspace. **Never place symlinks inside a build output directory.**

### D-002 — All business writes go through trusted callable Cloud Functions; clients read via Firestore SDK under Security Rules; direct client writes to business data are denied

- **Context:** Entitlement, plan limits, audit, idempotency, movement creation, low-stock transitions, and notifications must be consistent and un-bypassable.
- **Decision:** Callable (2nd gen, v2) functions are the single write path. Rules allow member reads (scoped by company) and deny writes, with narrow exceptions (e.g. a user marking their own notification read, own profile display fields).
- **Alternatives:** (a) Client writes guarded by rules only — rules cannot cleanly do multi-document transactions, plan limits, or audit; (b) Next.js route handlers with Admin SDK — would put admin credentials on Vercel (see D-003).
- **Trade-offs:** Added latency/cold starts for writes (mitigate with `minInstances` on hot functions later, Toronto region); realtime reads remain direct and cheap; more server code to test (accepted).

### D-003 — No Firebase Admin credentials in Vercel; the Next.js app is a Firebase _client_

- **Amended (D-141, 2026-11-01):** the UI is hosted on Firebase Hosting, not Vercel; the rule is unchanged: the web host serves static files and holds no privileged credential.
- **Decision:** Vercel hosts the UI only. Anything privileged runs in Cloud Functions, whose runtime identity comes from Google Cloud (no downloaded service-account keys anywhere).
- **Alternatives:** Next.js Server Actions/route handlers with Admin SDK.
- **Trade-offs:** Fewer secrets to leak and a smaller trust boundary; loses server-side rendering of authenticated data (acceptable — see D-010).

### D-004 — Membership is a Firestore document checked in Security Rules (no admin claim)

- **Context:** Users can belong to many companies; roles can change; removal must be immediate.
- **Decision:** `companies/{cid}/members/{uid}` with `role` (`employee`|`manager`) and `status`. Rules do `get()` on that doc. There is **no platform-admin custom claim or role** (D-024).
- **Alternatives:** Custom claims containing `{companyId: role}` (1000-byte claim limit, stale until token refresh, revocation lag — rejected for tenant roles).
- **Trade-offs:** Rules `get()` adds a billed read per rule-evaluation (cached per request; to be measured — see risk R-06). Immediate revocation and unlimited memberships in exchange.

### D-005 — Tenant isolation by path: everything under `companies/{companyId}/…`

- **Decision:** Tenant data lives in subcollections of the company document, never in top-level collections keyed by a `companyId` field.
- **Alternatives:** Top-level collections with a `companyId` field + collection-group queries (a missed `where` or rule slip leaks across tenants).
- **Trade-offs:** Cross-tenant platform analytics needs aggregation jobs (acceptable; operators shouldn't browse tenant data anyway). Rules become path-based and simple to review/test.

### D-006 — Entitlement is a pure function evaluated server-side on every operation

- **Decision:** `resolveEntitlement(company, subscription, plan, now) → {accessMode, reason, limits}` in `packages/shared`, called by a function wrapper for every trusted operation. Operation classes are those of **ARCHITECTURE §7.3, which is canonical: `read`, `export`, `billing`, `write`, `account`** (revised 2026-10-18; see change log §5). Stored `accessMode` on the company doc is only a UI hint, refreshed by scheduler/webhooks. Timestamps decide, so a late scheduler can't extend access.
- **Alternatives:** Rely only on a stored flag (stale-state risk); enforce in rules (possible via `get()` but clumsy, and writes are server-only anyway).
- **Trade-offs:** One extra document read per write (company + subscription docs; can be cached in-memory per instance for seconds).

### D-007 — Stock model: quantity on the item document + immutable movement log, in one Firestore transaction

- **Decision:** `adjustStock` runs a transaction: read item → validate → compute new quantity (rounded to item precision) → write item (`quantity`, `lowStock`, `version+1`) and create movement doc with a deterministic ID derived from `requestId` (idempotency). Low-stock transition emits at most one event.
- **Alternatives:** Pure event sourcing (derive quantity from movements) — expensive reads, complex; sharded counters — unnecessary at SMB scale (single item rarely exceeds 1 write/sec).
- **Trade-offs:** Transaction contention on a hot item causes retries (fine). Movement log can in theory drift from quantity if code is wrong → integrity checker job (Phase 4).
- **Fractional quantities:** floats can accumulate error; arithmetic is done in integer "scaled units" using item `precision` (0–3) and stored as a number rounded to that precision. Formal rule in shared package, property-tested.

### D-008 — Corrections are compensating movements; no update/delete of movements or audit entries

- **Decision:** Rules deny all client writes; no server operation updates/deletes movements/audit entries except a documented, owner-run legal/erasure procedure (U-005).
- **Trade-offs:** More records; perfect traceability.

### D-009 — Import pipeline: staged parse → server preview → chunked, resumable, idempotent commit; no mandatory AI

- **Decision:** Files go to private Storage; server parses with **exceljs** (xlsx) and **papaparse/csv parser** (csv); results staged in Firestore; commit processed in chunks (≈200 rows per transaction batch) by a Cloud Tasks–dispatched function with a checkpoint on the job. Per-row optimistic version check; conflicts are reported, not overwritten.
- **Alternatives:** Client-side parsing (untrusted, can't enforce limits); SheetJS from npm (the registry copy is stale and has had security advisories — avoid unless sourced and reviewed); single giant transaction (500-write limit).
- **Trade-offs:** Not all-or-nothing across a whole file; mitigated by preview, conflict detection, error report, and idempotency. Row cap (5,000 default) keeps jobs within function limits.

### D-010 — ⚠ Clarification: Capacitor compatibility constrains Next.js usage

- **Context:** Capacitor wraps _static_ web assets (or loads a remote URL). Next.js App Router with server rendering/Server Actions is **not** directly packageable. Apple review (guideline 4.2, minimum functionality) can also be hostile to thin remote-URL wrappers.
- **Decision:** Treat the authenticated app (`/c/**`, `/onboarding`, `/login`) as **client-rendered and static-export compatible**: no Server Actions, no route handlers, no server-only data fetching, no middleware-dependent auth, no `next/image` optimizer dependence in those routes. Marketing/pricing pages may use SSG/SSR freely. Phase 0 spike proves `output: 'export'` for the app subtree (likely via a separate build profile).
- **Alternatives:** (1) Capacitor `server.url` pointing at Vercel (works, but review risk and no offline shell); (2) separate React Native app (contradicts requirements).
- **Trade-offs:** Gives up RSC benefits for the authenticated area; keeps the mobile path open and aligns with D-003. Final packaging choice is a post-MVP decision (U-003).
- **Spike B result (2026-10-18): GO for `output: 'export'`; routing shape awaits an owner decision.** Next 16.4.2, built with `output: 'export'`, served by a local static-host simulator and driven in headless Chrome (tools in the session scratchpad, not the repo):
  - **Variant A — path param `/c/[companyId]/…`** (export one placeholder `_` via `generateStaticParams` + `dynamicParams=false`, read the real ID from the URL). Build ✅. On a host with **one rewrite** (`/c/:id/* → /c/_/*`, e.g. Vercel): deep links ✅, all navigation client-side incl. between companies ✅. But `useParams()` always returns `_` (use `usePathname()`), and company-dependent text rendered before mount causes a **hydration mismatch** (React #418), so such UI must render after mount. On a host **without rewrites** (unknown path → `/index.html`, the expected Capacitor behavior): deep links render the home page and navigation into a company breaks (full reload onto the wrong page), because Next's client navigation fetches payload files at the real path. ❌ for Capacitor unless the shell can rewrite paths.
  - **Variant B — query param `/c/dashboard?company={companyId}`** (every page is a fixed static file; `useSearchParams()` inside `Suspense`; `trailingSlash: true` so pages export as `dir/index.html`). On the strictest host simulated (exact file or directory index only, no rewrites, no `.html` mapping): deep links with and without trailing slash ✅, all navigation client-side incl. between companies ✅, no console errors, no hydration errors, no 404s. Works on any static host with zero host config.
  - **Not built:** a single catch-all shell with a hand-written `pushState` router — it needs rewrites for deep links too and gives up Next's file routing.
  - **Owner chose Variant B (2026-10-18) → D-042.** Original recommendation: Variant B, with a single build profile that always uses `output: 'export'` so CI enforces static compatibility on every build. Consequences: FR-AUTH-05's URL shape changes from `/c/{companyId}/…` to `/c/…?company={companyId}` (still explicit in the URL, never inferred from client state); security headers/redirects must go in `vercel.json`, because `next.config` `headers()` does not apply to a static export (affects deferred Phase 0 task 8); no middleware, route handlers, or image optimizer anywhere in the web app.
  - **Not verified:** real Capacitor WebView behavior (Phase 13); Vercel itself (simulated only).

### D-011 — Firestore/Functions/Storage location: `northamerica-northeast2` (Toronto) — **confirmed by owner 2026-10-18; irreversible once created**

- **Context:** Firestore location cannot be changed after creation. Owner and likely first customers are in the GTA; Canadian data residency is a sales advantage and a privacy consideration.
- **Alternatives:** `northamerica-northeast1` (Montréal), `nam5` multi-region (US, higher availability, no Canadian residency).
- **Trade-offs:** Single-region has lower availability than multi-region (accepted for MVP); some Google services/regions differ in feature availability — verify when creating the project.

### D-012 — Notifications: domain event → notification → delivery-attempt model with dedupe keys

- **Decision:** Server code appends `events` (deterministic IDs, e.g. `lowstock:{itemId}:{movementId}`); a dispatcher fans out to recipients by preferences, creating per-recipient `notifications` (in-app) and `deliveries` (per channel attempts with status/retries). Browsers never send notifications and never see provider credentials. Import-originated events are _collapsed_ into one summary event.
- **Alternatives:** Send from the transaction path (couples latency/failure to stock writes).
- **Trade-offs:** Slight delay between stock change and alert (seconds) for reliability and idempotency.

### D-013 — Search: prefix queries on normalized fields in MVP

- **Decision:** `nameLower` / `skuLower` prefix range queries + facet filters with composite indexes; very small catalogs may filter client-side after a paginated load.
- **Alternatives:** Algolia/Typesense/Meilisearch (cost + dependency), Firestore full-text (not available).
- **Trade-offs:** No "contains" search in MVP (accepted, U-009 resolved). Revisit if user feedback demands it.
- **Amended by D-214 (owner, 2026-11-30):** a name matches at the start of **any word**, not only at its start (`nameWords`, one `array-contains` query); the SKU is still a prefix. Still no match inside a word.

### D-014 — UI stack: Tailwind CSS + Radix UI primitives with shadcn-style copied components; React Hook Form + Zod; no global state library

- **Decision:** Accessible primitives (dialogs, menus, comboboxes) from Radix; owned component source in `components/ui`. Firestore SDK snapshot listeners wrapped in small typed hooks. Add TanStack Query only if callable-mutation caching proves necessary.
- **Trade-offs:** More hand-written glue than a full component framework; avoids heavy dependencies and licence/lock-in.

### D-015 — Zod schemas in `packages/shared` are the single source of truth for validation and types

- **Decision:** Callable request/response shapes, document shapes, and import row rules derive from Zod schemas; the web app uses them for forms and the functions use them for server validation.

### D-016 — Plans, limits, and trial length are data

- **Decision:** `plans/{planId}` documents (limits, features, Stripe price IDs later) and `platformConfig/global` (trial days, grace days, import limits defaults). Seeded by a script; changeable only by the operator through audited admin scripts. No limits hardcoded in feature code — code asks `getLimit(plan, 'maxItems')`.

### D-017 — Billing (future): one Stripe Customer per company; webhook function verifies signature; events stored for idempotency

- **Decision:** `billing/subscription` doc is server-written only. Webhook handler stores `billingEvents/{stripeEventId}` first (idempotent), then updates subscription state. Checkout/Portal sessions created by trusted callables. Not implemented now.

### D-018 — No data deletion on expiry; deletion only via explicit flows

- **Decision:** Trial/subscription lapse changes access mode only; data is **kept indefinitely** (owner-confirmed). The manager can delete all company data and the account through an explicit flow (re-auth, typed confirmation, final export offered, short cancellable grace — default 7 days); user deletion preserves history via snapshots.

### D-019 — Three Firebase projects: `dev`, `staging`, `prod` (+ local emulators)

- **Decision:** Separate projects (and Vercel environments; since D-141, GitHub environments `staging` and `production` for the web build and its deploy) to isolate data and credentials. Production deploys via CI from `main` after checks, with GitHub OIDC → Google Workload Identity Federation (no long-lived keys).
- **Trade-offs:** Slightly more setup; prevents test data/keys touching production.
- **Amended (D-149):** there is no separate `pilotbin-staging` project today. Staging is `pilotbin-dev`'s Hosting site, `https://staging.pilotbin.com`, with dev's data; production stays its own project.

### D-020 — Time & identity conventions

- **Decision:** All timestamps are Firestore server timestamps (UTC); display in company timezone. Records store `uid` plus a **display-name snapshot** so history survives user deletion. IDs are Firestore auto-IDs except where determinism is needed for idempotency.

### D-021 — (Superseded) Employee adjustment policy

- Removed. Employees and managers have the same stock-adjustment abilities; employees must be able to increase quantity after receiving items (owner requirement). Every change is attributed and immutable (D-007/D-008). See D-027 for receiving.

### D-022 — Authenticated reads use Firestore directly; callable responses are minimal

- **Decision:** Lists/detail screens subscribe or fetch through the Firestore SDK (rules-protected), keeping read cost low and UI realtime. Callables return IDs/status, not whole datasets.

### D-023 — Uploads are pre-authorized by server-created upload intents

- **Decision:** A callable verifies role/entitlement/limits and writes an expiring `uploadIntents` doc; Storage Rules allow a single upload only to the intent's path/size/type. Server validates and re-encodes/parses afterwards.
- **Alternatives:** Rules checking only membership (lets expired/over-limit companies fill storage); proxying uploads through Functions (size limits, cost).
- **Trade-offs:** One extra callable round trip per upload; relies on cross-service rules reads (verify in Phase 3 with emulators).
- **Amended (D-094):** for photos the browser re-encodes; the server checks the JPEG and strips its metadata, without decoding it.

### D-024 — Exactly two product roles (Manager, Employee); operator tasks are IAM-authenticated scripts, not a product role

- **Context:** Owner: "App only has Manager and Employee user type." The original brief also listed a platform administrator.
- **Decision:** No platform-admin role, custom claim, admin callables, admin UI, or support-grant mechanism in the product. Operator tasks needed for a private beta (extend trial, suspend/unsuspend, change plans/config, seed config) are scripts in `scripts/operator/` run by the owner with Google Cloud IAM credentials; they write `operatorAuditLog` and the company `auditLog`. Break-glass database access is by named owners only and logged.
- **Alternatives:** Keep a claim-gated platform role with callables (larger attack surface, in-product privilege to defend).
- **Trade-offs:** Smaller trust boundary and less code; operator actions need a trusted workstation/CI job and are less convenient. A future admin UI can be added deliberately if volume demands it.

### D-025 — No "reason" on stock movements (superseded by D-086, 2026-10-23)

- **Decision:** `stockMovements` have no `reason` (or note) field. Each movement records company, item, previous quantity, new quantity, delta, user, server timestamp, and `source` (`manual`, `delivery`, `import`, `initial`, `correction`) with a source reference. This supersedes the original reason requirement in the brief (owner instruction).
- **Trade-offs:** Faster entry on the shop floor; less context when auditing. Mitigated by source/reference (e.g. the delivery's request) and attributed immutable history.

### D-026 — Low-stock reports and purchase requests are one entity; item procurement status is visible to all

- **Decision:** A user's "Report low stock" creates a `purchaseRequests` document (no separate shortage-report collection). Statuses: `pending` → `ordered` (manager supplies the **arrival estimate**) → `received`; or `rejected` / `cancelled`. One open request per item (server guard). The item carries a denormalized `procurement` field (`none`/`reported`/`ordered` + `expectedArrivalAt`) visible to **all members**; requests and their history are readable by all members. The original `approved` and `partially_received` statuses are dropped; partial receipt is tracked as `receivedQuantity` while the request stays `ordered`.
- **Alternatives:** Separate shortage reports + approval step + orders (more states than the owner's flow needs).
- **Trade-offs:** Simple, transparent flow; employees see others' requests (accepted — consistent with "visible to all users").

### D-027 — Any member can record received items; managers order

- **Decision:** `receiveItem` is available to every member. It adds the received quantity through a stock movement (`source.type='delivery'`, `refId=requestId`), attributes it to the user, and asks whether the order is complete (complete ⇒ `received`, procurement cleared; partial ⇒ stays `ordered`). Normal adjustments still work; the UI offers "Mark order as received" when an Ordered item's quantity is increased.
- **Trade-offs:** Matches the floor workflow; risk of mistaken/false receipts is handled by attribution, history, and compensating corrections (SECURITY T-24). A manager-confirmation setting can be added later (U-016).

### D-028 — Follow-up is an automatic, throttled message from the reporter to managers

- **Decision:** While a request is `pending`, its reporter may send a Follow-up (`sendFollowUp`) generating a fixed-text in-app notification to all managers. Server-enforced limits: default ≥ 24 h after the report and ≥ 24 h between follow-ups, max 5 per request, company-configurable timings (`settings.followUp`). Recorded in request history; deterministic IDs prevent duplicates.
- **Trade-offs:** Prevents spam; no free-text in MVP. Email/push/SMS channels for follow-ups arrive with notification phases.
- **Amended by D-125 (owner, 2026-10-29):** any active member may follow up on any pending report, not only its reporter; the waiting periods and the maximum are shared by the report.

### D-029 — Phase 0 toolchain pins (install-tested 2026-10-18)

- **Decision:** TypeScript **6.0.3** (not 7.x: `typescript-eslint` 8.71 requires `typescript <6.1.0`); pnpm **12.14.0** via `packageManager` (installed locally; supersedes the "pnpm 10" note); Node **22** in `.nvmrc`/CI and `engines` to match the `nodejs22` Functions runtime (local dev on Node 24 works; the emulator warns and uses the host Node). Exact versions pinned: Next 16.4.2, React 19.3.1, Zod 4.6.7, Vitest 5.0.5, ESLint 10.13.0, typescript-eslint 8.71.2, tsup 9.0.0, firebase-functions 7.4.0, firebase-admin 14.5.0, firebase-tools 15.34.0, firebase 13.0.0, `@firebase/rules-unit-testing` 6.0.0.
- **Build scripts:** pnpm 12 fails installs with unreviewed lifecycle scripts. `allowBuilds` in `pnpm-workspace.yaml` permits `esbuild` only; `protobufjs`, `@firebase/util`, and `re2` are denied (not needed to build/test/emulate). New entries need a stated reason.
  - **`re2` (2026-10-18):** optional native dependency of `superstatic` (firebase-tools' Hosting server, unused here), whose `install` script downloads a prebuilt binary from GitHub or compiles with node-gyp. pnpm only installs it on Node `^22.22.2 || ^24.15.0`, so CI (Node 22.23.3) hit `ERR_PNPM_IGNORED_BUILDS` while local Node 24.13 skipped it. Denied: superstatic wraps `require('re2')` in try/catch and falls back to `RegExp` (`re2Available()` is `false`). Verified with a clean `pnpm install --frozen-lockfile` on Node 22.23.3 followed by typecheck, lint, format check, unit tests, build, and `test:emulators` (9/9). Revisit if we adopt Firebase Hosting rewrites with untrusted patterns, where RE2's linear-time matching matters.
- **CI runners:** pinned to `ubuntu-24.04` rather than `ubuntu-latest`, so a GitHub image change cannot alter the toolchain unannounced. Bump deliberately.
- **Emulators:** always run with a `demo-` project, so emulated code cannot reach real cloud services: `demo-pilotbin` (the `.firebaserc` default) for dev, and `demo-pilotbin-test` for the emulator tests, which refuse to run on any other project (revised by D-051).
- **Import boundaries:** enforced with core ESLint `no-restricted-imports` (no extra plugin): `apps/web` cannot import `firebase-admin`/`firebase-functions`; `packages/shared` cannot import any Firebase SDK.
- **Revisit:** TypeScript 7 once `typescript-eslint` supports it.

### D-030 — Phase 0 leftovers before Phase 1 (owner, 2026-10-18)

- **Decision:** Do **Spike B** (static-export routing for `/c/[companyId]`) before any UI route exists. The `scripts/seed-config` skeleton is folded into D-031. **Spike C** (rules `get()` cost) is deferred: it does not block Phase 1, because D-004 already fixes the rule shape and the emulator cannot measure billed reads (Phase 1 task 9 covers R-06 on the emulator; billed cost waits for `pilotbin-dev`). **Task 8** (Vercel + security headers) happens with the first real deploy.

### D-031 — Minimal platform config is seeded from Phase 1 (owner, 2026-10-18)

- **Decision:** `platformConfig/global` and `plans/trial` are pulled forward from Phase 2 as (1) an emulator fixture used by tests and `dev:emulators`, and (2) a seed script (`scripts/seed-config`). Code reads values such as `trialDays`, `maxCompaniesPerUser`, and default units from these documents; **no temporary constants** (D-016). Missing config is an error (fail closed), never a silent default.

### D-032 — Operation classes and the operation manifest from Phase 1; deploy-proof test probe (owner, 2026-10-18)

- **Decision:** The callable wrapper requires every callable to declare an operation class (ARCHITECTURE §7.3) and to be registered in the operation manifest; a test fails if an exported callable is missing. The full `resolveEntitlement` arrives in Phase 2; until then the wrapper calls an explicit entitlement step whose behavior is documented and tested.
- **Test probe:** a test-only callable that exercises `withCompanyContext` lives in a **separate entry point** that the production bundle never includes. A test inspects the built production bundle and fails if the probe (or its entry point) is present, so it cannot be deployed.

### D-033 — Profiles are created by an idempotent `ensureProfile` callable (owner, 2026-10-18)

- **Decision:** `users/{uid}` is created/refreshed by `ensureProfile` (class `account`), called by the client after sign-in; it is idempotent and only writes server-owned fields from the verified ID token (`email`, `emailVerified`) plus defaults. `createCompany` also ensures the profile inside its own transaction.
- **Rejected:** blocking functions (require the paid Identity Platform upgrade); Auth `onCreate` triggers (eventual consistency makes them hard to test and race the first screen).

### D-034 — `createCompany` uses a deterministic ID and a per-user cap (owner, 2026-10-18)

- **Decision:** company ID = a hash of `uid|requestId` (same pattern as movement IDs; the raw `requestId` is never the ID). A retry with the same `requestId` finds the existing company and returns the original result. A cap of **5 companies per user** is a config value (`platformConfig/global.maxCompaniesPerUser`) enforced inside the `createCompany` transaction.
- **Interpretation to confirm in task review:** the cap counts companies the user **created** (a server-owned counter on `users/{uid}`, incremented in the same transaction), not companies joined by invitation; company deletion (Phase 8) decrements it.

### D-035 — Minimal sign-up; default units are seeded (owner, 2026-10-18)

- **Decision:** company creation asks only for the **company name**. Default units come from config (D-031) and managers edit them in settings (US-CO-04). The company timezone is taken from the browser (`Intl` resolved time zone), validated server-side as an IANA zone, and editable in settings. US-AUTH-02 updated to match.

### D-036 — Trial end is exactly `trialDays × 24 h` from creation (owner, 2026-10-18)

- **Decision:** `trialEndsAt = trialStartedAt + trialDays × 24 h` (UTC instant), with `trialDays` read from `platformConfig/global`. The end date is **displayed** in the company's timezone. Manual extensions go only through the operator scripts.

### D-037 — Real rate limiting deferred to Phase 2; stub now (owner, 2026-10-18)

- **Decision:** the wrapper calls a rate-limiter through a clear interface; Phase 1 ships an allow-all stub with a test of the interface/call site. Real limits land in Phase 2. Accepted for private beta because the per-user company cap (D-034) and trial tracking (D-057) cover the main abuse path: a person cannot get more than one full trial by creating, deleting or re-creating companies, or by signing up again with an alias of the same email. Real rate limits are a **pre-launch checklist** gate (IMPLEMENTATION_PLAN, Phase 10).
- **Amended 2026-10-20 (D-057):** trial tracking added as the second abuse control.
- **Superseded 2026-10-20 by D-066:** real rate limits replace the stub (Phase 2 slice 2a).

### D-038 — UI and test dependencies approved (owner, 2026-10-18)

- **Decision:** approved: Tailwind CSS; React Hook Form with `@hookform/resolvers`; Radix primitives (**only those actually used**); React Testing Library with jsdom and axe. Playwright is approved but added only when the first real sign-up flow needs an E2E test. Each dependency is added when first used, pinned exactly, with any install-script (`allowBuilds`) decision noted here.

### D-039 — Emulator-first Phase 1; App Check behind a flag (owner, 2026-10-18)

- **Decision:** Phase 1 is built and tested against the emulators. The owner creates `pilotbin-dev` in `northamerica-northeast2` once the auth flow works locally and before real Google sign-in. App Check is wired now behind a flag: **enforced in cloud, off in the emulator**, with a test of both settings; it is turned on for real once the project exists.

### D-040 — `platformConfig` is server-only (owner, 2026-10-18)

- **Decision:** Firestore rules deny all client reads of `platformConfig/*`. The UI receives only the values it needs through callable responses. No feature flags are client-readable. (Supersedes "R(signed-in) for non-sensitive subset" in DATABASE_SCHEMA §3.26.)

### D-041 — Email verification uses Firebase's default action page (owner, 2026-10-18)

- **Decision:** verification and password-reset links use Firebase's default hosted action handler. A custom `/verify-email` action route comes later together with the custom domain (tracked in IMPLEMENTATION_PLAN Phase 10).

### D-042 — Company routes carry the company ID in the query string; every build is a static export (owner, 2026-10-18)

- **Context:** Spike B (D-010): path params under `output: 'export'` need a host rewrite that a Capacitor shell cannot provide.
- **Decision:** company pages are fixed static files addressed as `/c/<page>/?company=<companyId>` (FR-AUTH-05 updated). `apps/web` always builds with `output: 'export'` and `trailingSlash: true`; there is a single build profile.
- **One place for the URL shape:** `apps/web/lib/routes/company-href.ts` — `companyHref(companyId, page)` builds every company link and `readCompanyId()` parses the URL. An ESLint rule rejects `/c/…` string or template literals anywhere else in `apps/web` (tests exempt).
- **Untrusted input:** `readCompanyId` accepts exactly one value matching `companyIdSchema` (32 lowercase hex, D-034); missing, repeated, or malformed values become `null` and nothing is read from Firestore. `CompanyGate` (wrapping all of `/c`) then listens to the user's own `companies/{id}/members/{uid}` doc; a missing doc, a non-active status, an unknown role, `permission-denied`, `not-found`, or being signed out all render one identical "no access" screen that never echoes the URL value. Only transient failures (e.g. `unavailable`) show a generic "couldn't load" screen. The gate is UX; rules and callables enforce access independently (S-2, S-3).
- **Consequences:** no middleware, route handlers, Server Actions, or image optimizer in the web app; `next.config` `headers()`/`redirects()` don't apply, so security headers go in host config (`vercel.json`; since D-141, `firebase.json` → `hosting.headers`) when Phase 0 task 8 runs; `next start` is not used. `NEXT_PUBLIC_*` values are referenced literally (typed in `apps/web/env.d.ts`) so Next inlines them, and are read lazily so the export builds without config.

### D-043 — App Check web provider: reCAPTCHA Enterprise (2026-10-18; revisit at project creation)

- **Decision:** the web client uses Firebase's built-in `ReCaptchaEnterpriseProvider`, created only when not using the emulators (D-039). A cloud build without `NEXT_PUBLIC_APP_CHECK_SITE_KEY` fails closed (the client refuses to initialize). Server-side enforcement (`enforceAppCheck` on callables) is part of the Phase 1 task 4 wrapper.
- **Alternatives:** Cloudflare Turnstile via a custom provider (extra code; no first-party Firebase support). Revisit when `pilotbin-dev` is created if reCAPTCHA Enterprise pricing or UX is a problem.
- **Dependencies added with Phase 1 task 1 (D-038):** `firebase` 13.0.0, `zod` 4.6.7 (web); dev: `vitest` 5.0.5, `jsdom` 30.1.3, `@testing-library/react` 16.3.3, `@testing-library/dom` 10.4.2, `axe-core` 4.14.0. None has an install script; `firebase`'s `@firebase/util`/`protobufjs` scripts were already denied (D-029). axe runs in jsdom, which cannot compute colour contrast; jsdom axe checks disable that rule, and contrast is checked by injecting axe into a real browser (Phase 1 task 2 browser check).

### D-044 — The Functions emulator does not verify ID tokens; guard and cloud check (2026-10-19)

- **Finding:** the Functions emulator runs with `FIREBASE_DEBUG_MODE=true` and the debug feature `skipTokenVerification`, under which `firebase-functions` 7.4.0 decodes ID tokens (and App Check tokens) **without verifying signatures**. A junk bearer token reached the handler as a "signed-in" caller with no uid. In production the SDK calls `verifyIdToken`.
- **Decision:** (1) `assertSafeRuntime()` runs when every callable is defined and refuses to serve if emulator or debug mode is on anywhere except the emulator with a `demo-` project. (2) The wrapper treats an auth context without a non-empty uid as unauthenticated. (3) Emulator tests cannot prove forged-token rejection; it is a **cloud smoke check** on `pilotbin-dev` (IMPLEMENTATION_PLAN cloud setup checklist). TEST_STRATEGY §5 notes the limit.

### D-045 — Phase 1 task 2: sign-in, `ensureProfile`, and the non-company part of the wrapper (2026-10-19)

- **Wrapper pulled forward from task 4** (owner asked for `ensureProfile` to use it): `defineCallable` = verified-token auth → strict Zod input → rate-limit stub (D-037) → entitlement step → handler → stable `HttpsError` codes; App Check enforced except in the emulator (D-039); structured logs without payloads. The operation manifest is the single source of a callable's class and auth mode; for `auth: 'required'` the handler's `auth` is typed non-null, so the wrapper is the only auth gate. Until `withCompanyContext` and the resolver exist, defining any non-`account` callable throws. `ping` now goes through the wrapper (`auth: 'public'`). Task 4 adds `withCompanyContext`, the audit writer, and the test probe.
- **`ensureProfile`:** input must be exactly `{}`; identity comes only from the verified token; one transaction creates `users/{uid}` (display name from the token's `name`, else the email's local part; `companiesCreatedCount: 0`) or refreshes only the `email`/`emailVerified` mirrors; it never touches `displayName`, `locale`, `lastCompanyId`, or counters. No audit entry (no company context). Concurrent first calls create exactly one profile (tested).
- **Sign-up race:** the client's token listener fires before the display name is set. While `signUpWithEmail` is in progress the AuthProvider does not call `ensureProfile`; sign-up sends the verification email first, then ensures the profile non-fatally (the provider retries on the next token event; `createCompany` ensures it too).
- **Routes:** `/signup/`, `/login/`, `/reset-password/`, `/check-email/` (the "verify your email" waiting screen; `/verify-email` stays free for the future custom action route, D-041), and a guarded `/onboarding/` placeholder until task 8. `RequireAuth` (signed out → `/login/`, unverified → `/check-email/`) now wraps `/c` in front of `CompanyGate`. Deep links are not remembered across sign-in yet (no `next` parameter, to avoid an open redirect; revisit with task 8).
- **No account enumeration in the UI:** every sign-in credential failure shows one message; reset always shows "If an account exists…"; sign-up never says "already registered" in so many words. **The network still differs** (Firebase returns e.g. `EMAIL_NOT_FOUND` vs success); real protection is Firebase's _email enumeration protection_ project setting (SECURITY §2), which needs `pilotbin-dev` (cloud setup checklist).
- **Google:** same interface (`signInWithGoogle`, popup). Tested only against the Auth emulator's fake identity provider; **real Google sign-in is untestable until `pilotbin-dev` exists**.
- **Dependencies (D-038):** `react-hook-form` 7.90.0, `@hookform/resolvers` 5.9.1; dev `tailwindcss` 4.3.3, `@tailwindcss/postcss` 4.3.3, `postcss` 8.5.29 (web); dev `vitest` 5.0.5, `zod` 4.6.7 (functions; zod is bundled, so the deploy package keeps only `firebase-functions`/`firebase-admin`). None has an install script. **Release-age rule:** pnpm 12 refuses releases younger than its minimum age and, on `add`, silently writes a `minimumReleaseAgeExclude` entry to opt out. We never keep such entries; new direct dependencies are pinned to releases at least 7 days old (hence `@hookform/resolvers` 5.9.1 instead of the 2-day-old 5.9.2, and `postcss` 8.5.29 instead of 8.5.31). Radix is not used yet.
- **Dependency added 2026-10-20 (owner-approved):** `playwright-core` **1.64.0**, pinned exactly, a dev dependency of `tests` only, for the E2E journeys.
  - **Release age:** published 2026-10-07, 12 days old when added. The newer 1.64.1 (2026-10-14) was then 6 days old, so it was refused by the 7-day rule.
  - **Maintainers:** Microsoft (pavelfeldman, yurys, dgozman-ms, microsoft1es, microsoft-oss-releases).
  - **Install scripts:** none; no browser download.
  - **Dependencies:** none (no runtime, optional or peer dependencies; the lockfile gained only this package).
  - **Provenance:** Apache-2.0, SLSA v1 provenance attestation, from `microsoft/playwright`.
  - **Release-age exclusion:** none written to `pnpm-workspace.yaml`.
  - **Browser:** the system Chrome (channel `chrome`, or `CHROME_PATH`).

---

### D-046 — Phase 1 task 3: permission matrix, document schemas, collection registry (2026-10-19)

- **Permission matrix** (`packages/shared/src/permissions/matrix.ts`): the 19 capabilities of PRODUCT_SPEC §2 as `snake_case` names mapped to roles. Role-level only: ownership ("own pending report"), recent login, and typed confirmation are checked by the service using the capability. `hasCapability(role: unknown, …)` grants nothing to any value that is not exactly `employee` or `manager` (no trimming or case folding), because roles are read from Firestore. The test transcribes the spec table independently of the implementation.
- **Document schemas** (`schemas/documents.ts`) for every Phase 1 collection, all **strict** (unknown keys rejected). Firestore Timestamps are checked structurally (`seconds`, `nanoseconds`, `toMillis()`), since shared code must not import Firebase. New concrete constraints (mirrored in DATABASE_SCHEMA): company name 2–80 characters after NFKC + whitespace normalization; unit labels ≤ 40 characters, 1–50 per list, unique ignoring case (**amended 2026-10-19 by D-049:** units are `{ label, precision }` objects and a list holds 1–100); uids match `[A-Za-z0-9_-]{1,128}` (they are document IDs); `requestId` is a UUID; time zones must be accepted by the runtime's `Intl` and match a strict pattern; `members.invitedBy` is `null` for the founding manager; audit `action` is `area.verb`, and audit `metadata` is flat (≤ 20 keys, primitive values, strings ≤ 500 characters); `platformConfig/global` and `plans` carry `updatedAt`/`updatedBy`. `platformConfig` requires the Phase 1 fields (`trialDays`, `maxCompaniesPerUser`, `defaultUnits`, `defaultTimezone`) so missing config fails closed (D-031); later fields are optional until the phase that reads them.
- **`createCompanyInputSchema`** = `{ name, timezone, requestId }`, strict (D-034, D-035). Defined now; used by task 5.
- **Collection registry** (`schemas/registry.ts`): every collection path with its schema, read intent, client-write intent (DATABASE_SCHEMA §8), and phase. Tests pin it to the Phase 1 rules paths and to §8; task 6 rules and task 7's coverage test are built from it. New collections are registered here first.
- **Verified against real data:** the `ensureProfile` emulator tests parse the stored `users/{uid}` document with `userDocSchema`. Write-side validation (server validates a document before writing it) starts with `createCompany` in task 5.

### D-047 — Phase 1 task 4: `withCompanyContext`, audit writer, repository helpers, test probe (2026-10-19)

- **Company scope is declared in the operation manifest:** an entry may carry `company: { capability }` (a permission-matrix capability, D-046). For those, `defineCallable` requires `auth: 'required'` and an input object with a `companyId` key (checked when the callable is defined), and the pipeline becomes auth → strict input → rate limit (keyed by uid and the _claimed_ company) → `withCompanyContext` → entitlement → handler → stable errors (SECURITY §3.1).
- **`withCompanyContext(auth, companyId, capability)`** (`functions/src/core/company-context.ts`):
  - The company ID is untrusted input. A malformed value (anything but 32 lowercase hex, D-034) is `INVALID_INPUT` before any read. That outcome depends only on the format, the same for every caller, so it reveals nothing.
  - The caller's uid must match `uidSchema`, so it cannot change the document path.
  - Exactly one document is read, `companies/{companyId}/members/{uid}`. The company document is **never** read, so "no such company" and "not a member" run the same code and return the same response.
  - Access requires `status == 'active'`, the stored `uid` equal to the caller's, and a role that is exactly `employee` or `manager` with the capability. Role and status come **only** from that document; token claims (e.g. a forged `platformAdmin` or `role`) and payload fields are never consulted.
  - Every denial is the same bare `PERMISSION_DENIED` (`permission-denied`, no details). The reason (`not_member`, `not_active`, `uid_mismatch`, `role`) goes to server logs only.
  - Membership is read on every call, never cached, so removal or demotion takes effect on the next call with the same token.
- **The result is a `CompanyContext`** (`companyId`, `uid`, `role`, `capability`, `displayName`), branded so only `withCompanyContext` creates one. Inside a write transaction, `reverifyInTransaction(tx, context)` re-reads the member document and denies if the member was removed, deleted, or changed role since the pipeline check. Services that write use it; the probe does.
- **Repository helpers** (`core/repo.ts`): `companyDoc(context)` and `companyCollection(context, name)` build tenant paths only from a `CompanyContext`. The name must be a company subcollection in the collection registry (derived by type). ESLint rejects `companies…` path literals anywhere in `functions/src` except `core/company-context.ts` (the membership lookup) and `core/repo.ts`.
- **Audit writer** (`core/audit.ts`), `writeAudit(tx, context, entry)`:
  - Writes one entry inside the caller's transaction, so the entry exists exactly when the change does.
  - The company, `actorType: 'user'`, `actorUid`, and `actorName` (≤ 80 characters) come from the context; `createdAt` is a server timestamp.
  - The service's part is validated against `auditEntryDocSchema` minus those fields (strict, so actor fields in it are rejected). An invalid entry throws, which surfaces as `INTERNAL`, and nothing is written.
- **Entitlement step:** unchanged in production. `defineCallable` still serves only `account`-class operations until the Phase 2 resolver; company-scoped `account` operations (e.g. `leaveCompany`) are now possible.
- **Test probe (D-032):**
  - `functions/src/testing/` defines `probeMemberRead` (class `read`, any member) and `probeManagerWrite` (class `write`, manager only; its payload has a target `role` field like a future `updateMemberRole`, and it writes an audit entry). They are defined through `createCallableDefiner(PROBE_MANIFEST, allow-all entitlement)`, so **entitlement is not exercised by the probe**.
  - The probe is kept out of production five ways:
    1. It is built from its own entry point (`tsup.probe.config.ts`) into `tests/probe-functions/lib`, outside the deployed `functions/` directory.
    2. `tests/probe-functions` is a private workspace package, needed only so firebase-tools can find the Functions SDK binary in the codebase's own `node_modules`.
    3. Only `firebase.test.json` (used by `pnpm test:emulators`) adds the `probe` codebase. `firebase.json` is unchanged apart from ignoring `tsup.probe.config.ts`.
    4. The probe refuses to load unless `FUNCTIONS_EMULATOR=true` and the project starts with `demo-`.
    5. ESLint forbids production code from importing `src/testing/` or `createCallableDefiner`.
  - `tests/integration/probe-exclusion.test.ts` proves it, with a positive control on the probe bundle:
    - The deploy config has one codebase.
    - The test config is the deploy config plus the probe codebase only.
    - The deployable `functions/` files are exactly `package.json` and `lib/index.js`.
    - The production bundle contains no probe names, marker, or `src/testing/` path.
- **Isolation suite** (`tests/integration/tenant-isolation.test.ts`):
  - It uses the actors of SECURITY §4 (Alice, Bob, Carol, Dave, Eve, Anon, Mallory with forged `platformAdmin`/`role`/`companyId` claims) over the real callable protocol, for every company-scoped operation.
  - A guard fails if a product operation becomes company-scoped without being added to the suite.
  - Seeded documents are checked against the D-046 schemas.
- **Revisit:** when the first product operation is company-scoped (Phase 2), add it to the isolation suite's operation list and its own standard battery; once the resolver lands, give the probe the real entitlement step.

### D-048 — Phase 1 task 5: `createCompany` and the config seed (2026-10-19)

- **`createCompany`** (class `account`, auth required, not company-scoped): input exactly `{ name, timezone, requestId }` (strict, D-046). Anything else, including server-owned fields (`role`, `planId`, `status`, `trialEndsAt`, `companyId`, `uid`, `createdBy`, `companiesCreatedCount`, `accessMode`, `settings`), is `INVALID_INPUT`.
- **Verified email (FR-AUTH-02, SECURITY §2):**
  - It is taken from the ID token's `email_verified`, never from the profile mirror.
  - An unverified caller gets `EMAIL_NOT_VERIFIED` (`failed-precondition`) before any read or write, so not even a profile is created.
  - An account without an email gets `EMAIL_REQUIRED`.
- **Deterministic ID (D-034):** the company ID is the first 128 bits of SHA-256(`uid|requestId`), in hex.
  - If the company already exists, the call returns `{ companyId, created: false }` and writes nothing.
  - A retry with a different name does not change the original.
  - The same `requestId` from another user gives a different company.
  - If the stored `createdBy` ever differed from the caller (a hash collision), the call fails with `INTERNAL` rather than returning the company.
- **One transaction.** It reads `companies/{id}`, `platformConfig/global`, `plans/trial` and `users/{uid}`, then queues:
  - the company: name from input, timezone from input, `planId: 'trial'`, `accessMode: 'full'`, units from `platformConfig.defaultUnits`, other settings from the documented defaults in DATABASE_SCHEMA §3.3
  - `members/{uid}`: manager, active, `invitedBy: null`
  - `billing/subscription`: `trialing`, `trialEndsAt = trialStartedAt + trialDays × 24 h` with `trialDays` from config (D-036), `provider: 'none'`
  - the membership mirror
  - `users/{uid}`: created if missing; otherwise `companiesCreatedCount + 1` and refreshed email mirrors, with user-editable fields untouched
  - the `company.created` audit entry, carrying the client's `requestId`

  Every document is parsed with its D-046 schema before it is queued (write-side validation).

- **Cap:** `companiesCreatedCount` is compared with `platformConfig.maxCompaniesPerUser` inside the transaction. At the cap the call returns `COMPANY_LIMIT_REACHED` (`failed-precondition`); a retry of an already-created company still succeeds.
- **Fail closed (D-031):** `INTERNAL` with a logged reason, and nothing written, if:
  - `platformConfig/global` or `plans/trial` is missing or fails its schema
  - the trial plan is inactive
  - the stored counter is not a non-negative integer
- **Founder context:** `contextForNewCompany` mints the `CompanyContext` for the company being created (no member document exists yet). ESLint allows that import only in `features/company`. The audit writer and repository helpers are reused unchanged.
- **Failure midway:** the test probe gains `probeCreateCompanyFault`, which runs the real service with an audit writer that throws after the other five writes are queued. The tests show nothing is committed, including the profile counter or a not-yet-existing profile.
- **Product defaults that are not config:** `allowNegativeStock: false`, follow-up 24 h / 24 h / 5, `lowStock.digest: false`, no notification defaults (`DEFAULT_COMPANY_SETTINGS` in shared, from DATABASE_SCHEMA §3.3). Managers change them in settings. `TRIAL_PLAN_ID = 'trial'` is an identifier, not a business value.
- **Config seed (D-031):**
  - `scripts/seed/config.json` holds `platformConfig/global` (`trialDays` 30, `maxCompaniesPerUser` 5, default units, `defaultTimezone` America/Toronto) and `plans/trial`.
  - `scripts/seed-config.mjs` (a new `@pilotbin/scripts` workspace package with only `firebase-admin`) requires `--project` and runs as a dry run unless `--apply`. It skips existing documents unless `--overwrite`, and refuses a non-`demo-` project while `FIRESTORE_EMULATOR_HOST` is set (or a `demo-` project without it). It writes `updatedAt` and `updatedBy: 'seed-config'`.
  - `pnpm seed:emulator` seeds a running emulator.
  - The fixture is validated by a shared unit test; the emulator suite runs the real script.
  - Not yet written: `operatorAuditLog` (it lands with the operator scripts).
- **Trial plan limits (confirmed as placeholders by the owner, 2026-10-22, D-071):** they stay placeholders for now (`maxItems` 500, `maxMembers` 10, `maxImportFileMb` 10, `maxStorageMb` 1024); `maxImportRows` 5000 and `maxCustomFields` 25 follow the docs. The default unit list was replaced by the owner's 52-unit list with per-unit precision (D-049). `defaultTimezone` is seeded but unused (the browser supplies the timezone, D-035).

### D-049 — Units carry a default precision; list cap 100; "Other" units in the item form (owner, 2026-10-19)

- **Shape (owner chose option A):**
  - `platformConfig.defaultUnits` and `companies.settings.units` are lists of `{ label, precision }` (`unitSchema`, strict).
  - `label` is NFKC- and whitespace-normalized, 1–40 characters.
  - `precision` is an integer 0–3 (`precisionSchema`, D-007). It is the **default** an item gets when it picks that unit.
  - Items keep their own `precision`, so changing or removing a unit later never rewrites existing items or movements.
- **List rules:** 1–100 units (was 50, D-046), with labels unique ignoring case after normalization (`unitListSchema`). The same rules apply to the config default list and to each company's list. Config that breaks them (including the old string-array shape) makes `createCompany` fail closed (D-031, D-048).
- **Amended by D-070 (2026-10-22):** new companies start with eight units (each, pair, box, pack, case, roll 0; kg 3; litre 2). The settings page no longer edits units; a company's list grows only through the item form's "Other". Existing companies keep their lists.
- **Default list (until D-070):** the owner's 52 units, seeded from `scripts/seed/config.json` and editable data (no code change to alter it). The JSON stores them in the owner's group order, but the groups are not stored.
  - Count: each, piece, pair, set, dozen, kit
  - Packaging: pack, box, case, carton, pallet, bundle, bag, tray, bin
  - Rolls and sheets: roll, sheet, ream, spool, coil, panel, board
  - Containers: bottle, can, tube, jar, cartridge, drum, tank
  - Shapes: bar, rod, pipe
  - Length: mm, cm, m, in, ft, yd
  - Area: sq in, sq ft, sq m
  - Volume: ml, L, fl oz, gal, cu ft, cu m
  - Weight: g, kg, oz, lb, tonne

  Precision is 0 for all count, packaging, rolls, containers and shapes units, and for mm, ml and g. The rest: cm 1, m 2, in 2, ft 2, yd 2; all three area units 2; L 2, fl oz 1, gal 2, cu ft 2, cu m 3; kg 3, oz 1, lb 2, tonne 3.

- **"Other" units (Phase 3 item form; recorded in PRODUCT_SPEC FR-INV-03a and IMPLEMENTATION_PLAN Phase 3):**
  - "Other" is the last option of the unit dropdown and is never stored. Choosing it shows a text box for the label and asks for a precision (default 0).
  - The label is validated: trimmed, ≤ 40 characters, no control characters, unique ignoring case.
  - The server adds `{ label, precision }` to the company's unit list in the same transaction as the item write, subject to the 100-unit cap.
  - Custom labels are sanitized on export like any other cell (FR-LIFE-05).
  - **Confirmed (owner, 2026-10-22, D-071):** a typed label that matches an existing unit ignoring case uses that existing unit (and its list precision as the default) instead of failing. At the cap, the item write is refused with a stable error, and nothing is written.
- **Control characters:** done. The shared `unitLabelSchema` rejects control and format characters, and labels that start like a spreadsheet formula (D-067), so seeded and custom labels follow one rule.

### D-050 — Phase 1 task 6: Firestore rules v1; plans server-only; verified email for every client read (owner, 2026-10-19)

- **Plans are not client-readable** (owner instruction for task 6). This supersedes "R(any signed-in user)" in DATABASE_SCHEMA §3.26 and §8: like `platformConfig` (D-040), `plans/*` has no client access, and the UI gets plan details (names, limits) from callables. The registry entry is `read: 'none'`, and the unused `'signed_in'` read level is removed.
- **Every allowed client access requires a verified email** (`request.auth.token.email_verified == true`), including reading your own profile. Unverified users have nothing to read anyway: they cannot create or join a company (FR-AUTH-02), and the web app's only Firestore read (`CompanyGate`'s member document) sits behind `RequireAuth`, which already sends unverified users to `/check-email/`.
- **Rules** (`firebase/firestore.rules`): one `match` block per registry path, granting exactly its read intent.
  - `users/{uid}` and its `memberships`: self only.
  - `companies/{cid}` and `members`: active member.
  - `billing` and `auditLog`: active manager.
  - `plans` and `platformConfig`: explicit `if false`.
  - Membership means `members/{uid}` exists with `status == 'active'` and a role of exactly `employee` or `manager`. It is re-read on every request, so removal and demotion apply to the next read.
  - Custom token claims are never consulted.
  - Unmatched paths and every collection-group query are denied by default.
  - The only client write is the self-update of `users/{uid}`: affected keys only within `displayName`, `lastCompanyId`, `locale`, `updatedAt`; `updatedAt == request.time`; `displayName` a string of 1–80 characters with no leading or trailing whitespace; `lastCompanyId` 32 lowercase hex; `locale` a BCP-47-like tag. Create and delete are denied (`ensureProfile` creates the profile, D-033). The rules cannot apply the NFKC normalization the server does; the server re-normalizes names where it snapshots them.
- **Storage rules** stay deny-all until Phase 3. **`firestore.indexes.json`** stays empty: the only Phase 1 client query (own memberships filtered by `status`) needs only automatic single-field indexes.
- **Tests:**
  - `tests/rules/firestore-rules.test.ts` is driven by the registry. Every registered path has concrete documents in both companies, and every actor gets, lists, creates, updates and deletes them; expected outcomes are derived from the registry's access intent.
  - Actors: SECURITY §4, plus Bob with an unverified email and Alice with no `email_verified` claim.
  - A coverage test fails if the rules file has a `match` block that is not a registry path, or the reverse.
  - Specific cases: removal and demotion, an unknown role, forged claims, self-update allowed and denied fields, cross-company lists, collection-group queries, and unregistered paths.
  - `tests/rules/storage-rules.test.ts` keeps the Storage deny-all checks from the Phase 0 test, which it replaces.
- **Task 7 overlap:** the actor fixtures and the registry coverage test that IMPLEMENTATION_PLAN puts in task 7 now exist. What remains for task 7 is the CI artifact (the rules coverage report, TEST_STRATEGY §4).

### D-051 — Separate dev and test emulators (owner, 2026-10-19)

- **Problem:** `pnpm dev:emulators` and `pnpm test:emulators` used the same ports and the same project, so the owner could not run the app while tests ran.
- **Dev unchanged:** `firebase.json` and `demo-pilotbin` keep the same ports. The CLI defaults dev already used (hub 4400, logging 4500, Firestore websocket 9150, Eventarc 9299, Cloud Tasks 9499) are now written explicitly, so the isolation check sees every port; the values are the same, so behaviour is identical. `apps/web/.env.local` and `pnpm seed:emulator` keep working.
- **Tests:** `firebase.test.json` uses dev + 1000 for every port, and the emulator UI is off. Dev UI + 1000 = 5000, which macOS's AirPlay receiver normally holds, and tests don't need the UI. The project is `demo-pilotbin-test`, defined once as the `.firebaserc` alias `emulator-tests`; `test:emulators` passes `--project emulator-tests`.
- **One source of truth:**
  - Test ports exist only in `firebase.test.json`. The Firebase CLI reads only literal JSON, so that file is the source rather than a generated copy.
  - `tests/support/emulators.ts`, the isolation check, and the browser-check tooling all read it.
  - The test project ID exists only in `.firebaserc`.
  - The web app's dev defaults stay in `setup.ts` (tested against `firebase.json`). New optional `NEXT_PUBLIC_EMULATOR_{AUTH,FIRESTORE,FUNCTIONS}_PORT` overrides let the browser checks target the test emulators; they are refused outside emulator mode.
- **Guards:**
  1. `scripts/check-emulator-isolation.mjs` runs first in `test:emulators`. It fails if:
     - a test port equals a dev port
     - a port clashes within one set
     - a test port is left to a CLI default
     - the test UI is on
     - the test project equals the dev project or lacks `demo-`
  2. `assertProjectIsDemo()` in every suite refuses unless `GCLOUD_PROJECT` is the test project and every emulator host the CLI exported matches `firebase.test.json`.
  3. The existing `demo-` guards (`assertSafeRuntime`, the probe's runtime guard, `seed-config.mjs`, the web's `resolveFirebaseSetup`) check only the prefix, so they hold for both IDs. Unit tests now cover both.
- **Proven side by side (2026-10-19):**
  - With `pnpm dev:emulators` running and seeded (a dev user, a marker document, the config), `pnpm -w test:emulators` passed 444/444 with no port warnings.
  - Sampled listening ports showed the two sets on disjoint ports. The only other ports were OS-assigned ones (Functions discovery, JVM internals).
  - The dev data was byte-identical afterwards, and dev still served `ping`.
  - The browser checks, now on the test emulators, also passed alongside dev.
- **Known side effects:** `test:emulators` rebuilds `functions/lib`, which the dev Functions emulator serves from, so dev reloads once (same code). Both sets write the same `*-debug.log` files in the repo root.

### D-052 — Phase 1 task 7: rules-coverage artifact and gate; Storage stays deny-all (2026-10-19)

- **Artifact:** the last test in `tests/rules/firestore-rules.test.ts` fetches the test Firestore emulator's coverage (`/emulator/v1/projects/<test project>:ruleCoverage` and `.html`; address and project from `firebase.test.json` and `.firebaserc`, D-051). It writes `coverage/rules/firestore-rules-coverage.json`, `firestore-rules-coverage.html` and `summary.json` (gitignored).
- **CI:** the emulators job uploads `coverage/rules/` as `firestore-rules-coverage`. It uses `actions/upload-artifact` v7.0.2, pinned to commit `cf430e030ddbb5b0abf93d22962f4752f3646cd9` (released 2026-10-07, at least 7 days old), with `if: always()`, `if-no-files-found: error` and 30-day retention. A failing run is still inspectable; a run that produced no report fails.
- **Gate (beyond archiving):** the coverage test fails unless every boolean rules expression was evaluated both true and false, and every `allow` with a non-constant condition was evaluated. Constant `if false` rules never appear in the emulator's report and deny by definition. A new rule or clause therefore needs tests for both outcomes. Achieving it took two more cases: the `is string` checks on `lastCompanyId` and `locale` had only ever been true. The gate logic has its own tests on synthetic reports (`tests/rules/rules-coverage-gate.test.ts`). Current numbers: 126 expressions evaluated; all 52 boolean ones seen both ways.
- **Storage:** `firebase/storage.rules` stays a single `allow read, write: if false` until Phase 3 (D-023); only its comment changed. `tests/rules/storage-rules.test.ts`:
  - checks the file holds exactly that one rule
  - seeds real objects through the admin path, so the denials come from the rules
  - has a verified member, Mallory (forged claims) and Anon try to download, read metadata, overwrite, update metadata, delete, create and list on company, import, export, user and root paths
  - confirms the objects are unchanged afterwards

  No Storage coverage is archived: I found no rules-coverage endpoint for the Storage emulator (not proven absent), and its only rule is a constant deny, which would not appear in a coverage report anyway.

### D-053 — Preparing the first cloud deploy: cloud-dev web mode, one functions region (owner, 2026-10-19)

- **Project:** `pilotbin-dev` exists in `northamerica-northeast2`, with Firestore, Storage, Email/Password, Google and email enumeration protection. `.firebaserc` already mapped `dev` → `pilotbin-dev` (since Phase 0); `default` → `demo-pilotbin` and `emulator-tests` → `demo-pilotbin-test` are unchanged.
- **Cloud-dev web mode:** `pnpm dev:web:cloud` runs `apps/web/scripts/with-cloud-env.ts next dev`.
  - The launcher reads the public web config only from `apps/web/.env.cloud.local` (gitignored by `.env.*`; template in `.env.example` §3).
  - It accepts only the `NEXT_PUBLIC_*` names declared in `apps/web/env.d.ts`, so a typo or a server credential is refused, and it requires `NEXT_PUBLIC_USE_EMULATORS=false` and an App Check site key.
  - It sets every other known variable to empty. Next.js fills a variable from `.env.local` only when it is absent from `process.env`, so nothing leaks in from emulator mode; empty optional variables now count as unset.
  - It puts the web package's `node_modules/.bin` on `PATH`.
  - Verified with a real `next build` through the launcher, with emulator values planted in a temporary `.env.local`: only the cloud values were inlined.
  - Firebase web API keys are public identifiers, not secrets, but the real values still stay out of the repo by convention. `messagingSenderId` and `measurementId` are not used (no FCM, no Analytics) and are refused. **Amended 2026-11-25 (D-209):** `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` is now read, for Analytics after consent; `messagingSenderId` is still refused.
- **Guards, kept and tightened** (`resolveFirebaseSetup`):
  - Emulator mode still needs `APP_ENV=local` and a `demo-` project.
  - Cloud mode still refuses `demo-` projects and requires the App Check site key (fail closed, D-043).
  - New: `APP_ENV=local` without the emulators is refused, and cloud mode refuses an emulator host as well as emulator ports.
  - Consequence: cloud-dev mode cannot start until the web app is registered with App Check (runbook check 2). This is deliberate, not weakened.
- **One functions region:** `FUNCTIONS_REGION = 'northamerica-northeast2'` now lives in `packages/shared` (`constants/region.ts`).
  - Functions re-export it.
  - The web app uses it directly, so `NEXT_PUBLIC_FUNCTIONS_REGION` is removed (a leftover value in an `.env.local` is ignored).
  - The emulator tests import it.
  - A functions test asserts every exported function registers as 2nd gen in exactly that region.
  - The region is not environment-specific (D-011), so it is a constant, not configuration.
- **Deploy commands, the region checks, and the five cloud-only checks:** `docs/CLOUD_DEV_RUNBOOK.md`. Nothing was deployed. No `--dry-run` was run either: it needs the owner's login and may enable APIs on the project.

### D-054 — Unexpected-error logging: allowlisted, scrubbed error fields (owner, 2026-10-19)

- **Why:** `ensureProfile` returned 500 on `pilotbin-dev` and Cloud Logging showed only "Unexpected callable error" with no cause, because `logUnexpected` logged the error type alone.
- **What `logUnexpected` logs now** (`functions/src/core/logger.ts`), and nothing else:
  - `operation` and `requestId`.
  - `errorName`, only if it looks like a class name; otherwise `object`. For a non-object, its `typeof`.
  - `errorCode`: an integer (gRPC/Firestore status, e.g. 5, 7), or a short string code (e.g. `auth/user-not-found`) that carries no ID-like word.
  - `errorMessage` (also for a thrown string), scrubbed, then truncated to 200 characters. The scrubber replaces:
    - the caller's uid and company ID wherever they appear as a whole word, whatever their shape;
    - emails (any word with `@`), JWTs, `Bearer`/`Basic` credentials and base64 runs of 40+ characters;
    - anything containing `/` (document paths, resource names, URLs);
    - words of 16+ ID characters that contain a digit or mixed case (uids, company IDs, auto IDs, UUIDs);
    - control characters, with spaces.
- **No longer in this entry:** `uid` and `companyId`. The entry is correlated with the request by `requestId` only. No other property of the error (`details`, `metadata`, `stack`, `cause`) is read, and request payloads never reach it.
- **Limit:** a secret with no recognisable shape (e.g. a plain-word password in a message) would still be logged. Error messages must not contain secrets in the first place (SECURITY §13).

### D-055 — Admin SDK: initialize the default app by name (fix, 2026-10-20)

- **Symptom:** on `pilotbin-dev`, sign-in created the Auth user but no `users/{uid}`; every `ensureProfile` call returned 500. With D-054 logging, the cause showed as `app/no-app` ("The default Firebase app does not exist").
- **Cause:**
  - In the cloud, firebase-functions verifies the callable's ID token and App Check token with its own named app, `__FIREBASE_FUNCTIONS_SDK__`, before the handler runs.
  - `db()` initialized the default app only when `getApps()` was empty, so it skipped initialization and `getFirestore()` found no default app.
  - The emulator does not verify tokens (D-044), so that app never existed there and no test saw the failure.
- **Fix:** `db()` (`functions/src/core/admin.ts`) initializes the default app unless one named `[DEFAULT]` exists. A unit test creates the firebase-functions app first and calls `db()`; reverting the fix makes it fail. This also fixes `createCompany`, which uses the same `db()`.
- **Existing Auth users** without a profile get one on their next sign-in after the fixed functions are deployed: `ensureProfile` is idempotent and the web app calls it on every token event.

### D-056 — Phase 1 task 8: onboarding, company switcher, design system (owner, 2026-10-20)

- **Design system:** `docs/design/DESIGN_SYSTEM.md`, option A (mostly blue, purple accents).
  - The tokens are Tailwind v4 `@theme` variables in `apps/web/app/globals.css`, with dark values under `prefers-color-scheme`. Components use token utilities, never raw hex.
  - The focus ring is two-tone (white inside and near-black outside in light mode; near-black inside and amber outside in dark mode), never brand-coloured.
  - Status colours are semantic (green, amber, red; info is neutral slate).
  - System fonts, a 4 px grid, 48 px controls. No new dependencies.
- **Routes (owner's decisions):**
  - `/onboarding/` routes automatically: no companies → the create form; exactly one → `companyHref(id, 'dashboard')`; several → the picker.
  - The new `/companies/` is the company switcher: always the picker (or the create form with none), with "Create another company" behind a disclosure.
  - The `/c` shell (inside `CompanyGate`) reads `companies/{cid}` for the name and links to `/companies/`.
- **Membership list:** read from `users/{uid}/memberships` (self-read, D-050). Each document is parsed with `membershipMirrorDocSchema`; only active entries whose document ID equals `companyId` are listed. This is a convenience only: the gate re-reads `members/{uid}` and the rules decide access.
- **Verified email:** both pages render under `RequireAuth` (verified). An unverified user is sent to `/check-email/` before anything is read. The callable and the rules enforce verification on their own.
- **Idempotent create:**
  - The form sends only `{ name, timezone, requestId }`; the time zone comes from the device, falling back to `UTC`.
  - The `requestId` is made on the first submit and kept in `sessionStorage` per uid (in memory if storage is blocked) until a success. Retries, including after a reload, reuse it, so the server returns the existing company (D-034).
  - It is tied to the normalized name. The same name reuses it; a different name gets a new one. Otherwise a leftover id from an attempt that succeeded on the server (but whose response was lost) would make the next, different company return the old one. The browser check found this.
  - Editing the name after an ambiguous failure therefore counts as a new company. Both companies would then exist and both show in the picker.
  - A ref plus the form's own pending flag ignore a second submit while one is in flight. React Hook Form's `isSubmitting` is not used for this: an ignored submit resets it early.
  - The result is parsed with `createCompanyResultSchema` before use.
- **Failure codes:**

  | Code                                                                           | What happens                                                                                                                           |
  | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
  | `COMPANY_LIMIT_REACHED`                                                        | The form is replaced by a friendly limit message. The cap value is never shown, and `ensureProfile` is unchanged (owner's decision 1). |
  | `EMAIL_NOT_VERIFIED`                                                           | Token refresh, then `/check-email/`, or the retry message if the refreshed token is verified.                                          |
  | `UNAUTHENTICATED`                                                              | Sign out, then `/login/`.                                                                                                              |
  | `INVALID_INPUT`, `EMAIL_REQUIRED`, `RATE_LIMITED`                              | Each has its own plain message.                                                                                                        |
  | `PERMISSION_DENIED`, `INTERNAL`, network, timeout, App Check, anything unknown | One retry message: "Trying again won't create it twice."                                                                               |

  Messages never contain a code or the server's wording.

- **Error format:** the Firebase client (firebase 13) delivers the code with the HTTP status appended (`COMPANY_LIMIT_REACHED [400]`). The parser accepts exactly `CODE` or `CODE [NNN]`, and nothing embedded in other text. The browser check against the emulators found this; the unit fixtures had assumed the bare code.
- **Lost response on `/onboarding/`:** if the server created the company but the response was lost, the live membership list shows the new company, and `/onboarding/` opens it. No retry is needed.
- **Restyled:** `/login/`, `/signup/`, `/reset-password/`, `/check-email/` and the access screens. Only classes changed (and the `FormAlert` element). Their existing tests pass unchanged.
- **Deferred:** `lastCompanyId` (owner's decision 4). The company time zone becomes editable in settings (Phase 2 task 5).
- **Not covered:** the trial length is not shown on the create screen, because `trialDays` is server-only config (D-040). Since D-057 the copy is neutral: "New companies include a free trial for first-time users."

### D-057 — One trial per person; a deleted company returns its slot but not its trial (owner, 2026-10-20)

- **Trial claims.**
  - A new server-only collection, `trialClaims/{claimId}`. Rules deny every client read and write; it is in the collection registry and the rules matrix.
  - Two claims are recorded per company creation:
    - `v1_e_<HMAC-SHA256(key, "email:" + normalized email)>`
    - `v1_u_<HMAC-SHA256(key, "uid:" + uid)>`
  - Fields: `{ kind, keyVersion, firstClaimedAt, lastClaimedAt, claimCount }`. Never the email, the uid or a company ID.
  - Claims are not deleted with a company or an account.
- **Normalisation** (only the verified token email is used):
  - NFKC, trimmed, lower-case;
  - a `+tag` in the local part is removed for **every** domain;
  - for `gmail.com` and `googlemail.com`, dots in the local part are removed and the domain becomes `gmail.com`.

  Accepted risk: two different people at a domain that treats `+` literally could share a claim. The second would get the repeat trial, and the owner can extend it by hand.

- **Key:** `TRIAL_CLAIM_HMAC_KEY` in Secret Manager.
  - Bound only to `createCompany` (and the test probe).
  - At least 32 characters, or the call fails closed.
  - The emulators use a public key from `.secret.local` (`scripts/write-emulator-secrets.mjs`, gitignored, not deployed), which the code refuses outside the emulator.
  - Rotating the key effectively resets trial history (old claims no longer match). Rotate only if the key leaks.
- **In `createCompany`, one transaction:**
  1. A retry with the same `requestId` returns the existing company before any trial logic, so retries never touch claims.
  2. Both claims are read with the config, plan and profile.
  3. The trial is a **repeat** if either claim exists, **or** if `companiesCreatedCount > 0`. That second condition covers creators from before claims existed, so no backfill is needed.
  4. A repeat gets `platformConfig.repeatTrialDays` (required, 0–365, at most `trialDays`; seeded 0); a first trial gets `trialDays`.
     - **0 days:** `trial_expired`, with `trialEndsAt = trialStartedAt`, and `accessMode` hint `read_only`. The company can still read and export.
     - **More than 0:** `trialing` for that many days.
  5. Both claims are written in the same transaction. A failure anywhere leaves no claim (tested with the fault probe). Concurrent first creations conflict on the claim documents, so exactly one gets the first trial (tested).
- **Audit:** the `company.created` metadata records `trial: 'first' | 'repeat'` and the days granted.
- **Extending a trial during the beta:** `pnpm operator extend-trial` (D-069), which is audited. (Before it existed, this was a console edit.)
- **Slot return and restore (Phase 8; rules decided now):**
  - **Slot returned:** at the **start** of the grace period. The deletion request lowers the creator's `companiesCreatedCount` (`createdBy`, not the requesting manager) in the transaction that sets `deletion_pending`. It never goes below 0, and is skipped if the creator's account is gone.
  - **Restore during grace:** re-takes the creator's slot in the same transaction. Without a free slot it is refused with `COMPANY_LIMIT_REACHED` and the company stays pending ("To restore this company, its creator needs a free company slot. Deleting another company frees one immediately."). No data is lost before the purge.
  - **The trial is never returned:** claims are untouched by deletion and restore.
  - The test list is in IMPLEMENTATION_PLAN Phase 8.
- **Retention and privacy** (U-005):
  - A keyed hash of an email is pseudonymous personal data under PIPEDA and Law 25, because we hold the key.
  - **Purpose:** preventing repeated free trials.
  - **Kept:** after company and account deletion.
  - **Retention:** 3 years after `lastClaimedAt`. A cleanup job is on the pre-launch list.
  - **Location:** Canada (`northamerica-northeast2`).
  - **Access and erasure:** a record can only be found from an email the person gives us.
  - The privacy policy must say all of this.
- **Config rollout:** `repeatTrialDays` is required, so a deployed project without it refuses company creation (fail closed, D-031). The seed script gained `--add-missing` and `--set <key>` to add it without `--overwrite`.

### D-058 — Managers edit the company profile with `updateCompany` (owner, 2026-10-20)

- **Amended by D-070 (2026-10-22):** phone and address are removed. The profile is name and time zone only; `updateCompany` refuses `phone` and `address` (`INVALID_INPUT`). The phone and address details below are history.
- **Callable:** `updateCompany`, class `write` (D-059), company-scoped with `manage_settings`, so managers only. Employees, removed members and non-members get the uniform `PERMISSION_DENIED`.
- **Input:** `{ companyId, expectedVersion, changes }`, strict at both levels.
- **Editable fields** (the owner's choice):
  - `name` (shared `companyNameSchema`);
  - `timezone` (IANA);
  - `phone` (3–30 characters: digits, spaces, `+ ( ) - .`, optional `ext`/`x` extension);
  - `address` (`line1` ≤ 100, `line2?` ≤ 100, `city` ≤ 60, `region?` ≤ 60, `postalCode?` ≤ 12, ISO 3166 two-letter `country`).

  `null` clears `phone` or `address`. All text is NFKC-normalised, whitespace-collapsed and trimmed; control and format characters are refused. Since this change, the company name refuses them too, which also tightens `createCompany`.

- **Not editable:** everything else, including ID, creation date, creator, plan, status, access mode, deletion, settings, version, counters, members and billing. Any unknown key is `INVALID_INPUT`.
- **Not added:** `currency` and `businessType` (owner's decision; nothing in the MVP uses them).
- **Concurrency and retries:**
  - If every requested value is already stored, the call returns `{ version, changed: false }` and writes nothing, so a retry after a lost response is a success.
  - Otherwise the stored `version` must equal `expectedVersion`, or the call fails with `STALE_VERSION` (`aborted`).
  - The write bumps `version` and `updatedAt`. The resulting document is validated against `companyDocSchema` before writing.
- **In the transaction:** role re-check, entitlement re-check, company read, and on rename the active members' membership mirrors (`companyName`, DATABASE_SCHEMA §3.2); removed members' mirrors are left alone. Then the write and the audit entry.
- **Audit:** one `company.updated` entry per call, with `changedFields`, and `nameFrom`/`nameTo` and `timezoneFrom`/`timezoneTo` when those changed. **Phone and address values are never logged** (personal data for a sole trader; the audit log is permanent), only their field names.
- **Not built yet:** the settings screen (Phase 2 task 5).

### D-059 — The access-mode resolver is pulled forward from Phase 2 (owner, 2026-10-20)

- **Resolver:** `resolveAccessMode(subscription, now)` in `packages/shared` implements the ARCHITECTURE §7.2 table. Anything a rule needs that is missing resolves to `read_only`. The webhook tolerance is a parameter (default 72 h) until Stripe brings its config value.
- **Class policy:** `CLASS_ACCESS` implements §7.3.
- **Wrapper:** the Phase 1 "account-only" step is replaced by `resolverEntitlement`.
  - Any class other than `account` must be company-scoped (refused at definition time).
  - After `withCompanyContext`, the wrapper reads `companies/{cid}/billing/subscription`, resolves the mode and refuses with `ENTITLEMENT_READ_ONLY` or `ENTITLEMENT_BLOCKED` (`failed-precondition`).
  - A missing or malformed subscription fails closed (`INTERNAL`).
- **Write services re-check inside their transaction** (`reverifyEntitlementInTransaction`), as they do for the role, so a trial ending mid-request cannot slip through.
- The test probe keeps a no-op step, because its tenant fixtures have no subscription. Entitlement is tested through `updateCompany` and unit tests.
- **Still Phase 2:** `getEntitlement`, plan limits, the `sweepTrials` scheduler and the trial banner.

### D-060 — Phase 1 task 9: rules `get()` cost measured on the emulator; acceptable (R-06) (2026-10-20)

- **Billing basis** (Firestore pricing and rules docs, read 2026-10-20):
  - Rules are evaluated once per request; for a query, once per query, not per result.
  - Each dependent document is billed once per request, however often the rules reference it.
  - Reads are billed even when the rules deny the request.
  - Listeners are re-evaluated (and charged) when results change, when a dependent document changes, after reconnecting, and after a rules update.
- **Structure (asserted by `tests/rules/rules-get-cost.test.ts`):** every `get`/`exists` call in `firestore.rules` targets one document: the caller's own `companies/{cid}/members/{uid}`. The three to four calls in `activeMember`/`activeManager` therefore cost at most **one dependent read per request**.
- **Measured on the test Firestore emulator** (firebase-tools 15.34.0), from rules-coverage counters: member-document lookups per request.

  | Request                                                                                         | Results | Member lookups                           |
  | ----------------------------------------------------------------------------------------------- | ------- | ---------------------------------------- |
  | `users/{uid}` get, `memberships` list (self)                                                    | 1       | **0**                                    |
  | `companies/{cid}` get (employee); own `members/{uid}` get; `billing/subscription` get (manager) | 1       | **1**                                    |
  | `members` list (employee)                                                                       | 3 / 50  | **1 / 1**                                |
  | `auditLog` list (manager)                                                                       | 1 / 50  | **1 / 1**                                |
  | Denied: non-member, cross-tenant manager, employee reading billing                              | 0       | **1**                                    |
  | Denied: unverified email                                                                        | 0       | **0** (short-circuits before the lookup) |

  The test writes the table to `coverage/rules/get-cost.json`, so it ships with the CI rules-coverage artifact.

- **Billed reads per request, from those numbers and the billing basis:**
  - a company-scoped single-document get costs 2 (the document plus the member document);
  - a list of N results costs N + 1 (at least 1 + 1 when empty);
  - self paths add nothing.

  So the overhead is +100 % on single-document reads, about +2 % on a 50-row list, and constant per listener evaluation.

- **Decision: acceptable for Phase 1 and the private beta.** No membership claim cache (D-004 stays). Revisit if per-document gets or listener re-evaluations dominate a hot screen, for example item detail in Phase 4 or stock listeners in Phase 5.
- **Regression guard:** a rules change that adds a second dependent document fails the test, as does one that moves the email-verified check after the lookup or does a lookup per result. All three were mutation-checked.
- **Only measurable after a cloud deploy** (on `pilotbin-dev`, via the usage dashboard or the Cloud Monitoring metric `firestore.googleapis.com/document/read_count`):
  - the actual billed read counts;
  - whether a read of one's own member document is billed once or twice (the requested and the dependent document are the same);
  - read charges for denied requests;
  - listener re-evaluation charges over a real session;
  - rules-evaluation latency. Emulator latency is meaningless.

  The emulator does not bill and does not report reads.

- **Related, not rules:** callables use the Admin SDK and are not subject to rules. Each company-scoped write callable reads the member and subscription documents twice: once in the wrapper and once in its transaction (D-059). That's 4 reads, plus the company document for `updateCompany`. This is derived from the code, not measured.

### D-061 — Plan tiers and member counting (owner, 2026-10-20)

- **Tiers:** `plans/trial` (active) plus two **inactive placeholders**, `plans/starter` and `plans/business`, so plan lookups and overrides work across tiers before pricing exists (U-012).
  - **"Inactive"** means "not offered for new subscriptions". An existing subscription on an inactive plan keeps its limits.
  - The placeholder limits are not real prices or limits; they'll be confirmed with Stripe (Phase 11).
- **Limits** come from the subscription's plan (`billing/subscription.planId` → `plans/{planId}.limits`), with `subscription.limitOverrides` taking precedence per key (operator scripts set them; D-016).
  - A missing or malformed subscription or plan **refuses the operation and writes nothing** (fail closed, D-031).
- **`maxMembers` counts active members plus pending invites,** so a company can't over-invite.

### D-062 — Rate limits: Firestore counters with TTL, limits in config (owner, 2026-10-20)

- **Mechanism:** the Phase 1 stub (D-037) is replaced in slice 2a by fixed-window counters in Firestore, one document per (key, window), with an `expiresAt` field and a Firestore TTL policy to delete old windows. Counting in each instance's memory would not add up across function instances.
- **Limits** live in `platformConfig.rateLimits`. Starting values:
  - `writesPerMinutePerUser` 60;
  - `companyCreationsPerHourPerUser` 5;
  - `invitesPerDayPerCompany` 20.

  A request over a limit gets `RATE_LIMITED`.

- **Seeded now** (slice 1), optional in the config schema until slice 2a reads them, then required.
- **Built as D-066** (slice 2a); `rateLimits` is now required in the config schema.

### D-063 — Invitations (owner, 2026-10-20)

- **Delivery:** by link only (no email provider yet, U-011). The manager copies the link.
- **The link** carries a random 256-bit single-use token. Only its SHA-256 hash is stored (`invites.tokenHash`).
- **Expiry:** 7 days (`platformConfig.inviteExpiryDays`).
- **Email binding:** bound to the invited email in its exact lower-case form; the trial normalisation (D-057) is not used for access. Acceptance requires the caller's **verified** token email to match.
- **Re-inviting** a removed member is allowed. Both roles can be invited.
- **Inviting a manager** requires a recent sign-in (D-064).
- **Built as D-067** (slice 3).

### D-064 — Recent sign-in for sensitive member actions (owner, 2026-10-20)

- **Rule:** the ID token's `auth_time` must be within **5 minutes** (`platformConfig.recentSignInMinutes`) for:
  - changing a member's role;
  - removing a member;
  - inviting a manager.

  Company deletion (Phase 8) follows the same rule.

- **Otherwise** the call is refused with a code that tells the UI to ask the user to sign in again (added with the member callables).

### D-065 — Trial banner and `sweepTrials`; "employee policy" dropped (owner, 2026-10-20; confirmed 2026-10-22)

- **Banner:** shown from **7 days** before `trialEndsAt` (`platformConfig.trialBannerDays`), and always while the company is read-only.
- **`sweepTrials`:** a scheduled function running **hourly** in `northamerica-northeast2`. Cloud Scheduler supports that region ("Toronto, Ontario, Canada", Cloud Scheduler locations page, checked 2026-10-20). It only updates `status`/`accessMode` and emits events: access is already enforced without it (D-059).
- **"Employee policy":** the plan mentions it twice:
  - Phase 2 task 5 ("settings page (name, timezone, units, employee policy)");
  - Phase 4 task 2 ("`adjustStock` (…, negative-stock rule, employee policy)").

  Nothing in PRODUCT_SPEC, DATABASE_SCHEMA, ARCHITECTURE or SECURITY defines it. Employee permissions are fixed by the role matrix (PRODUCT_SPEC §2), and the only stock-related company setting is "allow negative stock" (FR-STK-05). **Dropped everywhere (owner, 2026-10-22, D-071):** from the settings page and from Phase 4 task 2. `adjustStock` applies the role matrix and the negative-stock rule only.

### D-066 — Rate limiting: design and failure handling (owner, 2026-10-20)

Phase 2 slice 2a. Implements D-062 and supersedes the D-037 stub.

- **Counters:** `rateLimits/{limit}:{subject}:{windowIndex}`, a top-level, server-only collection (rules deny all client access). Fields: `limit`, `subject`, `windowStart`, `count`, `expiresAt`.
- **Windows:** fixed and UTC-aligned (`windowIndex = floor(now / windowMs)`): one minute, one hour, one UTC day. A burst at a window boundary can reach up to twice a limit across two windows; accepted.
- **Keys:** only the verified uid (`u:<uid>`) or the verified company ID (`c:<companyId>`), both format-checked. Never anything the caller sent, never custom claims.
- **Three limits** (values in `platformConfig.rateLimits`, D-062):
  - `writesPerMinutePerUser`: **every authenticated call to any callable shares one per-user budget**, read-style callables included. The name is historical; it is a per-user call budget. Calls without a token (public `ping`) are not counted.
  - `companyCreationsPerHourPerUser`: companies actually created. A same-`requestId` retry returns the existing company and is not counted.
  - `invitesPerDayPerCompany`: invitations actually created, counted after the membership check (used by `inviteMember`; tested now through the test probe `probeCompanyQuota`).
- **Where the per-user check runs:** in the callable wrapper, right after the auth check and **before input validation**, in its own small transaction. Invalid and denied requests therefore count. A refused request only reads, so it does not increment the counter.
- **Where the other two run:** inside the business transaction, read before and written with the business writes. A counter failure fails the whole operation (fail closed).
- **Per-user limiter failures (owner amendment):**
  - **Contention** (`ABORTED`, including retries exhausted) is treated as **over the limit**: `RATE_LIMITED`. A parallel burst from one user can never get past the limit; a burst under the limit may see some calls refused.
  - **Infrastructure errors** (`UNAVAILABLE`, `DEADLINE_EXCEEDED`) **fail open**: the call proceeds and an ERROR log records the `requestId`, operation and error code.
  - **Missing or malformed config**, or a malformed counter document: `INTERNAL` (fail closed, D-031).
  - Anything else propagates as `INTERNAL`.
- **Log entry:** a refused call logs `callable rejected` with `errorCode: RATE_LIMITED`, `reason: "count"` (the window was full) or `"contention"`, and `limit` (the limit's fixed name). Like every rejection log, it also carries the `requestId`, the operation and the `uid`, and never an email. The wrapper drops any other reason value, so a free-text reason (such as a counter ID) can never reach the log through `reason`. Owner amendments, 2026-10-20.
- **Client response:** `RATE_LIMITED` (`resource-exhausted`) with `details: { retryAfterSeconds }`, a whole number from 1 to 86,400: the seconds until the window ends. This is the only error that carries details; the wrapper drops details on every other code. The create-company form says "Too many attempts. Try again in N seconds/minutes."
- **Cost on the hot path:** one counter read and one write per authenticated call. Config is cached for 60 s per function instance, so a limit change takes up to a minute to apply everywhere (no cache in the emulator, so tests can change limits).
- **Indexes:** single-field index exemptions for every `rateLimits` field (no queries; avoids index writes and hot-spotting on sequential values).
- **Cleanup:** a Firestore TTL policy on `rateLimits.expiresAt` (window end + 1 day). TTL deletes within about a day of expiry; an undeleted counter is harmless because a new window uses a new document. **The TTL policy is set per project in the console or with gcloud** (runbook); it is on the pre-launch checklist for production. _Since D-164, `firestore.indexes.json` also declares it._
- **Tests:** unit tests of the limiter (fake Firestore: contention, infrastructure, other errors, config, cache), the wrapper order, `createCompany` failing closed, the client message; emulator tests of the limits, shared budget, invalid and denied calls counting, a parallel burst, parallel creations, idempotent retries, the per-company quota and a missing config. Mutation-checked.

### D-067 — Members, invites and company settings: design (owner, 2026-10-20)

Phase 2 slice 3 (tasks 3, 4 and 8). Backend and rules only; the `/invite/` page and the members and settings UI are the next slice (task 5).

- **Callables and classes:**
  - `inviteMember`: `write`, manager (`manage_members`).
  - `revokeInvite`: **`account`**, manager.
  - `acceptInvite`: `account`, any signed-in user, not company-scoped.
  - `updateMemberRole`: `write`, manager.
  - `removeMember`: **`account`**, manager.
  - `leaveCompany`: `account`, any member.
  - `updateCompanySettings`: `write`, manager (`manage_settings`).
  - `getEntitlement`: `billing`, any member.

  `revokeInvite` and `removeMember` are `account` because they only reduce access, so a manager of a read-only or blocked company can still remove a member or kill a leaked link (ARCHITECTURE §12 updated).

- **Invite document:** `companies/{cid}/invites/{inviteId}`.
  - **ID:** a random auto-ID.
  - **Token:** 256 random bits, base64url. Only its SHA-256 is stored; the token appears once, in the `inviteMember` response, and in the link's fragment (`/invite/#c=…&i=…&t=…`), which browsers never send to a server.
  - **Comparison:** constant time; the hash is computed even when there is no invite.
  - **Email:** trimmed and lower-cased, nothing else (D-063).
  - **Expiry:** `inviteExpiryDays` (7).
  - **Required config:** `inviteExpiryDays`, `recentSignInMinutes` and `trialBannerDays` are now required.
- **Re-inviting** an email that has a pending invite replaces it: the old link dies, and the count is unchanged.
- **Accepting** (all checks in one transaction):
  - **Identity:** from the verified token only. An unverified email gets `EMAIL_NOT_VERIFIED` before anything is read.
  - **The checks, in order:**
    1. company active;
    2. invite exists and the token hash matches;
    3. pending;
    4. not expired (an expired invite is marked `expired`);
    5. company not blocked;
    6. email exactly equal to the invited address.
  - **Answers:** every failure of 1–5 is the same `INVITE_INVALID`. A wrong email with a valid token is `INVITE_EMAIL_MISMATCH` (checked after the token hash, so it needs the token). The same reads happen for every outcome.
  - **Read-only companies** can be joined; blocked or deletion-pending ones give `INVITE_INVALID`.
  - **Role:** always the invite's.
  - **Repeats:** the same user accepting again, while still a member, gets the same company back (`joined: false`); anyone else gets `INVITE_INVALID`.
  - **Rejoining:** a removed member can rejoin through a new invite, but never with one they already used.
- **Last-manager rule:**
  - Demoting, removing, or a manager leaving reads the active managers (`status == active && role == manager`, limit 2) inside the transaction. Fewer than two is `LAST_MANAGER`.
  - It's a query, not a counter, so it can't drift.
  - The transaction locks what it read, so concurrent demotions retry and see the result. In the emulator, 20 rounds of two managers demoting each other at once always left exactly one. (Cut to 5 rounds by D-089.)
  - Managers can't remove themselves (`INVALID_INPUT`); they leave instead.
- **`maxMembers`:**
  - `meta/usage` holds `activeMemberCount` and `pendingInviteCount`, written in the same transaction as the change.
  - `inviteMember` checks `active + pending + 1 ≤ maxMembers`. At the limit, it first expires up to 20 overdue pending invites.
  - Accepting moves one count from pending to active.
  - **Amendment (a):**
    - `createCompany` creates `meta/usage`.
    - Existing companies get it from `scripts/operator/backfill-usage.mjs`. It is a dry run by default, creates only (never overwrites), and reports drift or malformed counters.
    - A missing or malformed counter fails closed with `INTERNAL`. Nothing computes it on the fly.
- **Recent sign-in (D-064):**
  - **Applies to** role changes (both directions), removal, and inviting a manager: `auth_time` within `recentSignInMinutes`, else `RECENT_SIGN_IN_REQUIRED`.
  - **Order:** checked after the membership re-check, so a non-member learns only `PERMISSION_DENIED`.
  - **Fail closed:** a missing or far-future `auth_time` counts as stale.
  - **Amendment (e):** on `RECENT_SIGN_IN_REQUIRED`, the UI must ask the user to sign in again and then **force-refresh the ID token** (`getIdToken(true)`) before retrying. An unrefreshed token still carries the old `auth_time`.
- **Rules v2:**
  - **Invites:** active managers read and list them. Invited people never read them. `tokenHash` is readable by managers, which is harmless: no SHA-256 preimage can be found.
  - **`meta/usage`:** active managers may `get` it. Other `meta` documents and listing `meta` are denied.
  - **No client writes** anywhere new.
- **Audit:**
  - **Invite entries** (amendment b): `invite.created`, `invite.replaced`, `invite.revoked` and `invite.accepted` carry the invite ID and role only — never the invitee's email, the token or its hash.
  - **Member entries:** `member.role_changed` (from, to, target name), `member.removed` (role, target name), `member.left` (role).
  - **Settings:** `company.settings_updated` records the changed fields, old and new values for the small ones, and unit counts for the unit list.
- **`updateCompanySettings`:**
  - Edits `units`, `allowNegativeStock` and `followUp`; `lowStock` and `notificationDefaults` come with their features. **Amended by D-070:** `units` is no longer accepted, and `followUp` is in whole days (`minDaysBeforeFirst`, `minDaysBetween`, 1–30; `maxPerRequest` 0–20).
  - **Versioning:** `expectedVersion`, as `updateCompany` (D-058).
  - **Units (amendment d):** reuse the shared unit schema. Labels are 1–40 characters after NFKC and trimming, with no control or format characters, and never start with `=`, `+`, `-` or `@` (full-width look-alikes included), so they are safe in exports (FR-LIFE-05). The list holds 1–100 entries, unique ignoring case.
- **`getEntitlement`:**
  - **Every member** gets the access mode, subscription status, trial end and `showTrialBanner` (D-065).
  - **Managers** also get plan limits and member usage.
  - **Blocked company:** `ENTITLEMENT_BLOCKED`.
- **No invite preview** in the MVP. The accept response returns the company name and role.
- **Indexes:** `members (status, role)`, `invites (email, status)`, `invites (status, expiresAt)`. The emulator doesn't enforce indexes; the cloud does.
- **Cloud check (amendment c):** parallel demotions on `pilotbin-dev` (runbook §9). The unit tests also simulate an abort and retry of the last-manager check. The runbook §9 step 5 checks are automated by `scripts/cloud-check-members.mjs`:
  - **Guarded:** it runs only for `pilotbin-dev`, refuses emulator variables and a missing or malformed input, and refuses without an interactive terminal, all before any network call.
  - **Inputs:** the debug token comes from `APP_CHECK_DEBUG_TOKEN`; passwords are typed at hidden prompts.
  - **Output:** `PASS`/`FAIL` lines only. A `FAIL` carries one detail from a closed allowlist: a callable error code, a named count (integers 0–9999) or a fixed label. Anything else prints as `unlisted`, so no message text, token, ID, email or link can reach the output (owner, 2026-10-20; tested and mutation-checked).
  - **Self-cleaning:** it creates and deletes its own accounts and company.
  - **Tests:** the guards are tested with a preload that fails the run on any network use.
- **Deliberate exception (owner, 2026-10-20): the `meta/usage` backfill is not audited.** Operator scripts normally write `operatorAuditLog` and the company `auditLog` (IMPLEMENTATION_PLAN Phase 2 task 7). `scripts/operator/backfill-usage.mjs` doesn't: it is a one-off migration that only creates a derived counter (never overwrites one), and it changes no customer-visible state, access or entitlement. Any later script that changes counters, roles, plans or trials must be audited as usual.

### D-068 — Task 5 UI: invite page, members, settings, trial banner; slices 4a and 4b built (owner, 2026-10-21)

The design note was approved with these answers. Slice 4a (the `/c` shell, members, invite page, journey 2 invite part) and slice 4b (the settings page, journey 2 settings part) are built.

- **Answers:**
  1. The pending invite is kept in `sessionStorage` (this tab only).
  2. Acceptance is explicit (an **Accept invitation** button).
  3. Employees see names and roles only; hiding emails is cosmetic (SECURITY §3.1, U-010). **Superseded by D-096:** employees don't see the member list at all, and the rules let them read only their own member document.
  4. Managers see "Contact us to extend" in the trial banner, driven by `NEXT_PUBLIC_SUPPORT_EMAIL`, only when that is set.
  5. A blocked company keeps **Leave** for everyone, and member removal and revoking for managers.
  6. Invite links use `window.location.origin`, or `NEXT_PUBLIC_APP_URL` when set.
  7. Re-authentication is reactive only (on `RECENT_SIGN_IN_REQUIRED`).
  8. `STALE_VERSION` rebases silently when the section's own fields are unchanged on the server (slice 4b).
  9. The time-zone picker is a native select, with a fallback list when `Intl.supportedValuesOf` isn't available (slice 4b).
  10. The E2E re-authentication test rewrites one request's `auth_time`, on the emulator and 127.0.0.1 only.
  11. The company navigation is a link row.
  12. Managers see a collapsed list of former members.

  Additions: a **Not now** button on `/invite/` that forgets the invite; tests that no redirect loop is possible, and that a malformed or stale pending invite is cleared at all three redirect points.

- **Invite link and token (client):**
  - **The link:** `<origin>/invite/#c=<companyId>&i=<inviteId>&t=<token>`. The token travels only in the fragment.
  - **On load,** `/invite/` validates the fragment, moves it into the tab's pending-invite store and removes it from the address bar and the history entry (`history.replaceState`), valid or not. It does the same on `hashchange`, when a second link is opened in a tab already on `/invite/`.
  - **The store** (`pilotbin.pendingInvite` in `sessionStorage`; in memory only when storage is unavailable) is re-validated on every read. An entry that is malformed, future-dated or older than 24 hours is cleared.
  - **When it's cleared:** on accept, on `INVITE_INVALID`, on **Not now**, and on sign-out. The two sign-outs the invite page starts to switch account keep it.
  - **Where it never goes:** `localStorage`, cookies, the URL or any log.
- **Manager side:** the token returned by `inviteMember` lives only in the link panel's component state. It is shown once, in a read-only field with **Copy link** (clipboard, falling back to a selected field), and is gone when the panel closes. Closing without copying asks first.
- **Redirects:** sign-in and sign-up (`RedirectIfSignedIn`), check-email and onboarding go to `/invite/` when a valid pending invite exists. The destination is fixed, never a stored URL. `/invite/` itself moves only an unverified user (to `/check-email/`). One pure function per page decides the destination; the loop test walks every auth state and pending state through them.
- **Re-authentication:** `useRecentSignIn(user).run(action)`. On `RECENT_SIGN_IN_REQUIRED` it opens **Confirm it's you** (password or Google), then calls `getIdToken(true)`, then retries exactly once. A second failure shows "We still couldn't confirm your sign-in…"; closing the dialog does nothing.
- **`/c` shell:**
  - **Navigation:** Dashboard · Members · Settings (managers only), with `aria-current`.
  - **Entitlement:** one `getEntitlement` read per company load, re-read after an `ENTITLEMENT_*` error.
  - **Trial banner:** a neutral notice from `trialBannerDays` before the end, and an amber read-only notice always. Dates are in the company's time zone.
  - **Blocked:** the suspended screen everywhere except the members page.
  - **Writes:** turned off in the UI only for a known read-only or blocked state; while loading or after a read error they stay on and the server answers.
- **Found by the browser tests and fixed before review:**
  1. **A second invite link in the same tab.** Opened while already on `/invite/`, it changed only the fragment, so the old invite and the token stayed. Fixed with `hashchange`.
  2. **A race on check-email.** "I've verified my email" computed its destination after `ensureProfile`. By then the effect had already gone to `/invite/` and the invite could be accepted, which sent the new member back to onboarding and their dashboard. The destination is now decided when verification succeeds, and the page navigates only while mounted.
  3. **A stale memory copy.** The pending-invite store's memory copy outlived a removed storage entry. Memory is now used only when storage is unavailable.
- **Amended by D-070 (2026-10-22):** the settings page has three sections (profile: name and time zone; stock; follow-up timing in days). The Units section and the phone and address fields are gone.
- **Settings page (slice 4b):** `/c/settings/`, managers only; an employee who opens it gets "Only managers can change company settings." and no form, and the link is not offered. Four sections, each its own form and Save: the company profile (`updateCompany`), units, stock and follow-up timing (`updateCompanySettings`).
  - **Versions:** both callables check the company's one `version`. An untouched section follows the live document. The first edit records the section's base (the version and the section's own values then), and Save always sends the base version, never the live one. On `STALE_VERSION` the page reads the company from the server and compares **only that section's fields** with the base: unchanged → one silent retry with the server's version; changed → "Another manager changed this while you were editing", with both versions shown and **Use their version** or **Save mine anyway**. A second `STALE_VERSION` on the retry is a conflict too; there is no loop. After a save, the section keeps the saved values until the live document reaches the new version.
  - **Validation:** in the browser with the shared schemas, on Save and when a field loses focus (except to a button: see finding 5). Units: 1–100, unique ignoring case, no control characters, and not starting with = + - @ after NFKC (so full-width look-alikes are refused too). Follow-up fields: whole numbers in the schema's ranges, named in the hints. An empty phone or an all-empty address clears it (**Clear address** empties the address fields; the phone has no separate Clear button).
  - **Time zone:** a native select of `Intl.supportedValuesOf('timeZone')`, or a fixed list of 30 zones when that is missing; UTC and the current zone are always included.
  - **Read-only:** every field disabled, no Save, a note; an edit made before the company turned read-only is never sent. Blocked: the suspended screen (the shell).
- **Found while building slice 4b and fixed before review:** 4. **Horizontal scroll at 360 px.** Text inputs kept their intrinsic width (about 20 characters), so unit rows overflowed. Inputs are now `w-full min-w-0`; the settings journey asserts no sideways scroll. 5. **A swallowed click.** Leaving an invalid unit label for **Add unit** showed the error on blur, which pushed the button down between mousedown and mouseup, so the click was lost. A field's own check now skips blur when focus moves to a button (Save checks everything anyway).
- **New public config (optional):**
  - `NEXT_PUBLIC_APP_URL`: an origin only (http or https; no path, query or fragment).
  - `NEXT_PUBLIC_SUPPORT_EMAIL`: an email address.

  Both are in `.env.example`.

### D-069 — `sweepTrials`, the operator scripts, and the activity page design (owner, 2026-10-21)

The design note for Phase 2 tasks 7 and 6 was approved with these answers. Task 7 is built (not yet deployed); task 6 (the "Activity" page) follows as its own slice.

- **Answers:**
  1. `sweepTrials` writes `trial.expired` events now. The future notification dispatcher must skip events older than **24 hours** (`EVENT_MAX_AGE_HOURS`), so a backlog never sends stale messages.
  2. Trial-ending reminders (T-7/T-3/T-1) are deferred to the notifications phase; the in-app banner covers them until then.
  3. `unsuspend-company` is added; it restores the status saved by `suspend-company`.
  4. The operator's reason is kept only in `operatorAuditLog`, never on the subscription or in the company audit log.
  5. `extend-trial --until YYYY-MM-DD`: the trial runs to 23:59 that day in the company's time zone. It never shortens a trial, it is capped at 90 days from today, and running it twice changes nothing.
  6. On dev the scripts run with the owner's own Application Default Credentials. Before production they move to the impersonated `pilotbin-operator` service account (pre-launch checklist). Key files are refused.
  7. Operator logic is TypeScript in `functions/src/operator/`, bundled by tsup into `scripts/operator/dist/`, so it uses the server's own schemas and resolver; no new dependency.
  8. The activity page shows invitee emails by looking up the invites (with fallback wording when the invite is gone), rather than adding emails to the immutable audit log.
  9. The activity page loads 25 entries at a time, with one-time reads and no filters.
  10. The page is named "Activity".
  11. `sweepTrials` runs hourly at :05 UTC, with no retries, and handles at most 2,000 companies per run.
  12. Task 7 first, then task 6, as separate slices.

  Additions: when the scheduled function is deployed, confirm it doesn't ask for an App Engine app; and the trials cloud check stays guarded to `pilotbin-dev` and its own test company.

- **`sweepTrials` (built):**
  - **Selection:** a scheduled function in `northamerica-northeast2`, with `maxInstances: 1` and a 540-second timeout. It queries collection group `billing` where `status == 'trialing'` and `trialEndsAt <= now`, ordered by `trialEndsAt` (a new collection-group index), 100 per page.
  - **Per company, one transaction:** it re-reads the subscription with a fresh `now` and skips anything no longer due.
  - **What a flip writes:**
    - `trial_expired` and `version + 1` on the subscription;
    - the company's `accessMode` hint, from the resolver itself;
    - one `system` audit entry, `billing.trial_expired`, actor "Pilotbin";
    - one event, `companies/{cid}/events/trial_expired_<trialEndsAtMs>`, read first and created only if missing.
  - **Never touched:** `trialEndsAt`, the plan, members and data.
  - **Logging:** one log line per run with counts only. A failure for one company logs that company's ID and scrubbed error fields, and the others continue.
  - **Paths:** the sweep reaches companies through new job-only helpers in `core/repo.ts` (`jobCompanyDoc`, `jobCompanyCollection`). ESLint lets only `features/trials`, `operator` and the job audit writer import them.
- **Operator scripts (built):**
  - **Commands:** `pnpm operator extend-trial | suspend-company | unsuspend-company --project <id> --company <id> --reason "…" [--until …] [--apply]`.
  - **Guards, all before any network call:**
    - project allowlist, currently `pilotbin-dev` only;
    - emulator mode only with `FIRESTORE_EMULATOR_HOST` and a `demo-` project;
    - no emulator variables in cloud mode;
    - no `GOOGLE_APPLICATION_CREDENTIALS`;
    - `--apply` needs an interactive terminal.
  - **Who:** the operator is identified by the verified email of the credentials (Google tokeninfo; the token goes in a POST body).
  - **Dry run** is the default. `--apply` asks for the last 6 characters of the company ID typed back.
  - **One transaction:** refuses if the subscription's `version` changed since it was shown, decides again, then writes the subscription, the hint, a company audit entry (`operator` actor "Pilotbin", no reason, no email) and `operatorAuditLog`, sharing one `requestId`.
  - **Output:** an unexpected failure prints only an error code, never its message.
  - **New optional subscription fields:** `suspendedAt` and `suspendedFromStatus` (never `suspended`).
- **Trials cloud check:** `scripts/operator/dist/cloud-check-trials.mjs`, `pilotbin-dev` only, its own account and company, PASS/FAIL details from the shared allowlist (runbook §11).
- **One run at a time, and what actually guarantees it (amendment, 2026-10-21):** `sweepTrials` now has `concurrency: 1` as well as `maxInstances: 1`. 2nd-gen functions otherwise let one instance handle up to 80 requests at once, so `maxInstances: 1` alone did not stop two runs overlapping. With both, a run forced while another is going is turned away. That is a scheduling courtesy, not the guarantee: Cloud Run can briefly run more instances than its maximum, for example while a deploy rolls out. **The guarantee is each company's transaction**, which re-reads the trial with a fresh `now` and writes only if it is still due. It is tested with two overlapping runs over the same companies on the emulator (one audit entry and one event each).
- **The trials check's "second run" step (amendment, 2026-10-21):** the first run against `pilotbin-dev` reported `FAIL … (httpStatus=429)` although the sweep behaved correctly: the logs show the ending run (expired 1) and the forced second run (expired 0, failed 0) four seconds apart.
  - **Where the 429 came from:** in that step, only the Cloud Logging `entries:list` read can produce `httpStatus` (a failed scheduler trigger reports `scheduler-run`). That read is limited to 60 requests per minute per project, shared with every other log reader and impossible to raise. The check polled every 5 seconds and treated any non-200 as a failure.
  - **A false PASS was also possible:** the check accepted any sweep log line written after it triggered the second run. The ending run logs at its very end, so its own line could satisfy the check.
  - **Now** (`functions/src/operator/sweep-runs.ts`, unit-tested and mutation-checked):
    - The ending run is identified by its own line: the earliest at or after the moment the trial ended (the subscription's `updatedAt`, written in the run's transaction) that reports an expiry.
    - The second run is forced only after that line exists. It is forced again, at most twice more and a minute apart, if no qualifying run appears.
    - PASS needs a later line with expired 0 and failed 0, and the company unchanged.
    - Log reads happen at most every 10 seconds; 429 and 5xx back off (doubling, up to 60 s) and are never a verdict.
    - A deadline reached while throttled reports `logs-throttled`; no qualifying line reports `no-ending-run-log` or `no-quiet-run-log`.
- **Activity page (task 6, built 2026-10-21):**
  - **Where and who:** `/c/activity/`, labelled "Activity" in the company navigation for managers only. An employee who opens it gets "Only managers can see the activity log." and nothing is read. The rules (active managers only) are the real gate: an employee, a removed manager, a manager of another company, and anyone asking about a company that doesn't exist all get the same `permission-denied`.
  - **Paging:** 25 entries at a time, ordered by `createdAt` descending then document ID descending. **Load older entries** starts after the last _document_ of the previous page, so entries with equal timestamps never repeat or vanish (a cursor on the timestamp alone would skip them; tested and mutation-checked). **Refresh** reads the first page again; an older page that answers after a Refresh is ignored. One-time reads, no filters. The automatic single-field index on `createdAt` serves it.
  - **Sentences:** one per action, from fields allowlisted per action. Never shown: `requestId`, `actorUid`, `targetId`, invite IDs, or unlisted metadata. Phone and address changes are named without values. An unknown action shows its server-written summary and who. Jobs and operators appear as "Pilotbin".
  - **Invitee emails:** looked up from the invites, which managers may read, for the created, replaced and revoked sentences. If an invite can't be read, the sentence says "invited someone", "revoked an invite" and so on.
  - **Malformed entries:** skipped and counted ("1 entry couldn't be shown").
- **Emulator:** the Functions emulator doesn't fire schedules ("function ignored because the pubsub emulator does not exist"). The emulator suite drives the real service through the test-only `probeSweepTrials`.

### D-070 — Settings simplification: no phone or address, units off the settings page, follow-up in days (owner, 2026-10-22)

- **Product changes (owner):**
  1. Phone and address are removed everywhere: settings page, `updateCompany` and its schema, the company document, and the Activity sentences. The profile is name and time zone. Amends D-058.
  2. The Units section is removed from the settings page, and `updateCompanySettings` no longer accepts `units`. New companies start with a short default list: each, pair, box, pack, case and roll (0 decimal places), kg (3) and litre (2), seeded as `platformConfig.defaultUnits`. The item form (Phase 3) shows the company's units plus "Other", which adds the typed unit to the company's list on the server (D-049). The label rules, decimal places per unit and the 100-unit cap stay. Existing companies keep their lists. Amends D-049.
  3. Follow-up timing is in whole days: first follow-up after N days (1–30), between follow-ups N days (1–30), at most N per request (0–20); defaults 1 / 1 / 5. Stored as `settings.followUp.{minDaysBeforeFirst, minDaysBetween, maxPerRequest}`. The audit metadata writes it as "1d/1d/5". Amends D-067.
- **Migration (approved note):**
  - **Tolerant read:** in `packages/shared` (`upgradeLegacyCompany`, the preprocess step of `companyDocSchema`), used by the server and the web app. An old company converts hours to days, rounding up (`ceil(hours / 24)`, clamped to 1–30), and drops phone and address. It is pure and never writes. A document mixing old and new follow-up keys is not converted, and is refused.
  - **Writes are always the new shape:** a follow-up save writes the whole `settings.followUp` map in days; a profile save writes only the fields that changed.
  - **Migration command:** `pnpm operator migrate-company-settings --project pilotbin-dev [--apply]`, under the operator guards.
    - Dry run by default; `--apply` only in an interactive terminal, with the number of companies typed back.
    - One transaction per company. It re-reads the company and changes it only if old fields remain: converts the timing, deletes phone and address, sets `version + 1` and `updatedAt`. Running it again changes nothing.
    - Audited per company (owner's answer 2): `operatorAuditLog` (`operator.settings_migrated`, `changedFields`) plus a company entry, "Pilotbin moved follow-up timing to days, removed the phone number and removed the address", with field names only.
    - It prints only the target, counts and field names.
  - **Deploy order:** functions and web together, then the default units in the config, then the migration (runbook §12).
  - **Afterwards:** remove the tolerant read and the migration command once `pilotbin-dev` is migrated (pre-launch checklist).
- **Rollout and removal (2026-10-22):** the owner applied the migration on `pilotbin-dev`. 11 companies were converted, and the second dry run said "Nothing to migrate." The tolerant read, `pnpm operator migrate-company-settings` and the job-only `jobCompanyList` helper were then removed. The company schema is plain strict again, and a company still in the old shape is refused (`INTERNAL`). The `operator.settings_migrated` audit shapes and the Activity sentence stay, because those entries are permanent.
- **Activity page:** old audit entries are permanent.
  - Old follow-up entries in hours ("24h/24h/5") still render, and so do old unit-change entries.
  - Old `company.updated` entries drop the phone and address words, and say "updated the company details" when nothing else changed (owner's answer 4).
  - The migration's own entry reads "Pilotbin moved follow-up timing to days, …".

### D-071 — Phase 2 closeout decisions (owner, 2026-10-22)

1. An "Other" unit label that matches an existing unit ignoring case uses that unit, with its list precision as the default (resolves D-049).
2. At the 100-unit cap, the item write is refused with a stable error and nothing is written (resolves D-049).
3. Prefix-only search is accepted for the MVP (resolves U-009; D-013 stands).
4. The trial plan limits stay placeholders for now, including `maxItems` 500 (resolves the D-048 note).
5. "Employee policy" is dropped everywhere: the settings page and Phase 4 task 2 (resolves D-065).

### D-072 — Phase 3 decisions: uniqueness, item limit, custom fields, photos (owner, 2026-10-22)

The Phase 3 slice plan was approved in this order, with the UI split into list and detail, then create and edit.

1. **Uniqueness:** archived item names, SKUs and category, supplier and location names still reserve their name. The error says an archived entry already uses it (`NAME_TAKEN_ARCHIVED`, `SKU_TAKEN_ARCHIVED`, as opposed to `NAME_TAKEN` and `SKU_TAKEN`).
2. **`maxItems`** counts active items only, and restoring an item is refused at the limit.
3. **Custom fields:**
   - a field's type is fixed after creation;
   - archiving a field keeps its values on items, and restoring it brings them back;
   - removing a select option means archiving it, so existing values still show;
   - there is no hard delete. **Amended by D-210 (2026-11-27):** a field no item has a value for, archived items included, can be deleted.
4. **Photos come last:** client-side re-encode (which strips location data), plus server validation of signature, type, size and dimensions. No new dependency unless the owner approves one later.
5. **Supplier contact details never go into audit metadata,** only their field names.

- **Slice 1 (built 2026-10-22):**
  - **Shared schemas:** strict schemas for categories, suppliers, locations, custom fields and items. Item names are not unique; SKUs are. Select options carry stable IDs, so an item stores the option ID and archived options still show.
  - **Keys and precision:** name and SKU keys (NFKC, whitespace collapsed, lower case), and the first version of the quantity precision helpers.
  - **Rules v3:** active members read the five collections; guards (`uniq`) are server-only; no client writes.
  - **Uniqueness guards:** `companies/{cid}/uniq/{kind}_{sha256(key)}` → `{ kind, refId, createdAt }`, reserved and released inside the caller's transaction. A guard is never released on archive.
  - **Emulator proof:** a test-only probe, removed in slice 2 now that real callables use the guards.

### D-073 — Reference data: callables, limits and the Catalog page (Phase 3 slice 2, 2026-10-22)

Defaults chosen for slice 2 (FR-REF-01..04), building on D-072. None changes a documented decision.

- **Four callables, one per action, for all three kinds:** `createReferenceEntry`, `updateReferenceEntry`, `archiveReferenceEntry`, `restoreReferenceEntry`. Each takes a `kind` (category, supplier, location). All are class `write`, company-scoped with `manage_catalog` (managers only), and in the operation manifest.
  - **Why not twelve:** one callable per action keeps the manifest, the test batteries and cold starts small; each kind accepts only its own fields.
- **Create is idempotent:** the client sends a `requestId` (kept across retries of one submission). The entry ID is 20 letters and digits from SHA-256(company|uid|kind|requestId), so a retry returns the first entry (`created: false`) instead of `NAME_TAKEN`. The raw requestId is never the ID.
- **Edit:** renames, and edits supplier contact details and notes, and location notes; `null` clears an optional field. Same versioning as `updateCompany` (D-058): `expectedVersion` must match unless nothing changes. A rename moves the guard in the same transaction; a case-only rename keeps it. Archived entries may be edited too (their name stays reserved either way).
- **Archive and restore** (FR-REF-04, no delete): items keep their references to an archived entry, and its name stays reserved (D-072). Restoring re-checks the entry's own guard and recreates it if it was lost. Repeating either is a no-op with no audit entry.
- **At most 500 entries of one kind per company,** archived ones included (`MAX_REFERENCE_ENTRIES`, `ENTRY_LIMIT_REACHED`). It keeps the lists and their listeners bounded. It's checked with a `count()` aggregation inside the create transaction (one read per 1,000 entries); it isn't a plan limit.
- **New error codes:** `ENTRY_NOT_FOUND` (an ID not in the company, or of another kind) and `ENTRY_LIMIT_REACHED`.
- **Audit (D-072 item 5):** actions `{kind}.created|updated|archived|restored`. Metadata holds only `name`, `nameFrom` (on a rename) and `changedFields` (field names). Supplier contact name, email, phone and notes, and location notes, never appear as values, in metadata or in the summary. Unit and emulator tests fail if any value appears, in any case or phone formatting.
- **The Catalog page** (`/c/catalog/`, managers only in the navigation; an employee who opens it gets a notice): one tab each for categories, suppliers and locations. Add and edit happen in a dialog, archive asks first, and archived entries sit under a folded "Archived (n)". In a read-only company the lists show with every action off.

### D-074 — Custom fields: callables, limits and the management screen (Phase 3 slice 3, 2026-10-22)

Defaults chosen for slice 3 (FR-INV-07), applying D-072 item 3. None changes a documented decision.

- **Four callables:** `createCustomField`, `updateCustomField`, `archiveCustomField`, `restoreCustomField`. All are class `write`, company-scoped with `manage_catalog` (managers only), and in the operation manifest. Create is idempotent per `requestId` like D-073.
- **The type is fixed:** `updateCustomField` has no `type` input, so asking to change it is `INVALID_INPUT`. It edits the label, "required for new items", and a choice list's options.
- **Options:** the editor sends the whole list in display order. Each option has an 8-character ID the browser makes when the option is added, so a retried save is the same save and an item's stored value (the option ID) survives any rename. Every stored option must still be listed: removing one is `INVALID_INPUT`, and archiving is the only way to retire it. A new option starts active. Labels are unique ignoring case, archived options included.
- **Labels are unique ignoring case** among a company's fields, archived ones included (`NAME_TAKEN` / `NAME_TAKEN_ARCHIVED`), like names in D-072. They're checked against every field read in the transaction; there's no guard document, since there are at most 100 fields.
- **Limits:** at most 25 active fields (`FIELD_LIMIT_REACHED`, a new code), on create and on restore. At most 100 in all, archived included (`ENTRY_LIMIT_REACHED`): archived fields keep their values on items, and an item holds at most 100 custom values. A new field goes last (`order` = highest + 1). There's no reordering yet.
- **Items are never written by these callables.** Values are keyed by field ID and hold option IDs, so renaming, archiving and restoring never touch items. The shared read model (`packages/shared/src/inventory/custom-values.ts`) holds the D-072 rules for the item slices:
  - active options only for new values;
  - a value an item already has is always kept;
  - an archived field's values are hidden but kept through edits, and show again on restore;
  - an archived option still shows where it's used, marked archived.
- **Audit:** `custom_field.created|updated|archived|restored` with the label, the type, `changedFields`, `labelFrom` and option counts (added, renamed, archived, restored). Option labels are not personal data, but counts keep the entry small.
- **The screen:** a fourth Catalog tab, "Custom fields". It has an add/edit dialog where the type is shown but disabled when editing, an option editor (saved options archive or restore; unsaved rows can be removed), an archive confirmation, and an "Archived (n)" list with Restore. At 25 active fields, Add is replaced by a note.

### D-075 — Item callables, the initial movement, units and item counts (owner-approved design, Phase 3 slice 4, 2026-10-22)

The owner approved the slice 4 design note, confirmed its two choices, and added six requirements (marked ★).

- **Callables:** `createItem`, `updateItem`, `archiveItem`, `restoreItem`. All are class `write`, company-scoped with `manage_catalog`, and in the manifest.
- **★ Idempotent create:** the item ID is 20 letters and digits from SHA-256(company | acting user | "item" | requestId) (`core/derived-id.ts`). The same person's retry returns the first item. Another user's identical requestId names a different item, so it can neither collide with nor probe someone else's.
- **The initial movement** (`stockMovements/init_{itemId}`), written in the item's transaction **even at quantity 0** (owner's choice): `{ itemId, itemName, unit, previousQuantity: 0, newQuantity, delta, source: { type: 'initial' }, performedBy, performedByName, requestId, createdAt }`.
  - The shared `stockMovementDocSchema` is already the full Phase 4 shape: optional `mode`, `source.refId`, `correctsMovementId`; all five source types; `newQuantity = previousQuantity + delta`; no `reason` (D-025). Phase 4 adds writers, not fields.
  - **Immutable:** rules give members read and nobody writes. Server code creates movements only with `tx.create`. An ESLint rule lets only `features/items/repo/movement-repo.ts` name the collection.
- **`meta/usage.itemCount` counts active items:** +1 on create and restore (checked against `maxItems`), −1 on archive, in the same transaction.
  - A missing or malformed counter fails closed (`INTERNAL`).
  - **★ It never goes below 0:** an archive that would is `INTERNAL`, and nothing is written.
  - Parallel creates at the limit: exactly one wins (emulator race test).
- **SKUs:** D-072 guards, ignoring case.
  - Archived items keep their SKU. A SKU change moves the guard; clearing it releases it.
  - **★ `updateItem` on an archived item is refused with `ITEM_ARCHIVED`:** restore it first.
  - **★ Restore re-checks the guard and recreates it only if no other item holds the SKU;** otherwise it's `SKU_TAKEN`, whether the holder is active or archived.
- **Units:** an existing label, or "Other" with a precision (FR-INV-03a, D-049, D-071).
  - An "Other" label matching a unit ignoring case uses that unit. A new one is appended to `settings.units` in the item's transaction, refused at 100 with `UNIT_LIMIT_REACHED`. A label that isn't in the list is `INVALID_INPUT`.
  - **★ Adding a unit writes only `settings.units` (a dotted path) and doesn't bump the company version.** `updateCompanySettings` writes only its own dotted fields. A settings save racing an "Other" add never loses either change (emulator test; write shape unit-tested).
- **Unit change (FR-INV-09)** needs `confirmUnitChange: true` only once stock has been recorded in the old unit (owner's choice): any movement after the initial one, or an initial one that wasn't 0. **★ At most two movements are read.** A confirmed change is audited; quantities are never converted. New code: `UNIT_CHANGE_NEEDS_CONFIRMATION`.
- **Edits** are versioned (`STALE_VERSION`, D-058). They write only the changed fields with `tx.update`, never `quantity`, and recompute `lowStock` from the stored quantity.
  - A newly picked category, supplier or location must exist (`ENTRY_NOT_FOUND`) and be active (`ENTRY_ARCHIVED`, new). One an item already has may be archived.
  - Custom values are checked with the D-074 rules; archived fields' values are kept.
  - Phase 4 stock writes will not bump `version`.
- **Audit:** `item.created|updated|archived|restored`, with the item name and SKU, unit and starting quantity, `changedFields` (field names), `nameFrom`, `skuFrom`/`skuTo`, `unitFrom`/`unitTo` and `unitChangeConfirmed`. Never a description, a custom value, or anyone's name (tested).

### D-076 — Item list queries, indexes and the read-cost budget (Phase 3 slice 5, 2026-10-22)

- **One place for every query shape:** `packages/shared/src/inventory/item-list.ts`.
  - A request is a status (active by default; archived only on request), an optional search, at most one facet (category, supplier or location), an optional low-stock filter (active items only), and a sort: name ↑, quantity ↑ (lowest first), or last updated ↓.
  - That's 48 shapes. The web's `itemQuery` turns a spec into a query on `companies/{cid}/items` only (never a collection group), so the existing members-read rule applies.
  - `__name__` breaks ties in the sort's direction, so cursors never repeat or skip an item.
- **Indexes:** each spec's composite index is derived in code: its equality fields, then its order field. A shared test fails if `firestore.indexes.json` is missing one, or holds an item index no shape uses. The other indexes are listed with their owners.
  - The emulator doesn't enforce indexes, so that test is the guard.
  - 32 item indexes, out of Firestore's 200.
- **Search** is a prefix, case-insensitive through the stored keys (`nameKey`: NFKC, whitespace collapsed, lower case).
  - It runs two queries, `nameLower` and `skuLower`. The results show name matches first, then SKU matches not already shown; an item matching both appears once.
  - A search ignores the chosen sort.
  - **Escaping:** Firestore has no pattern characters, so %, *, _ and quotes are plain text. The upper bound is `prefix + U+10FFFF`, not the usual U+F8FF, so names continuing with an emoji or other high character still match (strings compare as UTF-8 bytes). The emulator orders strings differently (an emoji sorts below U+F8FF there), so only the shared byte-order test can catch a regression here.
  - **Empty or blank search:** the plain list.
  - **A search longer than a SKU (64)** skips the SKU query. One longer than a name (120) runs no query and shows no results; the input accepts at most 1,000 characters.
- **Paging and the budget:**
  - 25 items a page (`ITEM_PAGE_SIZE`), with a one-time `get` per page, not a live listener.
  - **A page costs at most 25 reads for the list and 50 for a search.** Firestore bills 1 read for a query with no results, so an empty page costs 1, and an empty search page 2.
  - A screen loads at most 8 pages (`MAX_ITEM_PAGES`), so a screen costs at most **200 reads for the list and 400 for a search.** After that it asks the person to search or filter.
- **No total count:** the list shows how many items are loaded ("25 items shown") and a "Load more" button while any query branch returned a full page. A branch that returns a short page is done. Nothing else is read.
- **Rollout:** indexes are deployed first and must be built before rules, functions and the web (runbook §13).

### D-077 — Employees create items and categories (owner, 2026-10-22)

- **Who may do what:**
  - **Every member** creates items and categories. Two new capabilities, `create_items` and `create_categories`, belong to both roles (PRODUCT_SPEC §2).
  - **Managers only:** editing items (`updateItem`), archiving and restoring items, renaming, archiving and restoring categories, and everything about suppliers, locations and custom fields.
- **`createItem`** runs with `create_items`.
  - **Stock levels:** a minimum or reorder level needs `configure_stock_levels` (managers). An employee who sends either is **refused** with `STOCK_LEVELS_MANAGERS_ONLY` (HTTP `permission-denied`) and nothing is written. A refusal, not a silent drop, so a form never believes a level was saved. "No minimum" is `minQuantity: null`.
  - **Everything else** (the `maxItems` limit, the SKU check, the initial movement, the audit) is as D-075, attributed to whoever created the item.
- **`createReferenceEntry`** runs with `create_categories`. The service refuses suppliers and locations without `manage_catalog` (`PERMISSION_DENIED`), since one callable serves all three kinds.
- **Units (side effect accepted):** any member can grow the unit list through "Other" (cap 100). A new unit gets its own audit entry, `unit.added` (`unit`, `precision`), so the log names who added it. The Activity page says "added the unit "crate" (0 decimals)".
- **Where employees add categories:** a "New category" option in the item form's category picker (slice 6). The Catalog page stays managers-only.
- **Tests:**
  - tenant isolation now treats `createItem` and `createReferenceEntry` as member operations;
  - unit and emulator tests for: employees creating items with and without levels; employees refused edit, archive and restore; categories versus suppliers and locations; the `unit.added` entry;
  - 8 mutations, all caught.

### D-078 — UI foundation: the Dusk direction (owner, 2026-10-22)

The owner chose the Dusk direction (mock-ups `docs/design/dusk/B-desktop.dc.html` and `B-phone.dc.html`, Items screen). It supersedes the option A look (D-056) on every screen. Restyle only: no behaviour changes and no new features.

- **Layout:**
  - A navy header with the logo tile (white, blue box), the name and the company, "Switch company" and the account.
  - One navigation element: a white bottom bar on phones that becomes a white sidebar from 1024 px. Each entry has an icon in a tinted rounded tile; the current one is blue.
  - The sign-in, onboarding, home and invite screens use the same navy header over a white card.
  - Each section page's title has its tile (`PageHeader`).
  - The nav order stays Dashboard, Members, Catalog, Settings, Activity; the Items entry arrives with slice 6.
- **Tokens** (`apps/web/app/globals.css`, Tailwind v4 theme; components use only tokens). Light value, then dark:
  - **Surfaces:** bg `#F3F6FB`/`#0B1220`; surface `#FFFFFF`/`#141C2E`; sunken `#EEF2FA`/`#0F1726`; borders `#DCE3F0`/`#26324A` and `#C9D3E6`/`#34425E`.
  - **Text:** `#1E2530`/`#E6EBF4`; secondary `#4B5565`/`#AEB9CC`. No text is darker than `#1E2530`, and there's no pure black anywhere: shadows and the modal backdrop are navy-tinted.
  - **Brand:** navy `#172554`/`#0F1A3D` with white and `#C7D4F5` text; primary `#2563EB`/`#60A5FA` (hover `#1D4ED8`/`#93C5FD`; on-primary white / `#1E2530`); selected tint `#DBEAFE` with `#1E3A8A` (dark `#1E3A8A` with `#DBEAFE`).
  - **Attention** (add actions): `#F97316`/`#FB923C`, with `#1E2530` text in both themes.
  - **Low stock:** tint `#FFF7ED`, border `#FDBA74`, icon `#C2410C`, text `#7C2D12` (dark `#2A1407`, `#C2410C`, `#FDBA74`, `#FED7AA`). **Out of stock:** `#9A3412` with white text, in both themes.
  - **Section tiles:** items `#2563EB`+white; catalog `#E0ECFF`+`#1D4ED8`; activity `#FFEDD5`+`#9A3412`; members `#E0E7FF`+`#3730A3`; settings `#E6EAF2`+`#334155`; home (Dashboard) `#DBEAFE`+`#1E3A8A`; each with a dark pair.
  - **Radii:** cards 18 px, controls 12 px, tiles 10 px. Touch targets stay at least 44 px (controls 48).
  - **One addition to the brief:** a `control-border` token, `#6B778C`/`#7A879E`, for text fields, selects and the switch track. `#C9D3E6` is about 1.5:1 on white, below the 3:1 WCAG 1.4.11 asks for a field's edge. The Dusk borders stay for cards, rows and labelled buttons.
  - **Focus ring:** two-tone. The inner ring is in the page colour; the outer is `#C2410C` (light) or `#FDBA74` (dark), the attention hue at a shade that holds 3:1. On the navy header the inner ring carries it.
- **Buttons:** primary blue; `attention` orange for add actions ("Add category/supplier/location", "Add custom field", "Create invite link", "Create company"); confirm buttons in dialogs stay blue.
- **Icons:** `lucide-react` **1.57.0**, pinned exactly in `apps/web` (owner-approved after the D-045 check).
  - **Release:** published 2026-10-14, 8 days old; 1.58–1.61 were 2–6 days old and refused by the 7-day rule.
  - **Supply chain:** ISC licence; SLSA v1 provenance; one maintainer (ericfennis); no dependencies; no install scripts; `sideEffects: false`. React 16–19 peer. No release-age exclusion written.
  - **Size:** about 3.4 KB gzipped for 20 icons (1.8 KB for the first and the runtime, about 80 bytes per extra icon); 36 MB unpacked on disk, not shipped.
  - **Use:** imported by name only. Decorative icons are `aria-hidden` and not focusable (the `Icon` wrapper); an icon-only control needs an `aria-label`; statuses keep a dot and a text label (from slice 6).
- **Checks:**
  - `theme-contrast.test.ts` reads `globals.css` and checks 36 pairs per theme: 4.5:1 for text; 3:1 for large text, icons, control edges and the primary colour on surfaces. It also checks the focus ring on page, card and navy header (one ring at 3:1), that every light token has a dark value, and that no text token is darker than `#1E2530`.
  - `no-black.test.ts` scans every source and style file for `#000`, `rgb(0 0 0)` and `*-black` utilities, and stylesheets also for the bare `black` keyword (in code that word can be product text, such as "Black ink"; narrowed in 6a, D-079).
  - All 11 UI mutations were caught.

### D-079 — Items UI, part 6a: the list and an item's page (owner-approved design, 2026-10-22)

The owner approved the slice 6 design note, its three confirmations, and four additions for 6a (marked ★).

- **Navigation:** Items is the first entry and the page a company opens on (`COMPANY_HOME`, after sign-in, onboarding, the picker, creating a company and accepting an invite). **Superseded by D-117:** Home (the dashboard) is first and the landing page; Items second.
  - Managers: Items, Catalog, Activity, Members, Settings. Employees: Items, Members.
  - Items replaces the empty Dashboard placeholder in the five-entry phone bar; `/c/dashboard/` keeps its address with no link until Phase 5. The Items entry stays current on an item's pages.
- **The list (`/c/items/`, every member):**
  - **Search:** in the navy header (a header slot in the shell), 300 ms after typing stops.
  - **Show:** All, Low stock, and Archived (managers only; an address asking an employee for archived items gives them the active list).
  - **Filter by:** one choice of category, supplier or location.
  - **Sort:** Name, ★ **Lowest stock first** (one tap; there's no Out of stock filter yet) and Recently updated. During a search the sort is disabled with the note "Search results are in name order: name matches first, then SKU matches".
  - **Address:** search, show, filter and sort live in it, so "All items" on an item's page returns to the list as it was.
  - **Rows:** a card on phones and a table row from 1024 px. Each row is one link with the name, SKU, category, quantity and unit, and a status label (a dot and text: In stock, Low stock, Out of stock at 0 or below, Archived; shared `itemStatus`). ★ Managers see a "No minimum" marker on active items without one.
  - **States:** loading, error with retry, no items yet, nothing matches (with "Clear search and filters", keeping the sort), "Load more", and the screen cap ("Showing the first 200…"). In a read-only company Add is hidden with a note.
  - ★ **"Load more":** the count of items shown is a live region ("50 items shown"), and focus moves to the first new item's link.
  - ★ **The phone add button** sits above the bottom bar, and the list keeps room for it, so it never covers the last row, the "Load more" button or the bar (E2E checks the geometry).
  - The mock's count cards and the Out of stock and On order filters wait for queries that support them (owner confirmed).
- **An item's page (`/c/items/item/?item=…`, every member):** the quantity and status; category, supplier and location (an archived one says so); minimum, reorder level and decimals; the description; custom values through the shared D-072 rules (an archived option says so); who added it and when.
  - ★ Managers see "No minimum set. Low stock isn't tracked for this item."; employees see "Not set".
  - **Managers** archive (confirmed first) and restore. A refusal is explained: the item limit, a SKU taken meanwhile, a missing item. **Edit comes with the form in 6b.**
  - "Add item" points to `/c/items/new/`, a placeholder until 6b.
- ★ **Names once per session:** category, supplier and location names are read once per session per company, three one-time reads of at most 500 each. They're kept in memory and `sessionStorage`, shared by the list and the item page, refreshed after a failed read, and cleared on sign-out. 6b's "New category" will add to the cache without a read. **Amended by D-082:** Catalog changes update the copy too, and it is read again when two minutes old.
- **Reads:**
  - list pages as D-076 (at most 25, or 50 for a search);
  - the names once per session;
  - an item's page: 1 read, plus the custom-field definitions (at most 100).

### D-080 — Items UI, part 6b: create and edit (owner-approved design, 2026-10-22)

- **Add item (`/c/items/new/`, every member, D-077):**
  - **Sections:** Item (name, SKU, description), Where it belongs (category, supplier, location: active entries only), Stock (unit, decimals, starting quantity; minimum and reorder level for managers only), and the active custom fields.
  - **"New category…"** in the category picker opens a small dialog for any member. It creates the category, selects it, and adds it to the session's names without a read.
  - **The unit dropdown** ends with "Other…": a dialog for the label (checked with the shared unit rules) and its decimals, shown in the list as "crate (new)". Picking a unit fills in its decimals.
  - **Custom values:** a choice list offers active options only (plus the archived one an edited item already has); yes/no is a choice, so "not set" stays possible; required fields say so.
  - **Errors** are checked with the same rules as the server and shown under their fields, with focus on the first. A refused save shows one plain message at the top, with focus, for every code the item and category callables send.
  - **One request ID per form,** kept across retries, and a save in progress ignores further taps: a double tap makes one item (E2E).
  - A saved item opens on its page.
- **Edit (`/c/items/edit/?item=…`, managers only; Edit on the item page):**
  - the same form without the starting quantity, sending only what changed, with the version it was opened at;
  - a unit change after recorded stock gets the confirmation dialog ("Quantities won't be converted: 3 roll will read 3 each"), then saves with `confirmUnitChange`;
  - a stale version, an archived item or a taken SKU each get their own message;
  - employees, read-only companies, archived and missing items get a notice and no form.
- **Dialogs** render into `document.body` and keep their submit events. A dialog opened inside a form (New category, Other) nested a form in a form, and its submit also submitted the item form; found by E2E and fixed in the shared `Dialog`, with a regression test.
- **Custom dates** are calendar dates stored as UTC midnight, so the item page shows them in UTC: in Toronto 2 January no longer reads 1 January.
- **No-black rule, gap closed (owner):** in code, a string that is just the word (`'black'`, `"black"`), a declaration (`"color: black"`) or a shorthand (`"1px solid black"`) now fails, while product text such as "Black ink 700 ml" passes. A string that is exactly "Black" is treated as a colour; a colour option named that would need another wording in code.

### D-081 — Phase 3 cloud rollout: the order, and the items cloud check (2026-10-22)

- **Rollout order (runbook §13):**
  1. indexes;
  2. wait until `gcloud firestore indexes composite list` shows all 36 `READY`;
  3. rules;
  4. functions;
  5. the web app, run locally against `pilotbin-dev`.

  The runbook gives the "still building" (`index-building`) and "missing index" (`index-missing`) errors apart; a missing index is never created from the console link.

- **Items cloud check:** `scripts/operator/dist/cloud-check-items.mjs`, bundled with the operator scripts so that it runs the app's own query shapes (`itemQuerySpecs`, all 48 of `allItemListShapes`).
  - **Guards, before any network call:** `pilotbin-dev` only; emulator variables, a key file or a malformed input refused; an interactive terminal required.
  - **Inputs:** the App Check debug token from the environment, and the password at a hidden prompt.
  - **Output:** only PASS or FAIL, with details from the shared allowlist.
  - **Cleanup:** it deletes what it made in a `finally`.
- **Reads go through the Firestore REST API with the members' own ID tokens and App Check,** so the real rules and indexes decide. No client SDK dependency is added.
- **The item-limit race uses two different users** (the manager and the employee), as the emulator races do: same-user parallel calls contend on the D-066 counter and would test the rate limiter instead.
- **Shared code:** the guard, the hidden prompt and the JSON POST moved from the trials check into `cloud-check-common.ts`. The guard tests run against both bundles.
- **Source-discipline tests:** output only through `say`, no raw strings returned as details, and every label in the allowlist.

### D-082 — The names copy follows Catalog changes, and refreshes after two minutes (bug fix, 2026-10-22)

- **The bug:** the item screens read category, supplier and location names once per session (D-079). Entries added, renamed, archived or restored on the Catalog page didn't reach Add item's pickers or the list's Filter by until the next session.
- **This device's changes:**
  - every Catalog create, rename, archive and restore, for all three kinds, updates the copy at once, with no read, as "New category…" already did;
  - this includes the copy kept in `sessionStorage` when nothing is in memory (after a reload);
  - with no copy at all, nothing is stored, and the next item screen reads.
- **Other members' changes:** the copy carries its read time. An item screen that opens with a copy two minutes old or more (or with a read time in the future) reads it again. A local change doesn't reset the read time. Screens opening together share one read, and a failed read is retried by the next screen.
- **Worst-case read cost:**
  - **One refresh** is three one-time queries of at most 500 entries each (D-073): at most 1,500 document reads. Each query bills at least one read, so an empty catalogue costs 3.
  - **How often:** at most one refresh per company every two minutes, per browser tab (the copy lives in that tab's memory and `sessionStorage`), and only when an item screen opens. Catalog actions cost no reads.
  - **So the worst case** is 1,500 reads per tab per two minutes of switching between item screens, about 45,000 an hour, for a company at the 500-per-kind cap.
  - **A typical catalogue** of tens of entries costs tens of reads per refresh.
- **Archived entries leave Filter by,** as they already had in the item form's pickers. An archived entry stays only while it is the current choice (an old address), marked "(archived)". Renamed entries show their new name on every item screen.

### D-083 — Phase 4: stock adjustments, the low-stock event, History (owner-approved design, 2026-10-22)

The owner approved the Phase 4 design note, answered all nine questions as recommended, and added four requirements (marked ★). 4a, the server side, is built. 4b (the item page) and 4c (History) follow after review; 4d (`correctMovement` and the integrity check) waits for its own design note.

- **When an item is low or out of stock (★ 2):**
  - **Low:** a minimum is set, and the quantity is at or below it (`isLowStock`, FR-LOW-01).
  - **Out of stock:** the quantity is 0 or below, whether or not a minimum is set (`isOutOfStock`).
  - **No minimum:** the item is never low, so it never has a low-stock event, not even at 0 or below.
- **`adjustStock`** (class `write`, `adjust_stock`: every member, FR-STK-06). One transaction:
  1. re-checks the membership and the access mode;
  2. reads the item, then its own movement (a retry finds it), then the company's negative-stock setting;
  3. applies the change at the item's precision through scaled integers (`applyAdjustment`, D-007);
  4. writes `quantity`, `lowStock`, `updatedAt` and `updatedBy`. `version` is not bumped, so an open edit form stays valid (answer 6);
  5. creates the movement;
  6. creates the event when there is a transition.

  **Modes:**
  - **A change** (`mode: 'delta'`, never 0) applies to the quantity inside the transaction, so parallel changes never lose one.
  - **A count** (`mode: 'set'`, ≥ 0) replaces the quantity. A count equal to the quantity records a movement with delta 0 (answer 8).

  **Other rules:**
  - **Movement ID:** `mv_` plus 20 letters and digits from (company, user, requestId). The same person's retry returns that movement with `applied: false` and writes nothing. The same requestId on another item is `INVALID_INPUT`.
  - **The movement:** the D-075 shape with `source: { type: 'manual' }` and `mode`. No new fields, and no audit entry: the movement is the record.
  - **Busy items:** the transaction may try 10 times (Firestore's default is 5). With 50 people on one item at once and other suites running, 5 attempts failed some calls with the emulator's lock timeout in both runs; 10 attempts passed both.
    - **The emulator suite races 10 users over the wire, not 50.** The emulator runs one item's transactions one after another, with lock waits and backoff.
      - 50 at once took 18–65 s, and up to a minute even from inside one function call (a test-only probe, tried and dropped).
      - With 25, GitHub's 2-core runner couldn't start the 25 function workers. They failed to load and the emulator job hit its 20-minute limit (2026-10-23).
      - 10 matches the other race suites.
    - **The 10 attempts are pinned** by a unit test against the in-memory Firestore (D-084).

- **Counts that race a change (answer 1):** a count may send `expectedQuantity`, the quantity shown when counting began. If the quantity changed, the count is refused with `QUANTITY_CHANGED` (new code, HTTP `aborted`). Sent again without it ("Save anyway"), it goes through.
- **Negative stock (FR-STK-05):**
  - **Off:** a result below 0 that is also lower than before is `NEGATIVE_STOCK_NOT_ALLOWED` (new code). Raising a quantity that is still negative is allowed.
  - **Always:** a count is never negative.
  - **On:** a change may go below 0.
- **The one low-stock event (answers 2, 3, 9):**
  - **Where:** written in the adjustment's own transaction, not by an `onMovementCreated` trigger (plan task 3 updated).
  - **When:** only when that change takes the item from not low to low. Staying low writes nothing; going back above and down again is a new transition.
  - **ID:** `lowstock_{itemId}_{movementId}`, so a retry can't write two.
  - **Type:** `item.low_stock` is the only stock event; `item.out_of_stock` is dropped. Its payload holds the quantity, so the dispatcher can say "out of stock" at 0 or below. The payload is `{ itemId, itemName, unit, quantity, minQuantity, movementId }`, and the dedupe key is a hash.
  - **Edits don't emit:** neither do item creation or a changed minimum. Only stock changes do.
- **★ 1 Rate limit, checked against a stocktake:**
  - **What counts:** the per-user budget is 60 calls a minute, shared by all callables (D-066). One adjustment is one call. The entitlement is read once when the company opens.
  - **The test:** a unit test runs 100 adjustments plus that entitlement read through the real limiter, against the production limit and a moving clock, at several start times within the minute. At one adjustment every 1.5 seconds, faster than anyone counts stock, none is refused; at 1.1 seconds still none. Only a sustained rate above one a second (0.5 seconds in the test) is limited.
  - **So the budget is not raised.**
  - **The over-limit message:** `RATE_LIMITED` carries `retryAfterSeconds`, and the item screens show "Too many attempts. Try again in N seconds." An emulator test checks that `adjustStock`'s refusal carries the seconds.
- **History (4c), as designed:**
  - **Who sees what:** managers see the item's audit entries and its movements; employees see movements only, and `auditLog` stays managers-only. The initial movement is left out of managers' History (answer 5).
  - **Paging:** 25 a page and "Load more", capped at 8 pages (answer 4).
  - **Read cost:** at most 50 reads a page for managers and 25 for employees, so at most 400 and 200 per visit.
  - **Indexes (deployed with 4a):** `stockMovements (itemId ↑, createdAt ↓)` and `auditLog (targetType ↑, targetId ↑, createdAt ↓)`. Audit metadata needs no change: every item entry already has `targetType: 'item'` and `targetId`.
- **`correctMovement` (4d) is for managers only (answer 7).**
- **★ 3 Cloud check:** `cloud-check-items` adds a real-cloud race. The manager and the employee each "use 1" six times at once, from 20 with a minimum of 10. It checks the exact final quantity (8), one unbroken chain of 12 movements, and one low-stock event, for the movement from 11 to 10.
- **★ 4 Wording:** the item page's Details say "No category", "No supplier" and "No location" instead of "None".
- **Tests:**
  - **Shared:** the rules and the input.
  - **Service (in-memory):** every field, refusal and event case.
  - **Emulator:**
    - over the wire;
    - the TEST_STRATEGY §6 races: 10 users on one item, the negative-stock race, the crossing race, a count racing a change, and a double tap;
    - the rate-limit refusal's seconds;
    - tenant isolation and the entitlement contract.

### D-084 — Phase 4b: the item page's stock buttons (owner's spec, 2026-10-22; the three buttons and the count-conflict flow replaced by D-087)

- **Who and where:**
  - **Who:** every member, on an active item, in a company with full access.
  - **Archived items:** keep their existing archived notice and get no buttons.
  - **Read-only companies:** get "Your trial has ended, so stock changes are turned off. You can still view the item." in place of the buttons, under the shell's trial banner.
- **Three buttons:** "Used", "Add stock" and "Set counted quantity", in one row of three on phones, each at least 48 px tall.
  - **Layout:** each opens the shared `Dialog` with `placement="sheet"`, a bottom sheet below 640 px (full width, with safe-area padding) and the centred dialog above it.
- **The dialog:**
  - **The context:** the item and its stock ("Tiramisu · 12 box in stock").
  - **The field:** one number field with the unit inside it, − and + steppers (48 px, one step of 1, never below 1 for a change or 0 for a count), `inputmode="decimal"`, and a decimal comma read as a point.
  - **The live line:** "12 box → 10 box", tied to the field so a screen reader reads it there.
  - **Errors:** amount errors (empty, not a number, 0, too many decimals) show under the field, with focus on it.
  - **Starting values:** a change starts at 1; a count starts at the current quantity.
- **One request ID per dialog,** kept across a failed save, a retry and "Save anyway". Taps while saving are ignored: an in-flight guard, and the busy, disabled Save button.
- **After a save:**
  - the dialog closes;
  - the page's quantity and status pill change from the callable's result, with no read;
  - a status region that is always present announces "Used 2 box. Now 10 box.", "Added 5 box. Now 15 box.", "Counted 14 box (was 12 box). Now 14 box." or "Counted 14 box. No change.".
- **A count that conflicts** (`QUANTITY_CHANGED`): the dialog explains it. "Count again" re-reads only the item (one read, no loading screen) and restarts the count from the new quantity. "Save anyway" sends the count without `expectedQuantity`, with the same request ID.
- **Other refusals,** in plain words in the dialog, with focus:
  - **Negative stock:** "There isn't that much “Tiramisu” in stock: this would take it below 0. Check the amount, or set the counted quantity instead."
  - **The rate limit:** "Too many attempts. Try again in N seconds."
  - archived meanwhile, missing, permission, read-only and blocked (these two also re-read the access mode), and a generic retry.
- **Attempts pinned:** the in-memory Firestore now honours `maxAttempts`. A unit test pins `adjustStock` at 10: nine conflicts still land once, and ten give up. Reverting to 5, or not passing the option, is caught.

### D-085 — Phase 4c: an item's History (as designed in D-083, 2026-10-23)

- **Where:** at the bottom of the item page. One timeline, newest first, with the date and time (company time zone) under each entry.
- **Who sees what:**
  - **Managers:** the item's audit entries (`targetType: 'item'`, `targetId`) and its stock movements, the initial movement left out ("added the item" says it).
  - **Employees:** movements only. The page never queries the audit log for them, and the rules would refuse it.
- **Sentences:**
  - **Audit entries:** Activity's `describeEntry`, unchanged.
  - **Movements:** `describeMovement`, built from the movement's own name and unit snapshots, in the same style:
    - "used 2 box of “Tiramisu” (12 → 10)";
    - "added 5 box to “Tiramisu” (10 → 15)";
    - "counted “Tiramisu”: 14 box (was 15)", or ", no change";
    - "added the item “Tiramisu” (12 box)" for the initial movement.
- **Paging:** `createHistoryPager` merges the two sources with a cursor and a buffer each. A source is read again only when its buffer is empty and it has more, and an empty source is always read before anything is taken.
  - **Ties:** newest first; at the same moment an audit entry before a movement; then the document ID, descending.
  - **Size:** 25 a page, "Load more" (the count announced, focus on the first new entry), 8 pages at most, then "Showing the latest 200 entries."
- **Read cost:** at most 25 per source per page, so 50 for managers and 25 for employees. One more read is possible on a manager's last movements page, where the skipped initial movement leaves a short page. An empty source bills 1 read.
- **Changes made on the page:** a saved stock change goes to the top of History straight from the callable's result, with no read. It shows this device's time until the next visit, and is never shown twice once read back.
- **States:** loading (three placeholder rows hidden from screen readers, and "Loading history…"), a failed read with "Try again", "No history yet.", and the cap note.
- **Indexes:** the two deployed with 4a. The emulator doesn't enforce indexes, so the cloud check's list queries are the real-index proof for items; History's queries are first proven on `pilotbin-dev` at rollout.

### D-086 — A note on a stock movement (owner, 2026-10-23; replaces D-025)

- **The field:** a movement may carry one optional `note`: plain single-line text, 1–200 characters. Whitespace is tidied and control and formatting characters are refused (the shared `boundedTextSchema`). It is a new optional field in `stockMovementDocSchema` and in `adjustStock`'s input. The dialog shows a visible counter ("11/200") and leaves a blank note out.
- **Where it lives:** on the movement only. It is never copied into an audit entry (adjustments write none), Activity, an event (the `item.low_stock` payload is unchanged), or a log line (the callable wrapper logs no request data).
- **Who sees it:** everyone who can read movements: every member. History shows it under its entry ("Note: …"), as a text node, so markup is shown and never interpreted.
- **Retries:** a retry with the same request ID returns the first movement and keeps its note.
- **Tests:**
  - **Shared:** the limits and characters, and markup kept as written.
  - **Service:** stored on the movement only; a retry keeps the first note.
  - **The callable over the in-memory database,** with every logger and console call captured, through a save, a refusal, invalid input and an unexpected failure. The note appears in no log line.
  - **Emulator:** a note full of markup is stored and read back as written. It appears in no audit entry or event, even when the change writes an event.
  - **Component:** the note in History is plain text.
  - **Cloud check:** one change in the stock race carries a note. It must be on that movement only (`note-missing`, `note-leaked`).
- **The AI guide's rule 15b,** PRODUCT_SPEC FR-STK-02, DATABASE_SCHEMA and ARCHITECTURE are updated.

### D-087 — One "Update" button on the item page (owner, 2026-10-23; replaces D-084's three buttons)

- **The button:** one "Update" button replaces "Used", "Add stock" and "Set counted quantity".
- **The dialog:** the same bottom sheet on phones and dialog from 640 px, with:
  - one **Quantity** field prefilled with the quantity now;
  - − and + steppers (never below 0) and a decimal keypad;
  - the live line, named by the direction: "Used 1 box: 12 → 11 box", "Added 3 box: 12 → 15 box", or "Confirm quantity 12 box", with Save labelled **Confirm** in that case;
  - the optional note (D-086).
- **What is sent:** always a count with `expectedQuantity` (the quantity the dialog opened at). One request ID per dialog. Taps while saving are ignored.
- **When someone changed it meanwhile** (`QUANTITY_CHANGED`): the dialog reads the item once and says what it changed to. Two choices follow, each with its result shown first:
  - **"Apply my change to the new quantity":** the same difference applied to the quantity now, sent as a change (`mode: 'delta'`).
  - **"Keep my total":** the count, sent without `expectedQuantity`.

  A confirmation (no difference) offers only "Keep my total". If the quantity now can't be read, the dialog says so and still offers "Keep my total". Both choices keep the request ID and the note.

- **The recorded mode,** so the later "please confirm" requests can tell a confirmation from a change:
  - an Update save is `mode: 'set'`. A `set` movement with `delta` 0 is a confirmation; any other delta is a change made by entering the quantity;
  - "Apply my change" is `mode: 'delta'`.

  No new field is needed.

- **The notice,** from the server's delta: "Used 2 box. Now 10 box.", "Added 3 box. Now 13 box.", "Confirmed 13 box.".
- **History sentences** come from the recorded movement, whatever its mode: a lower quantity reads "used 1 box of “Tiramisu” (12 → 11)", a higher one "added 3 box to …", and an unchanged count "confirmed “Tiramisu”: 12 box". The note, if any, is under the entry.
- **Unchanged on the server:** `adjustStock`'s change mode, and its tests.

### D-088 — The emulator suite runs in groups, each with fresh emulators (CI fix, 2026-10-23)

- **The failure:** on GitHub (runs #39 and #40), the kernel killed the Firestore emulator (`SIGKILL`) and the emulator job died. Before that, functions failed to start ("Failed to load function").
- **The cause, measured locally:**
  - The Functions emulator starts a Node worker, each loading the whole functions bundle, for every concurrent call that no idle worker can take, and never stops idle workers.
  - Over the full suite that grew to **104 workers, about 15 GB** (about 200 MB each), plus about 1 GB for the Firestore emulator.
  - Phase 4's functions and races pushed it past what the runner has.
- **The fix:**
  - `pnpm test:emulators` now runs `scripts/run-emulator-suite.mjs` after the builds. Each group of test files gets its own `firebase emulators:exec` against the test emulators.
  - **Groups:** the two suites that call every function (tenant isolation, the entitlement contract) run alone, the rest six files at a time, and the rules files last, together, so their coverage gate (D-052) reads what they evaluated. The list is read from disk, and the runner refuses a test file in a subfolder it would skip.
  - **Measured:** the peak fell to 37 workers (about 7.3 GB). All eight groups passed.
- **The cost:** the local run went from 288 s to 464 s, because each group starts its own emulators. The CI emulator job's limit goes from 20 to 30 minutes.
- **Not changed:** the tests themselves, and how many calls each race makes.
- **Follow-up (2026-11-12): tenant isolation runs in 3 parts.** CI runs #206 and #209 died in group 1 ("The operation was canceled", 11 s of silence first). Tenant isolation alone now calls 58 functions: **~65–77 workers, about 17.5 GB** measured locally, more than D-088's whole-suite peak. `scripts/run-emulator-suite.mjs` runs it three times, each with fresh emulators and `TENANT_ISOLATION_PART=i/3`; the file keeps the tests of its part, chosen by a hash of the operation's (or section's) name (`tests/support/parts.ts`), so no test moves when others are added. Every test runs exactly once; the coverage guard ("every company-scoped function is listed", on the full list) runs in every part, with a check that every name is in exactly one part. Unset, the whole file runs (a run by hand). **Measured:** peaks 6.8, 9.1 and 6.2 GB (26, 37 and 24 workers), 149 s in all against 115 s whole. The emulator job also prints the runner's memory, CPUs and image, memory after each group, and any out-of-memory kill.

### D-089 — The demotion race runs 5 rounds (owner, 2026-10-23)

- **Why:** the members race "two managers demoting each other at once" ran 20 rounds, taking 77–92 s locally against a 120 s limit. It stalled once in the emulator (two calls held each other past the 60 s function limit), and the members tests after it then failed on stale sign-ins.
- **Now:** 5 rounds, still two distinct managers each round. It takes 9.6–21.6 s locally (three runs).
- **Mutation runs:**
  - **The real hole:** a role change with neither guard (the caller's in-transaction re-check and the last-manager check), or with the last-manager check read outside the transaction and no re-check, fails in the race's **first** round, at 3, 5 or 20 rounds.
  - **One guard removed:** removing either guard alone survives the race at every count, 20 included, because the other guard holds. Its own tests catch it instead: the last-manager check by the other members emulator tests, the caller re-check by the service unit test "a caller demoted since the wrapper check gets PERMISSION_DENIED".
  - **So 20 rounds caught nothing that 5 doesn't.** 5 rather than 3 leaves margin for the timing-dependent mutant.
- **The production proof** stays the members cloud check's five real-cloud rounds (D-067, runbook §9).

### D-090 — Contended creates try 10 times, like adjustStock (owner, 2026-10-23)

- **Why:** in a clean-clone run, the items race "ten parallel creates of one SKU" failed once. The emulator's "Transaction lock timeout" used up one call's 5 attempts (Firestore's default), and the caller got `INTERNAL` instead of `SKU_TAKEN`. That's the same failure `adjustStock` met in 4a (D-083).
- **Now:** `createItem`, `createReferenceEntry` and `createCustomField` run through `runContendedTransaction` (`core/transactions.ts`), with `CONTENDED_MAX_ATTEMPTS = 10`. `adjustStock`'s figure is the same constant.
- **Pinned:** each create's service test makes nine attempts conflict, and the tenth still writes once. With ten conflicts it gives up and writes nothing. Setting the figure back to 5, or taking the helper out of any one of the three, is caught.

### D-091 — Phase 4d part 1: correcting a stock change (owner-approved design, 2026-10-23)

The owner accepted the seven recommendations, except that the correction note is **required**. The integrity check gets a revised design first.

- **What a correction is:** a new movement that makes up the difference. History is never rewritten (FR-STK-07, D-008).
  - **The model:** the manager says what the change should have been (`intendedDelta`: "used 3" is −3, 0 undoes it; for the initial movement, the starting quantity it should have had).
  - **The correction's delta:** intended minus recorded, applied to the quantity **now**.
- **What can be corrected:** manual changes, counts and the initial movement. Not deliveries, imports or corrections (`MOVEMENT_NOT_CORRECTABLE`, new).
- **One correction per movement:** its ID is `corr_{movementId}`. Another correction is `ALREADY_CORRECTED` (new); the same submission retried returns the first, `applied: false`. If a correction was wrong, the next step is a normal Update.
- **Who:** managers only (`correct_movements`, a new capability in PRODUCT_SPEC §2). Everyone who reads movements sees corrections, employees included.
- **The note is required:** 1–200 characters of plain text, stored on the correction only (D-086).
- **No time limit, and no audit entry:** the movement is the record.
- **`correctMovement`,** class `write`, runs one contended transaction (10 attempts, D-090):
  - re-checks the membership and the access mode;
  - reads the original, the item and any earlier correction;
  - applies the negative-stock rule; writes `quantity`, `lowStock`, `updatedAt` and `updatedBy` (never `version`);
  - creates the movement (`source: { type: 'correction', refId }` and `correctsMovementId`, both required to agree by the schema);
  - writes the one `item.low_stock` event if the correction makes the item low.
- **History (managers who can write, on an active item):**
  - **The action:** a **Correct** action on each correctable entry. For the starting quantity it sits on the "added the item" entry (managers see that audit entry in place of the initial movement) and targets `init_{itemId}`.
  - **The dialog:** the original line; "It should have been: Used/Added [n] box", or "The starting quantity should have been [n] box"; the live line ("Correction: +2 box, 7 → 9 box", or "That's what was recorded: nothing to correct."); "Why (required)" with the hint "Visible to your team in History" and a counter; and plain-word refusals.
  - **After saving:** the page updates from the result with no read, and the correction appears at the top. "Correction saved. Now 11 box." is shown and announced.
  - **The tag:** a corrected entry gets the "Corrected" tag and no second Correct action.
  - **The sentence:** "corrected Bob Employee's change from Fri 23 Oct, 10:15: used 5 box → used 3 box (+2 box, 7 → 9)"; for the start, "corrected the starting quantity of “Tiramisu”: 12 box → 10 box (−2 box, 7 → 5)". When the original isn't loaded: "corrected an earlier change to “Tiramisu” (+2 box, 7 → 9)".
- **Rollout:** a functions deploy. No new index, and the rules are unchanged.

### D-092 — Phase 4d part 2: the integrity check (owner-approved design, 2026-10-23)

The owner approved the four decisions of the revised note and added four requirements (marked ★).

- **What it compares:** each item's `quantity` with the server-side sum of its movements' `delta` (one aggregation query per item, `stockMovements where itemId == X`, `sum(delta)`). They match within half a step at the item's precision (`|q − sum| < 0.5 × 10^−precision`): every delta fits the precision, so a real difference is at least one step.
  - **New index:** `stockMovements (itemId ↑, delta ↑)`, for the sum. That makes 39 composite indexes.
  - ★ **No movements but a non-zero quantity** is a mismatch (the sum is 0). No movements and 0 is not.
  - This replaces the plan's "quantity vs last movement, chain continuity": the sum needs no ordering, and a broken chain shows up as a wrong sum.
- **The second look:** mismatches from the first pass are read again (item and sum) about a minute later, in the same run. Only those still mismatched are reported, so a change committed between the item read and the sum read isn't. An item deleted meanwhile is skipped.
- **What is checked each day,** with no new field:
  - items with `updatedAt` in the last **25 hours** (an hour's overlap with yesterday's run);
  - plus a rotating seventh of all items by document ID: seven ranges of the first character (`0-9A-Za-z`, byte order), day number mod 7. Every item is checked at least once a week.
  - ★ **Archived items are included in both sets.**
  - ★ **The seven ranges cover every possible first character,** including IDs from other creation paths (Firestore auto-IDs, `uuid`s, anything below `0` or above `z`): the first range is open below and the last open above. A test walks every UTF-16 first character.
- **Report-only:** nothing is repaired. A confirmed mismatch writes one ERROR line, `integrityCheck mismatch`, with `job`, `companyId` and `itemId` only: never a name, a quantity or a note.
  - **Per run:** one INFO line, `integrityCheck`, with counts only (`companies`, `itemsChecked`, `mismatchesFound`, `mismatchesConfirmed`, `rotation`, `failed`).
  - **A company that fails** logs the usual `integrityCheck failed for one company` WARN and is counted in `failed`; the others still run.
- **Alerts (production checklist, runbook §10):** one log-based alert on the ERROR line; ★ a missed-run alert when no healthy run line, the INFO line with `failed` = 0, has been written in 36 hours. A run in which a company couldn't be checked counts as missed (owner, 2026-10-23).
- **The job:** `integrityCheck`, daily at **03:15 UTC** in `northamerica-northeast2`; no retries, one instance, one run at a time, 540 s timeout, 256 MiB. Its reads go through `jobCompanyDoc`/`jobCompanyCollection` (the job-only helpers, lint-allowlisted); the store has no write call, and a test scans it for one.
- **Tests:**
  - **unit (fake store):** both sets, deduplicated, the 25-hour edge; drift reported after the second look and not repaired; a transient mismatch suppressed; the orphan rule; no wait when nothing is suspect; one company failing; the tolerance;
  - **rotation:** every first character in exactly one range, IDs from every creation path, seven days cover all seven ranges;
  - **logger:** IDs and counts only;
  - **emulator (through the test-only probe, real reads):** drift in changed and rotated items, archived ones included, an orphan item, an old drifted item outside today's range skipped, quantities unchanged afterwards; items changed through the callables match.
- **Mutation-checked:** the drift not reported; the store repairing it (unit and emulator); no second look; archived items left out of the changed set (emulator); the rotated set ignored; a rotation range skipped; a quantity in the ERROR line; the orphan rule dropped; no tolerance; a 24- or 26-hour window. All caught.
- **Rollout:** indexes first (wait for 39 READY), then functions (`correctMovement` and `integrityCheck` are new). Rules are unchanged.
- **Cloud check:** the items check forces the job once on `pilotbin-dev` against a drift it seeds in its own company. It must report that item, nothing else there, and no failed company (runbook §13.5 line 13, §14). Line 12 checks corrections (D-091).

### D-093 — "Please confirm quantity" requests (owner-approved spec, 2026-10-23; fitted by D-109, D-110 and D-111; **built and rolled out to `pilotbin-dev`**, 2026-10-27)

A manager asks the team to check the stock of chosen items, for example: "It's been a month since we updated the inventory of black inks. Please confirm quantity. Thanks!" The owner answered the spec's seven questions and made two design changes (marked ★). The feature is not started; photos (Phase 3 slice 7) come first.

- **Who:** managers send and cancel (a new capability, `request_confirmations`). **All active members** receive it, managers included.
- **The items:** chosen items, or a whole category or location, which is turned into its active items when sent (items added later are not included).
  - **One open request per item.** Items already in an open request are skipped, and the result reports how many ("3 items are already waiting for confirmation").
  - **No adding items** to an open request: cancel it and send a new one.
- **An answer:** any save of the Update dialog on the item after the request was sent: a confirming count (`set`, delta 0, D-087), a changed count, or "Apply my change" (`delta`). These all go through `adjustStock`. A manager's own Update answers too.
  - **Corrections don't answer,** and neither do imports, deliveries or edits.
  - **First save wins.** The item is answered once; later saves are ordinary changes, and the item shows who confirmed it and when.
  - **The dialog says so:** when the item has an open request, it says that saving answers the request.
  - **The item notice has a one-tap Confirm.** It is an Update save of the quantity shown, with `expectedQuantity`; if the stock changed meanwhile, the Update dialog opens with the conflict choices (D-087).
- **States:** `open` → `done` (every item answered or archived) or `cancelled` (by a manager).
  - **Due date:** 7 days by default (the manager may choose 1–30 days; this range is a proposal). After it, the request is shown as **Overdue**. There is no auto-close, so no scheduled job.
  - **Archiving an item** in an open request marks it `archived` there.
- **★ Where it shows, and the data:**
  - **No "Needs confirmation" filter on the Items list:** it would multiply the composite indexes.
  - **The banner** on Items ("5 items need your confirmation") counts `items where pendingConfirm == true`: one `count()` on a single-field index, with no composite index. Archiving clears the flag, so no status filter is needed.
  - **The request's own `items` subcollection** lists its items. The banner links to the open requests, each listing its items with their state.
  - **The item page** shows the message and the one-tap Confirm.
  - **The answer finds its request through `confirmRequestId` on the item,** next to `pendingConfirm`. Not in the owner's answer, but needed so `adjustStock` reaches the request's item document inside its transaction without a query. It is not queried, so it can be exempted from single-field indexing.
  - **Managers' Requests view:** open, overdue and done requests, with progress ("12 of 20 confirmed") and who answered each item.
- **★ Sending and cancelling never change an item's `updatedAt` or `version`:** they set or clear only `pendingConfirm` and `confirmRequestId`. So a request doesn't move items in "Recently updated", doesn't conflict with an open edit form (`expectedVersion`), and doesn't add items to the integrity job's changed set. `updateItem` must keep both fields (to test). An answer is a stock change, so it updates the item as `adjustStock` already does.
- **The data:**
  - `companies/{cid}/confirmRequests/{rid}`: the sender, the message, the scope (items, or a category or location ID), `itemCount`, `remaining`, `status`, `dueAt`, `createdAt`;
  - `…/items/{itemId}`: `{ status: open | answered | archived, movementId?, answeredBy?, answeredAt? }`.
  - **An answer** (in the `adjustStock` transaction, only when `confirmRequestId` is set): mark that item answered, clear both item fields, lower `remaining`, and set `done` at 0.
- **Limits:** fixed caps in config, not plan limits:
  - at most **200 items** per request;
  - at most **20 open requests** per company;
  - the message: **1–300 characters of plain text** (the note's rules, D-086);
  - a per-user rate limit on sending.

  Read-only and blocked companies can neither send nor answer. The banner is hidden in read-only mode.

- **The transaction write limit:** sending at the cap writes 200 items and 200 request items, plus the request, the audit entry and the event (about 404 writes). Cancelling writes up to 200 items, 200 request items, the request and the audit entry. Both are designed to stay under 500, Firestore's per-transaction write limit as documented. **Tests required:** a send and a cancel of exactly 200 items, on the emulator and in the cloud check, since the emulator may not enforce the limit exactly as production does. A 201st item is refused before anything is written.
- **Audit and logs:**
  - **Audit:** `confirm_request.created` and `confirm_request.cancelled`, with the item count and scope, never the message.
  - **Answers:** the movement is the record, and the request item points to it.
  - **Logs:** IDs and counts only.
- **Phase 9:** sending writes a `stock.confirm_requested` event now, which the Phase 9 dispatcher turns into notifications (it skips events older than 24 hours, D-069). Until then the banner is the delivery. There is no email.
- **Rules and indexes:**
  - **Rules:** members read `confirmRequests` and their `items`; no client writes. Both are added to the registry and the coverage gate.
  - **Indexes:** `confirmRequests (status, createdAt ↓)`, and the request items `(status, …)` if their list is filtered. None for `items`.
- **Read cost:**
  - **Banner:** one `count()` per Items load.
  - **Requests and their items:** at most 25 per page.
  - **Answering:** no extra read, since the item is already read; it adds two writes.
  - **Sending:** up to 200 item reads.
- **Slices:**
  1. Schemas (the optional item fields deployed first), registry, rules and indexes.
  2. The `sendConfirmRequest` and `cancelConfirmRequest` callables, and the hooks in `adjustStock` and `archiveItem`. Tests: the 200-item send and cancel; two members answering one item; parallel answers on different items; archiving during an open request; `updatedAt` and `version` unchanged; `updateItem` keeping the fields; the concurrency and integrity suites again.
  3. The manager UI: sending from a selection, a category or a location, and the Requests view.
  4. The member UI: the banner, the open requests, the item notice with one-tap Confirm, and the dialog line.
  5. A cloud check line and the rollout (indexes first).
- **Risks:**
  - it touches `adjustStock`, the core stock path;
  - `remaining` is a hot field on one request (parallel answers contend; D-090's 10 attempts cover human-speed answers);
  - a 400-write send contends with stock changes on its items;
  - deploy order for the strict item schema.

### D-094 — Item photos (Phase 3 slice 7; the owner's answers, 2026-10-24)

The owner's answers to the photos design note, in one message replacing the earlier ones. They build on D-023 (upload intents) and D-072 (client re-encode, no new dependency). 7a (back end), 7b (the UI) and 7c (the photos cloud check) are built; the rollout is runbook §15.

- **Who:** every active member, employees included (`manage_item_photos`), may add, replace and remove an item's photo, on active items, in companies with full access (class `write`). Outsiders and removed members are refused.
- **What changes:**
  - **The item:** `updatedAt` and `updatedBy` change; `version` doesn't, so an open edit form stays valid.
  - **Audit:** `item.photo_added`, `item.photo_replaced` or `item.photo_removed`, with the actor and the item (`targetId`, and the item name in `metadata`). Never a file name, a path, a URL or a token (tested).
  - **Replacing** deletes the old files, and the new files have new download tokens. **Removing** deletes both files.
- **The UI (7b):** the photo is added after the item is saved. A failed upload shows "Item saved, photo failed, try again".
- **Files:**
  - **always JPEG;**
  - **the photo:** at most 1600 px on its long side;
  - **the thumbnail:** at most 320 px;
  - **each file:** at most 2 MB.
- **In the browser (7b):** it decodes the picture, draws it on a canvas and encodes both JPEGs. That also drops all metadata.
  - **Orientation:** `createImageBitmap(file, { imageOrientation: 'from-image' })` may not apply the camera's orientation in every Safari.
  - **The fallback:** decode through an `<img>` element (`decode()`), which current browsers draw with the photo's orientation applied, and check at start-up with a tiny embedded JPEG tagged "rotate 90°" whether this browser does that. If it doesn't, read the Exif Orientation tag from the file's bytes and rotate or flip the canvas by hand. Either way the drawn picture is upright before encoding.
  - **Inputs:** HEIC from an iPhone works where the browser can decode it (Safari). Elsewhere it is refused with a plain message.
- **On the server:** checked, never decoded (no image library). The checker (`features/photos/service/jpeg.ts`):
  - walks the JPEG's segments and reads the size from the frame header;
  - **refuses:** anything before the start marker or after the end marker (polyglots), truncated or malformed segments, no frame or two, lossless, arithmetic-coded or hierarchical JPEGs, and anything over the size or side limits;
  - **strips:** APP1–APP13, APP15 and comments, which include Exif with GPS, XMP, ICC and Photoshop data;
  - **keeps:** only what decoding needs.
- **Server-side metadata stripping: yes,** tested with a fixture that carries GPS coordinates.
  - **The fixture is real:** Apple's ImageIO reads its location (43.653 N, 79.382 W). After stripping, ImageIO finds no GPS and the file still decodes (checked by hand once, 2026-10-24).
  - **In the tests:** the stripped output has no Exif, no GPS tag and no coordinates, and is byte for byte the same as the stripped clean file.
- **The download URL is stored on the item** (`photo.url`, `photo.thumbUrl`), so lists and item pages need no extra read. See SECURITY §6.4 for what the URL allows.
- **SECURITY §6.3 amended:** "client re-encodes; server checks and strips metadata".
- **The flow:**
  1. **`createUploadIntent`** `{ companyId, itemId, kind: 'item_photo', requestId }` writes `uploadIntents/{id}` (server-only), and returns the two staging paths and the expiry. Details:
     - **Limits:** 2 MB per file, `image/jpeg`, 10 minutes.
     - **Tokens:** the two download tokens the stored files will get, chosen now.
     - **Retries:** the intent ID is derived from the requestId, so a retry returns the same intent.
     - **Rate limit:** counted against `photoUploadsPerHourPerUser` (60). The key is optional in the config schema, so older configs keep working, and `createUploadIntent` alone fails closed without it.
  2. **The browser uploads** `staging/{cid}/{intentId}/photo.jpg` and `thumb.jpg`. Staging is top level so that one bucket lifecycle rule (`matchesPrefix: staging/`) covers every company.
  3. **`attachItemPhoto`** `{ companyId, intentId, requestId }`:
     - only the intent's own user, within 30 minutes of its creation;
     - checks and strips both files, and stores them at `items/{itemId}/photos/{intentId}/` with the intent's tokens;
     - in one transaction, sets the item's photo, marks the intent used and writes the audit entry;
     - afterwards, deletes the staged files and the files of the photo it replaced.

     Any refusal is `PHOTO_INVALID` (a bad or missing file) or `UPLOAD_EXPIRED` (too late, or used for another photo). The reason is logged with the IDs, never returned.

  4. **`removeItemPhoto`** `{ companyId, itemId, requestId }`.
- **The race guard (as proposed):**
  - every upload has its own folder (its intent ID), so no two uploads write the same file;
  - the transaction sets the photo, and reads the `photo.intentId` it replaces;
  - after the commit, the replaced or removed files are deleted;
  - a failed attach deletes the files it stored, unless a parallel retry of the same intent made them the photo.
  - **A double tap is safe:** every attach of one intent writes identical files with the intent's tokens.
  - **Tested on the emulator:** two members replacing at once (3 rounds); two removing at once; a replace racing a remove (3 rounds); a double tap. Each ends in one final state, with the item's photo and exactly its two files (or none), no staged files, and URLs that serve.
  - **Staged exactly in unit tests,** because the emulator doesn't produce these interleavings on demand: one user's calls are serialized by the per-user rate-limit counter, and a remove's short transaction usually wins. Using the fake store's commit hook:
    - a parallel retry of the same upload commits first;
    - a replace commits while a remove runs;
    - an attach fails after a parallel retry of the same upload made its files the photo.
- **Mutation-checked (all caught):**
  - **The checker:** trailing data accepted; Exif kept; no side limit; no byte limit; no JPEG signature check.
  - **The service:** attach bumps `version`; a URL in the audit entry; replaced files kept; removed files kept; someone else's intent attachable; new random tokens per attach; archived items accepted (attach and remove); staged originals kept; no rate limit; employees without the capability.
  - **The Storage rules:** any member uploads to an intent; no membership check; expired intents accepted; any verified user reads photos.
  - **The race guard:** a used intent attached again; a remove deleting what it read before its transaction; a failed attach deleting a retry's committed files. These three survived the emulator races and are caught by the staged unit tests above.
- **Storage rules v1:**
  - **create in staging:** only the two file names; an active member (re-read); the intent's own user; unused and unexpired; the size and content type the intent allows;
  - **get of a checked photo:** active members of the company;
  - **everything else is denied.**
  - **Firestore reads:** exactly two per request (the membership and the intent), the limit for Storage rules. Those reads don't go through the Firestore rules, which deny clients the intents (shown on the emulator).
- **Found on the emulator:**
  - **Overwrites:** an upload over an existing staged file counts as a create, and `resource == null` (to forbid it) failed once any object existed in the bucket. So the rules don't rely on it. Replacing one's own staged file before attaching is harmless, because attach checks what it reads and stores its own copy.
  - **Deleted files:** the URL of a deleted file answers 403 there. **Production answers 401** (measured on `pilotbin-dev`, 2026-10-24: 200 before the delete, 401 immediately after and for the next 3 minutes, with no caching). The first photos check run reported `(old-url-served)` on the two flow lines because the check expected 404 or 403; the check now treats 401, 403 and 404 as gone.
- **Before 7a, what a tokened URL does under App Check:** Firebase's documentation doesn't say. The App Check pages list Cloud Storage among the enforced products, but don't mention download URLs. The only explicit claim found that a tokened URL bypasses the rules is a developer report (firebase-js-sdk issue #5342, 2021).
  - **On the emulator:** a URL with its token is served with no sign-in at all, so the rules aren't consulted.
  - **App Check can't be tested locally.** The Storage emulator has no App Check. A browser's `<img>` request also can't carry the App Check header, so tokened URLs are expected to be served without App Check too.
  - **So:** SECURITY §6.4 treats the tokened URL as a bearer credential that bypasses both, and `cloud-check-photos` (7c) proves it on `pilotbin-dev`.
- **`cloud-check-photos` (7c), the isolation test:** it proves what App Check refuses, each case with a control that rules out the rules.
  - **A direct authenticated read** (`…/o/<path>?alt=media` with the member's ID token and no download token): without App Check it must be refused; with App Check, 200 (the control).
  - **An upload** to a valid intent with the member's ID token: without App Check refused; with it, 200 (the control).
  - **The tokened URL,** with no ID token and no App Check: its status is recorded. 200 is the expected bearer behaviour; anything else fails the line, because SECURITY §6.4 would then be wrong.
  - **Also:** the old URL refused after a replace and after a remove; an outsider's, a removed member's and forged tokens' direct reads refused; cleanup.
- **By hand on a real iPhone and an Android phone (7b):**
  - a photo from the camera, portrait and landscape, upright after upload;
  - a photo from the library;
  - an iPhone HEIC;
  - a large original (12 MP or more) that still re-encodes;
  - the thumbnail in the list;
  - a replace and a remove;
  - a failed upload ("Item saved, photo failed, try again"), using airplane mode during the upload;
  - an employee's account sees and uses all photo controls.
- **Production checklist (runbook §10):**
  - a per-project lifecycle rule deleting `staging/` objects after 1 day;
  - the cross-service IAM grant at the first Storage rules deploy;
  - the config's `rateLimits.photoUploadsPerHourPerUser` (`seed-config --set rateLimits`, since `--add-missing` adds only top-level keys).
- **Phase 8:** company deletion must delete the company's photo files (`companies/{cid}/items/…` and `staging/{cid}/…` in Storage), not only its documents.
- **7b, the photo UI (built 2026-10-24):**
  - **Item page:**
    - the full photo, with the item's name as its alt text, in a box sized from its own width and height so the page doesn't jump; or a neutral "No photo yet" placeholder;
    - **Add photo** or **Replace photo**, and **Remove photo** after a confirmation, for every member on an active item in a company with full access;
    - nothing to change on an archived item or without write access, though the photo still shows.
  - **List:** a 44 × 44 thumbnail (40 on desktop rows), lazily loaded and decorative (the name is beside it), or a neutral placeholder icon. It replaces the status-coloured tile on phone cards; the status pill still says the status.
  - **The picker:** `accept="image/*"` and no `capture`, so a phone offers both the camera and the library.
  - **Re-encoding:** the orientation fallback as decided above.
    - **Learned once per page:** a tiny embedded JPEG tagged Orientation 6 is drawn through `createImageBitmap(…, { imageOrientation: 'from-image' })`, then through an `<img>`, and its pixels say which one came out upright; if neither did, the tag is read from the file and the canvas is turned by hand.
    - **Limits:** originals over 50 MB or 60 million pixels, or a canvas the browser can't make, are "too large to process"; the JPEG quality steps down (0.85, 0.72, 0.6) until each file fits in 2 MB.
  - **Messages:** plain words for an unsupported file, HEIC outside Safari, too large to process, an upload that failed, a photo the server refused, an upload that took too long, and rate limiting with the seconds to wait.
  - **Progress and focus:** stages ("Preparing", "Uploading… n %" with a progress bar, "Saving") and the result ("Photo added/replaced/removed.") are announced in a live region. A refusal is an alert that takes focus. After a remove, focus moves to **Add photo**.
  - **Double taps:** one photo action at a time; a second tap or pick meanwhile is ignored.
  - **Add item:**
    - **Photo (optional)** is prepared as soon as it's picked (a bad picture says why at once) and sent after the item is saved;
    - **a failed send:** "Item saved, photo failed, try again." with the reason, **Try again** (the same photo, the same item, no second item) and **Open the item without a photo**.
  - **Upload retries:** the Storage SDK retries a failing upload for up to 10 minutes by default. The client caps it at 30 seconds, so a bad connection gets "didn't upload, try again" quickly.
  - **Local development and E2E:** a new public variable `NEXT_PUBLIC_EMULATOR_STORAGE_PORT` (default 9199, the dev emulators), and the E2E runner now starts the Storage emulator too.
  - **Hosting (ENVIRONMENT_SETUP §6):**
    - **Today:** there is no Content-Security-Policy yet (`vercel.json` doesn't exist; Phase 0 task 8 / Phase 10), so nothing blocks the images now. (Since D-141 the host is Firebase Hosting; its baseline CSP sets only `frame-ancestors`, `base-uri` and `object-src`, so it still blocks no image.)
    - **When it is added:** `img-src` must allow `https://firebasestorage.googleapis.com` (photos and thumbnails) and `blob:` (the Add item preview). `connect-src` must allow `https://firebasestorage.googleapis.com` (the uploads), next to the existing Firebase endpoints.
    - **No camera permission is needed:** the file picker doesn't use `getUserMedia`, so a `Permissions-Policy` of `camera=()` is fine.
- **7b tests:**
  - **Component tests, with axe in every state:**
    - `orientation.test.ts`: the tag in both byte orders, and every transform against the Exif definitions;
    - `encode-photo.test.ts`: the three orientation paths each end upright, plus sizes and refusals;
    - `item-photo.test.tsx`, `item-create-photo.test.tsx`, `photo-thumb.test.tsx`, `photo-messages.test.ts`;
    - the item page's photo controls (employees included, none when read-only or archived).
  - **E2E journey 5** at both widths on the Storage emulator, with real encoding in Chrome:
    - a manager adds, replaces (a portrait photo tagged Orientation 6 is stored 32 × 64 with red on top) and removes;
    - the list thumbnail;
    - an employee does the same, and a text file and a HEIC are refused in plain words;
    - Add item with a failed upload, retried;
    - an archived item with no controls.
- **7b mutation-checked (all caught):** a wrong orientation-6 transform; the manual path ignoring the tag; detection always "manual"; a forced `capture`; the alt text; the photo's size attributes; a thumbnail not lazy or not fixed size; double taps uploading twice; remove without confirmation; the alert not focused; no live region; controls without write access (caught after a test was added); Add item navigating despite a failed photo; the retry pointing elsewhere; HEIC not recognised by name; no 2 MB check; rate-limit seconds dropped; upload failures shown as generic.
- **The owner's notes on 7b (2026-10-24), built with 7c:**
  - **The status chip stays on phone cards,** with its dot and text (pinned by a test).
  - **A retry never creates a second photo.** Each chosen photo has one upload session (the intent's request ID and the attach's request ID), reused on every retry:
    - the item page's **Try again** after a failed upload, and Add item's;
    - the server returns the same intent for the same request ID;
    - attaching a used intent changes nothing;
    - if Storage refuses the files on a retry (the intent is used, because an earlier attach went through and only its reply was lost), the same attach reports that photo;
    - if the intent's upload time has passed, attach is tried first: "already attached" ends there, and only an intent that never became a photo (`UPLOAD_EXPIRED` or `PHOTO_INVALID`) gets a new session.
    - at most one new session per send: a brand-new intent that came back already expired gives "didn't upload, try again" instead of looping (found while recording which test catches each mutant).
  - **The photo CSP needs are in the production checklist** (runbook §10, plan Phase 10).
- **7c, `cloud-check-photos` (built 2026-10-24; first run on `pilotbin-dev` with the rollout, runbook §15):**
  - **Lines:** App Check on an upload and on a direct signed-in read, each without the token (refused) and with it (the control, served); the tokened URL recorded against SECURITY §6.4; the full flow for a manager and an employee; refusals (outsider, forged tokens, expired intent, a used intent attached again or by someone else, an old intent after a replace); the two-member race; archived items; cleanup including the Storage files.
  - **Pure rules** live in `photo-check-rules.ts` and are tested. The check refuses any bucket but `pilotbin-dev`'s default, before anything else.
  - **What isn't tested offline:** the check's own network sequence can only run against the cloud. Its guards and output discipline are tested on the built bundle, with network use made fatal.
- **The retry and the check rules, mutation-checked (all caught):**
  - **Retries:** a retry asking for a new intent; attaching with a new request; no attach after a refused upload (the lost reply); a new session without trying attach first, and on any refusal; a new session on the item page's Try again and on Add item's retry.
  - **Check rules:** 404 counted as refused; the App Check verdict ignoring the control, or passing when served; the folder check ignoring extra files; the race ignoring staging leftovers or accepting a stranger's photo; Exif never found; the documented status changed.
- **Not built:** the usage counter `meta/usage.storageBytes` is not maintained, since storage is bounded by `maxItems` × about 2.5 MB.

### D-095 — An App Check debug token for the dev server on a phone (owner, 2026-10-24)

- **Why:** the photo checks on a real phone (runbook §15.6) use the cloud-dev server at the computer's LAN address. There, App Check can't get a token: the reCAPTCHA Enterprise key allows only `localhost`, and an IP address can't be added to it. Every App Check-protected call then fails.
- **Decision:** a development-only App Check debug mode in `apps/web/lib/firebase/client.ts`. When `NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN` is set and the code runs under the dev server (`process.env.NODE_ENV === 'development'`), it sets `self.FIREBASE_APPCHECK_DEBUG_TOKEN` to that value before `initializeAppCheck`. Everything else is unchanged.
- **Builds never contain it:** `next build` replaces `NODE_ENV` with `'production'`, so the whole block (and the inlined value) is dropped. The token is read nowhere else; `lib/env.ts` doesn't read it (a test pins that).
  - **Proof:** the E2E runner builds the static export **with a sentinel token set**, and refuses to run if the export holds the sentinel, any assignment to `FIREBASE_APPCHECK_DEBUG_TOKEN`, or the guard's messages.
  - **What remains:** Firebase's own App Check SDK _reads_ `self.FIREBASE_APPCHECK_DEBUG_TOKEN` in every build; nothing in a production build sets it.
- **Only `pilotbin-dev`, only cloud-dev mode:** `devAppCheckDebugToken` (`lib/firebase/setup.ts`) refuses a set token in emulator mode, for any project but `pilotbin-dev`, or if it isn't shaped like a debug token. The app fails closed with a setup error.
- **A credential, kept out of the repo:** the value goes only in `apps/web/.env.cloud.local` (git-ignored; `pnpm dev:web:cloud` reads every declared variable from that file only). `.env.example` lists it, marked as a credential.
  - **Its life:** it is registered in the console (App Check → Apps → the web app → Manage debug tokens) for the phone test, and deleted there afterwards.
- **Amended (D-149):** phone tests now use staging (`https://staging.pilotbin.com`, `pilotbin-dev`'s Hosting site) with the real reCAPTCHA key, so the long-lived cloud-dev debug token is no longer needed and is to be deleted (console and `apps/web/.env.cloud.local`; Phase 10 checklist). Because `pilotbin-dev` serves a public site, its debug-token list stays empty except while a cloud check runs, cleaned up straight afterwards; production's is always empty. The code path above stays, guarded as it is.
- **Tests:**
  - the guard: allowed only for `pilotbin-dev` in cloud mode with a token's shape; refused for other projects, the emulators and malformed values;
  - the client: set before App Check starts under the dev server; never under `production` or `test`; refused before anything starts for another project;
  - the build check above.
- **Mutation-checked:**
  - **caught:** any project allowed; any value accepted; the block running outside the dev server; the token set after `initializeAppCheck`; the guard skipped;
  - **caught by the build check, each with its own message:** the development guard removed, and the token read outside the guard;
  - **equivalent:** removing the emulator refusal, because emulator mode already requires a `demo-` project, which the project check refuses.

### D-096 — The member list is for managers only (owner, 2026-10-25)

- **Why:** employees saw the whole team (names and roles), and could read every member document directly, emails included (the D-068 beta limitation, SECURITY §4).
- **Decision:**
  - **Navigation:** Members is managers-only, in the desktop sidebar and on the phone bar (`managersOnly`, like Catalog, Activity and Settings). An employee's navigation is Items alone.
  - **The page:** an employee who opens `/c/members/` gets "Only managers can manage members." and nothing else. The team component isn't mounted, so nothing is read and nothing can flash. A manager demoted on the page switches to the notice at once and the listener closes (the role comes from the live member document). The gate is a new capability, `view_members` (managers), in the shared matrix.
  - **Security Rules:** `companies/{cid}/members/{uid}` is read by an active manager (every document, and the list), or by an active member for their own document only: `activeMember(cid) && (memberUid == request.auth.uid || role == 'manager')`, which looks the caller's member document up once. Listing is managers only (rules are not filters). The registry has a new read intent, `managerOrSelf`.
  - **Leaving:** the owner chose to drop the employee's Leave from the Members page; an employee leaves only from the suspended-company screen (D-067 decision 1), or is removed by a manager. `leaveCompany` is unchanged on the server. The members page's exception to the suspended screen now applies to managers only, so a suspended company's employee always gets the suspended screen, with its Leave.
- **Audit of every members read (before the rules change):**
  - **Web, the user's own document:** `useCompanyAccess` (the company gate: role and status, live). Still allowed.
  - **Web, the list:** `useMembers`, used only by the Members page. Now mounted for managers only.
  - **Company switcher and onboarding:** read `users/{uid}/memberships`, not members. Unaffected.
  - **Accept invite, and every other callable** (`inviteMember`, `updateMemberRole`, `removeMember`, `leaveCompany`, `createCompany`, the company-context check in every callable, the company profile's active-manager query, `backfill-usage`): the Admin SDK, which the rules don't apply to. Unaffected.
  - **Names:** History (`performedByName` on movements), Activity (`actorName` on audit entries), "Added by" (`createdByName` on items) and the Update dialog's optimistic line (the signed-in user's own name) are stored snapshots or the user's own profile; nothing reads members for a name. The "names cache" (`reference-names`) holds categories, suppliers and locations, not people.
- **Tests:**
  - **Rules:** the registry-driven matrix now covers `members` with Bob's own document and his manager's (both companies); explicit cases for an employee (own document only, no list, not even a list narrowed to his own uid), a manager (every member, removed ones too, and the list), across companies (a manager of B reads nothing of A, even by guessing an ID), and a role change applying on the next read both ways. The rules cost test: the manager's list still costs one member lookup whatever its size, and an employee's refused read or list costs one.
  - **Web:** the shell (no Members link for employees; an employee of a blocked company on the members address gets the suspended screen); the page (the notice only, no member, invite or usage hook runs; a demoted manager switches to it); the matrix.
  - **E2E (journey 6, both widths):** described in TEST_STRATEGY. Journeys 2 and 3 now expect Items alone in an employee's navigation.
  - **Cloud:** `cloud-check-items` line 11 (runbook §13.5): over the real services, the employee reads their own member document, is refused the manager's and the list (403), and the manager lists. Its verdict is a pure function (`member-check-rules.ts`) with unit tests.
- **Mutation-checked:**
  - **Rules (emulator), all caught:** the old rule (every member reads every member); managers only (no own-document read); the own-document branch without an active membership (removed and unverified users read their own); the uid compared the wrong way; the manager branch reading the target's role instead of the caller's.
  - **Web, all caught:** Members back in employees' navigation; the blocked-screen exception for employees again; no gate; a gate on a capability employees have; the list hook called before the gate; `view_members` granted to employees.
  - **The E2E flash watcher:** a page that renders the team for one render, then the notice, **survived twice at first**. The watcher read the page's text when its callback ran (by then React had removed the list) and observed the root element, which doesn't exist yet when an init script runs. It now observes the document and reads each added node's own text; the same mutant is caught ("Team" seen), and the real page passes.
  - **The cloud check's verdict, all caught:** no control; the other document or the list not checked; any refusal status accepted; an allowed read not failed; the manager's list not required.

### D-097 — An order link on items (owner, 2026-10-25)

- **What:** an optional `orderLink` on an item: where to order it when it runs out, such as a shop's product page. The **Order link (optional)** field sits directly under Name on Add and Edit, with the hint "Where to order this when it runs out, such as the shop's page for it, like shop.example.com/item." (amended by D-114: until then it said "Starts with https://" and refused an address without it).
- **Amended by D-114 (2026-10-27):** the forms now complete what a person types before checking and sending it (no scheme gets `https://`; `http://` becomes `https://`); every other rule below is unchanged, and the server still accepts only an `https://` address.
- **One rule, shared** (`packages/shared/src/schemas/order-link.ts`), used by the form and enforced by `createItem` and `updateItem`:
  - spaces around it are trimmed;
  - at most 500 characters, both as typed and once normalised (an IDN host in punycode or a percent-encoded path can grow);
  - no whitespace or control character inside, checked before parsing, because the URL parser silently drops tabs and newlines;
  - the text itself must start with `https://`, and contain no `\`: the parser alone would accept `https:x.com` and turn `\` into `/`;
  - no username or password;
  - stored as the URL parser's `href`, and an item document only accepts an address that is exactly its own normalised form;
  - everything else is refused: `javascript:`, `data:`, `http:`, `mailto:`, a bare host, `//host`.
- **Permissions (D-077):** any member sets it when creating an item; only managers change or clear it, which `updateItem` (managers only) already gives.
- **Display:** in Details, an "Order link" row with the host (e.g. `amazon.ca`, `www.` dropped; punycode for an IDN, so a look-alike can't pass as another name); and a **Where to order · host** button in the stock section when the item is Low or Out of stock (not on an archived item). Both are `<a target="_blank" rel="noopener noreferrer nofollow">`, say "(opens in a new tab)" to screen readers, and re-check the address before it becomes an `href`. Never rendered as HTML; the full address isn't shown as text.
- **Never fetched** by the server (no previews, no redirects followed).
- **Audit, never the address:** `item.created` gets `orderLink: 'added'`; `item.updated` gets `changedFields` with `orderLink` and `orderLink: 'added' | 'changed' | 'removed'`. Activity says "…with an order link", "added an order link", "changed the order link", "removed the order link"; any other value is ignored. Not in events, movements or logs (the callable wrapper logs no input).
- **Schema:** DATABASE_SCHEMA §3.10. Not queried, so no index.
- **Duplicate** (slice C) copies it.
- **Tests:**
  - **the validator:** every refused shape above, control characters including NUL and a non-breaking space, Unicode paths and IDN hosts (`bücher.de`, `例え.jp`), 500 exactly, 501, a million characters, and an address that grows past 500 when normalised;
  - **the schemas:** create, update (clearing with null) and the stored form;
  - **the service:** stored, added, changed, removed, the same address again is no write, other edits keep it; the address is in no other document;
  - **the callables (emulator):** an employee creates with a link (normalised); six unsafe shapes refused with `INVALID_INPUT` and nothing written; an employee's change or clear is `PERMISSION_DENIED`; the manager's `javascript:` is `INVALID_INPUT`; change and clear work; the audit holds added, changed, removed and the address is nowhere in audit, events or movements;
  - **the rules:** no client (manager or employee) sets or clears `orderLink` directly;
  - **the UI:** the field's place, hint and type; the error with focus; create and edit payloads; the item page's link, button and attributes for Low, Out, In stock and archived; a stored `javascript:` never becomes a link; Activity's wording;
  - **E2E** (journey 3, item form part, both widths) and **cloud-check-items** lines 12–14 (runbook §13.5, §17).
- **Mutation-checked, all 40 caught:**
  - **the validator (12):** no trim, whitespace or control characters allowed, the `https://` prefix or backslash check removed, credentials (or a username alone) allowed, no length check after normalising, the raw text stored, the limit off by one, the stored form not compared, `www.` kept in the host;
  - **schemas (2):** the create input unchecked, the update unable to clear;
  - **the server (6):** not stored on create; the address in the create or update audit; the update ignoring it; clearing not deleting the field; "removed" reported as "changed";
  - **the form (6):** not checked, not sent on create, never sent on edit, not filled from the item, moved below SKU, the hint dropped;
  - **the page (7):** no `nofollow`, the same tab, the `href` not re-checked, the full address as text, the button when In stock, the button not when Out, no Details row;
  - **Activity (2) and the cloud check's verdicts (5).**
  - Three mutants first didn't apply (Prettier had reformatted the lines) and one was written wrongly (it didn't move the field); all four were redone and caught.
  - **Equivalent, not run:** the `protocol === 'https:'` check after parsing, which the raw `https://` check already guarantees.

### D-098 — Duplicate an item (owner, 2026-10-25)

- **The menu:** each active row of the item list has a "⋯" button (`components/ui/menu-button.tsx`): 44 px, named "More actions for <item>", outside the row link (a button can't sit inside a link), so tapping the row still opens the item. It follows the WAI-ARIA menu button pattern: Enter, Space or Arrow Down opens on the first item, Arrow Up on the last; arrows wrap, Home and End jump; Escape closes and returns focus; Tab closes and moves on; a tap outside closes. One item: **Duplicate**, a link to `/c/items/new/?from=<id>`. Shown to every member, on active rows, while the company can write. The same component serves the item page's actions (slice D).
- **The form:** Add item with `from` reads that item once, then pre-fills (`duplicateDraft`): the same category, supplier, location, unit and decimals, minimum, reorder level, custom values, description and order link; the name "Name (copy)", "(copy 2)", "(copy 3)"… (the first free one; a copy of a copy numbers from the same base; cut to 120 characters, the base shortened, never the suffix); no SKU, no photo, starting quantity 0. Focus goes to the name. A notice says it's a copy and that nothing is saved until Add item. The person's own edits are never overwritten.
- **No new callable:** Add item saves through `createItem`, so the normal rules apply (item limit, active references, SKU uniqueness, D-077's stock levels).
- **Left out, and listed in the notice:** an archived or deleted category, supplier or location; a unit no longer in the company's list (the first unit is used); an archived choice; values of archived custom fields; and, in an employee's copy, the minimum and reorder level (only managers set them, D-077).
- **Archived or missing source:** the form is empty, with "Only active items can be duplicated…" or "We couldn't open the item to copy…".
- **Names aren't unique.** Item names have no uniqueness rule (only SKUs do), so "unique name" in the brief isn't enforced; the copy name only avoids existing copies. It comes from one prefix query, `nameLower` from "base (copy", limit 100, on the automatic single-field index (DATABASE_SCHEMA §7), active and archived alike. Past 100 copies, or if the read fails, the name may repeat one; the person can change it.
- **Found and fixed while testing:**
  - the open menu was covered by the next row on desktop: the button's centring transform makes it a stacking context, so the menu's z-index only applied inside it. It now lifts the wrapper while open.
  - the desktop list clipped overflow (for its rounded corners), so a menu under the last row would be cut off; the header and the last row are rounded instead.
  - the button first rendered at the row's bottom-left: the menu wrapper's `relative` overrode the row's `absolute`. The caller now sets the positioning, and journey 7 checks the button's place and size.
- **Tests:** the copy name (taken, case and spacing, gaps, copies of copies, 120 characters); the pre-fill and everything left out; the source hook (active, archived, missing, malformed, unreadable, a bad ID reads nothing); the query (bounds, limit, a failure is empty) and its rules (members only); the menu's keyboard and screen-reader behaviour, outside taps and actions; the rows (who gets the button, archived rows, read-only); the form (values, focus, notice, save payload, an employee's copy, archived and missing sources, edits kept); E2E journey 7 at both widths (TEST_STRATEGY).
- **Mutation-checked, all 29 caught:**
  - **the copy name (4):** "(copy 1)", the key not used, a copy's suffix kept, no length cut;
  - **the pre-fill (6):** SKU or quantity kept; an archived reference, an unlisted unit, an archived choice, an employee's stock levels kept;
  - **the form and its source (4):** a copy overwriting edits, no focus, no notice, an archived source copied (this one **survived** at first: the form tests mock the source hook; the hook's own test now catches it);
  - **the rows (3):** the button on archived rows, or when read-only; Duplicate without `from`;
  - **the menu (7 in unit tests, 2 in the browser):** no first focus, Escape not returning focus, no wrapping, Arrow Up opening on the first, no `aria-expanded`, outside taps ignored, Home/End ignored; in journey 7, the menu not lifted (the next row takes the click) and the button misplaced (the layout check);
  - **the query (3):** no upper bound, no limit, the base not stripped.
- **A first mutation run was discarded:** it started before a test file's mock was updated, so its "killed" results could have come from that file failing on its own. Everything above is from the rerun.

### D-099 — The item page, redesigned (owner, 2026-10-25)

- **Scope:** layout only, phone first; D-078 tokens; no pure black and no text darker than #1E2530 (journey 8 measures every text colour); every existing behaviour, message and live region kept.
- **The top:** a header row with the photo as a thumbnail (88 px square on phones, 120 px from 1024 px; rounded; the 320 px thumbnail image; the placeholder when none) beside the name (large, wrapping anywhere), the SKU and the status chip. The photo never takes more room than that.
  - **The viewer:** the thumbnail is a button ("View the photo of …") that opens the full photo in a native modal dialog (`Dialog` gains `size="wide"`, up to 960 px): focus starts on Close, the page behind is inert, Escape or Close closes it, focus returns to the thumbnail. The image's alt text is the item's name; the thumbnail's image is decorative (the button carries the name).
  - **The Photo menu:** a small "Photo ▾" text button under the thumbnail (44 px tall), opening the shared menu (D-098, now with `text`, `align`, `disabled` and `buttonRef`): **Add photo**, or **Replace photo** and **Remove photo** (still confirmed). A corner button over an 88 px thumbnail would have covered half of it. Disabled while a photo is on its way; absent on an archived item or without write access (the viewer still works). Upload, Try again, the live region, the progress bar and the focused alert are unchanged; Try again also disappears if write access ends meanwhile.
- **The stock card:** the quantity and unit, the status chip, **Update** (the page's only primary action) and, when Low or Out with an order link, **Where to order**; one row from 640 px, wrapping on a phone (Update full width). `StockActions` takes a `layout` so its button sits in the card and its always-present status region spans the card below (and takes no room while empty).
- **Edit and Archive** (managers) are secondary outline buttons under the card; an archived item's **Restore** stays primary (there is no Update then).
- **Details as a table** (`item-details.tsx`): label and value on one row at every width (8.5 rem labels on phones, 12 rem from 640 px), a thin divider between rows, each row at least 44 px; labels smaller and `fg-muted` (AA: 7.5:1 on the light surface, 8.6:1 in dark mode), values `fg` and medium weight, wrapping in their own column with `overflow-wrap: anywhere`. Rows: Category, Supplier, Location, Order link, Minimum, Reorder up to, custom fields, Description, Added. An empty value is a muted "Not set" (this replaces D-083's "No category / No supplier / No location" wording on this page); managers also see "Low stock isn't tracked for this item." under an unset minimum. Decimals moved out (Edit shows them).
  - **What the data stores, as asked:** an unset reorder level is a missing `reorderTarget`, shown "Not set". A stored `0` exists only if someone typed 0 (the form sends nothing for a blank field), so it is shown as "0 each". The same for the minimum: `null` is unset ("Not set"), `0` means "low at 0". Making 0 invalid for the reorder level would be a schema change; not done.
  - **Supplier is plain text:** there is no supplier page to link to (suppliers live in the managers' Catalog tab; slice B added none).
  - **Description is kept** as a row (the brief's list didn't name it, but dropping it would hide data).
- **Nothing under the phone bar:** the shell's bottom padding is now 8 rem plus the safe-area inset (was 7 rem), so on an iPhone with a home indicator the last card and History clear the bar; journey 8 checks the History heading and the last card are above the bar at the end of the page.
- **Code:** the page is split into `item-summary.tsx` (title, stock card), `item-details.tsx`, `photo-viewer.tsx`, `queries/use-item.ts` and `history/just-made.ts`; `item-detail-view.tsx` goes from 558 to about 280 lines.
- **Tests:** the photo component (thumbnail size and image, viewer open/Close/Escape with focus returned and its width, the menu's items for each state, disabled while busy, focus back on the menu after Remove, no menu or Try again without write access); the page (Details rows, "Not set", no Decimals, the reorder level, the top and the card, Update the only primary, archived and read-only without photo controls); the menu's new options; journey 8 (TEST_STRATEGY) and journey 5 updated.
- **Mutation-checked: 29 run, 28 caught in the end, 1 equivalent:**
  - **the thumbnail (4):** the full photo used, no fixed box, the image named twice, no viewer;
  - **the menu (3):** shown without write access, not disabled while busy, Remove without confirmation;
  - **the viewer (3):** no Close, no alt text, not wide — the last **survived** at first (no test looked at its width; now one does);
  - **Try again offered without write access** **survived** at first (no test changed access after a failure; now one does);
  - **Details (8):** an unset reorder level as 0, rows under 44 px, label and value stacked, labels not muted, long words not breaking, the minimum hint for employees, Decimals back, the order link row missing;
  - **the card and title (3):** Where to order when in stock, no status in the card, no SKU;
  - **the page (2):** Edit primary, photo controls on archived items;
  - **the shared menu and dialog (4):** `align`, `disabled`, `buttonRef` and `text` ignored.
  - **Equivalent, removed:** returning focus to the Photo button by hand after Remove — the confirmation already returns it there (the old code needed it because its Remove button disappeared); the redundant line is gone and the test still checks where focus lands.
  - **Not mutation-checked:** the safe-area part of the bottom padding — a headless browser has no inset, so 7 rem and 8 rem + inset behave alike there; it is a by-hand check on an iPhone (runbook §19).

### D-100 — Organised item History (owner-approved design, 2026-10-25)

- **Day headings:** entries are grouped by their day in the company's time zone: "Today", "Yesterday", then "Fri 23 Oct" this year or "23 Oct 2025" before it (`h3`s). "Load more" adds to the day it continues; the heading isn't repeated. Under a heading each entry shows its time ("14:05"). Day boundaries come from a new pure helper, `packages/shared/src/time/zoned.ts` (`zonedDayKey`, `zonedDayStart`, `zonedMonthStart`, `addDays`), exact across daylight-saving changes, including a zone whose change skips midnight.
- **The stock line:** each stock row has a line under its sentence: "−3 → 12 box" (a real minus sign), "+5 → 17 box", "No change, 15 box", "Started at 12 box"; the note stays under it. The sentences lose their "(12 → 10)" part, which the line now carries; corrections keep their own wording ("…: used 3 box → used 2 box") with the line under them. The correction dialog shows the original's line too.
  - **Finding, recorded for D-101:** every Update is sent as a count (`mode: 'set'`, D-087), so `mode` doesn't say whether someone counted. The design's "Counted: …" label was dropped; changes read by their direction, as before.
- **Filters** (`historyPlan` in `packages/shared/src/inventory/history-filters.ts`, pure): chips All, Stock changes (`source.type in [manual, delivery, import, initial]`, the initial movement shown), Edits (`action in [item.created, item.updated, item.archived, item.restored]`), Photos (`action in [item.photo_*]`), Corrections (`source.type == 'correction'`); "Only mine" (`performedBy` / `actorUid`); and a date range (`createdAt >= from` and `< to + 1 day`, company midnights). Every filter narrows the queries themselves, so a page holds up to 25 matching entries and each filter has its own 8 pages; changing one starts a fresh list and announces "Showing N entries". Changes made on the page are shown first only when they match. Nothing matching offers "Clear filters" (chip, Only mine and dates). The cap note now says "Narrow the dates to see older ones."
- **Who sees what:** managers get all five chips over both sources; employees get All, Stock changes and Corrections over everyone's movements (U-010). Edits and Photos come only from the audit log, which the rules keep for managers (owner, answer 5).
- **Indexes:** six new (45 in all): `stockMovements` `(itemId, source.type, createdAt ↓)`, `(itemId, performedBy, createdAt ↓)`, `(itemId, source.type, performedBy, createdAt ↓)`; `auditLog` `(targetType, targetId, action, createdAt ↓)`, `(…, actorUid, createdAt ↓)`, `(…, action, actorUid, createdAt ↓)`. A date range needs none (a range on the ordered field). A web test derives the index every filter shape needs from `historyPlan` and checks the file has exactly those, plus the integrity index.
- **Cost per page:** All, managers ≤ 50 reads (+1 when the hidden initial movement shortens a page); every other filter, and All for employees, ≤ 25; an empty result 1 read per query. No rules change.
- **Screens:** the chips (toggle buttons, `aria-pressed`, 44 px) in one row that scrolls sideways on its own on phones; Only mine (switch); Dates (the bottom sheet on phones, a dialog on desktop: From and To, prefilled with the last 30 days, an end before the start refused under the field); an active range as a chip with a ✕.
- **Tests:** the zone helper (Toronto, London, Adelaide, Chatham, Santiago; 23- and 25-hour days; New Year); every plan for both roles; day groups and labels; the filter match for changes made on the page; the stock line; History's chips, reloads, announcements, Only mine, Dates, Clear filters, the cap note; the index guard; rules: every shape as the manager (allowed), the employee (movements allowed, audit refused) and four outsiders (refused); E2E journey 9 (TEST_STRATEGY) and journey 4 updated; `cloud-check-items` line 17: every shape under the real indexes as both roles, with a pure, unit-tested verdict.
- **Mutation-checked, 28, all caught in the end:** the plans (Stock changes including corrections, the Corrections filter dropped, Edits reading every action, Photos for employees, Only mine ignored on either source, the range end inclusive, employees offered Edits and Photos, the initial movement shown twice to managers); day groups (UTC days, no Yesterday, a repeated heading after Load more); changes made on the page ignoring the filter; the stock line (a hyphen for minus, the previous quantity shown); the view (a filter change not reloading, no announcement, Only mine with the wrong person, **Clear filters leaving the date range — survived at first; a test now clears a range**); Dates (an end before the start accepted, the To day excluded); chips without `aria-pressed`; the zone helper (one pass near midnight, a skipped midnight not stepped); the cloud check (the employee's audit read passing, a missing index ignored, a manager's refusal ignored, no tie-break by document ID).

### D-101 — Usage on the item page (owner-approved design, 2026-10-25)

- **What it shows:** a Usage card between the stock card and Details, every member: **Used** (every decrease) and **Received** (every increase) for this month, last month and this year in the company's time zone, at the item's decimals. Under the table, always: "Earlier months can change when a correction is made." For an item older than its usage: "Usage counts changes from <date>", or "…from the next stock change." when none has happened since.
- **The owner's answers:**
  - **Counts:** option 1 after the finding below: no "counted lower/higher" rows. Every Update is sent as a count (`mode: 'set'`, D-087), so `mode` can't tell a real count from a use or an add.
  - **The starting quantity and imports:** neither total.
  - **Corrections:** in the corrected movement's period (and the note above).
  - **Old movements:** excluded, with the "from" note; no backfill or reset.
- **Stored on each movement when it is created** (`packages/shared/src/inventory/usage.ts`): `usage: { at, used, received, countedLower, countedHigher }`. Manual changes and deliveries: a decrease is `used`, an increase `received`. The starting quantity and imports: zeros. A correction: its original's amounts as they should have been minus as they were, at the original's `at` (it can be negative, and can move between the two: "used 5" → "added 1" is used −5, received +1); a correction of a movement that predates usage stores zeros at its own time (counting it alone would push a month below zero). Exact at the item's decimals. Movements stay immutable: this is part of the create.
- **All four amounts, always, with explicit zeros** (owner): a composite index holds only documents that have every indexed field, so a movement missing one would silently drop out of the totals. `countedLower` and `countedHigher` are 0 for now, so D-093's confirm answers can fill them later on the same index, with no gap. `createMovement` refuses a movement without `usage`, and the schema refuses a `usage` missing any field.
- **`usageFrom` on the item:** set once, in the stock transaction: at creation for a new item, else by its first movement after usage was introduced. The card compares it with the item's creation for the "from" note, with no extra read.
- **The probe (pilotbin-dev, 2026-10-25, owner, read-only):** a count with `usage.at` in a range needs `(itemId, usage.at)`; a sum needs its field in the index too; four sums in one query need one index `(itemId ↑, usage.at ↑, usage.countedHigher, usage.countedLower, usage.received, usage.used)`; the control (`sum(delta)` on the deployed integrity index) passed. So: **3 aggregation queries per page view on one new index** (46 in all), each asking for all four sums (the index was built for exactly that set).
- **Cost:** each aggregation bills 1 read per 1,000 movements it covers, at least 1: 3 reads for a typical item; a very busy item (100 changes a day) about 43 per view. The fallback, if that ever matters, is a stored per-item, per-year document of monthly totals updated in the stock transaction (1–2 reads per view, one more write per change, a backfill).
- **Tests:** the usage rules (each source, corrections both ways and across directions, exact decimals, predating usage, the four fields required); the periods (Toronto month starts, January's last month, the company calendar at month end); every writer stores all four (the service tests, a `createMovement` refusal, and a source scan that every `createMovement` call passes `usage`); `usageFrom` set once; the card (values, the three queries and their bounds, all four sums, the notes, Try again, a re-read after a change, decimals); the page placement; the emulator (callables, then the card's own query as an employee: Used 1, Received 5; all four amounts on every movement); rules (members run it, outsiders refused); E2E journey 10 (TEST_STRATEGY); `cloud-check-items` line 18 with a unit-tested verdict.
- **Mutation-checked, 26, all caught in the end:** a zero field left off (on a change, and on a correction) — the owner's check; the counted fields not zero; the starting quantity or imports counted; a decrease counted as received; a correction in its own month; a correction counting its full amount; a correction of an old movement counted; the repo accepting no usage; each of the three writers without usage; `usageFrom` not set on a change or on create, **or overwritten on every change (survived at first: a test now starts from an item that has it)**; the card asking for two sums only, an inclusive range end, no corrections note, a "from" note always, **totals not rounded to the item's decimals (survived at first; a test now pins it)**, no re-read after a change; last month in January not reaching the year before; the cloud check not checking the counted amounts or Received, and asking for one sum.

### D-102 — Employees don't leave a company themselves (owner, 2026-10-25)

- **Decision:** employees have no "Leave company"; only managers remove members. The planned "Leave company" slice is dropped.
- **The suspended-company screen:** its Leave button is removed (owner), for both roles. Managers there keep "Manage members"; everyone keeps "Switch company" in the header. FR-CO-01 says so.
- **Tests:** the shell tests (no Leave for a manager, an employee, or an employee on the members address; `leaveCompany` never called); E2E journey 2 (no Leave on the suspended screen).
- **Mutation-checked, 3, all caught:** Leave back for everyone, for employees only, for managers only.
- **Managers keep their own Leave** (owner): **Leave company** on the members page, still guarded by the last-manager rule (D-067).
- **The server refuses employees** (owner): a new capability `leave_company` (managers only) in the shared permission matrix; `leaveCompany`'s manifest entry uses it instead of `view_inventory`, so an employee gets the wrapper's uniform `PERMISSION_DENIED` before any write, and `reverifyInTransaction` re-reads the role, so a manager demoted while the call is in flight is refused too. No audit entry for a refused call (as for every refusal). Rolled out with a functions deploy (runbook §22).
  - **Tests:** the matrix (every capability × role); the manifest; the service (an employee refused with nothing written; a manager demoted before the transaction refused; a manager leaving while another remains; the last manager still `LAST_MANAGER`); the emulator (an employee refused, still active with an unchanged mirror, count and audit; a manager leaves with mirror, count and `member.left`; the tenant-isolation suite now lists `leaveCompany` as manager-only, so every actor is driven against it); `cloud-check-items` line 19 with a unit-tested verdict (`employeeLeaveVerdict`).
  - **Mutation-checked:** see the end of this entry.
- **The web app isn't deployed anywhere yet:** the suspended-screen change needs only a local restart of the cloud-dev app; the runbook (§3, §22) says so.
- **Replaces:** D-067 decision 1's "everyone may leave" and D-096's note that employees leave from the suspended screen.
- **Mutation-checked (the server change), 6, all caught in the end:** the manifest back on `view_inventory` (the manifest test; on the emulator, the members test and the tenant-isolation suite's coverage guard and employee case); the matrix letting employees leave (the matrix test, the service test and the same emulator tests); no re-check in the transaction (the employee and demoted-manager service tests); the cloud-check verdict ignoring the status read back, or accepting any refusal; **the verdict passing a 200 while the document still read active (survived at first, as `response` instead of `writes-allowed`: a test now pins it)**.

### D-103 — Copy link works without the Clipboard API (owner, 2026-10-26)

- **Problem (owner, on a phone over the dev server):** Copy link did nothing. `navigator.clipboard` exists only in a secure context, and `http://<LAN address>` isn't one; the fallback then said "Press Ctrl+C or ⌘C", which means nothing on a phone.
- **Decision (owner):** after the Clipboard API, in order: `document.execCommand('copy')` on the link field, selected with `select()` and `setSelectionRange` (iOS Safari copies only that); then `navigator.share({ url })` where it exists; then a message. **Without the Clipboard API the copy command runs at once, inside the tap**, which Safari needs; a blocked Clipboard API still falls through to it.
- **Messages** (one live region, `role="status"`): "Link copied."; "Link shared." (the share sheet completed); when nothing worked, the field is selected again with focus and the wording fits the device: a touch screen (`pointer: coarse`) gets "Touch and hold the link, then tap Copy.", a mouse or trackpad "Press Ctrl+C or ⌘C to copy the selected link." After a copy or share, focus returns to Copy link (the copy command had to move it to the field). A share counts as copied for Done (no "you haven't copied" question). A cancelled share is treated like a failure.
- **Security:** nothing new is stored; the token still lives only in the panel's state (D-068). The share sheet hands the link to the app the manager picks, which is what copying it is for.
- **`execCommand` is deprecated** but is the only copy outside a secure context; one lint exception, with the reason, in `features/members/copy-link.ts`.
- **Tests:** each branch of `copyLink` (the API; the copy command on the whole field, `setSelectionRange` included; a blocked API falling back; the copy command before the share sheet; a failing or throwing copy command to the share sheet; a cancelled share and nothing at all to manual; no field) and the device wording; the panel (desktop and touch wording with the field selected and focused; the copy command over http with focus back on Copy link and Done not asking; the share sheet with "Link shared."; a cancelled share re-selecting the field). Journey 2 still copies through the Clipboard API (127.0.0.1 is a secure context).
- **Mutation-checked, 13, all caught in the end:** no copy command; the share sheet before it **(survived at first: a test now has both available)**; no `setSelectionRange` **(survived at first: jsdom's `select()` selects everything, so a test now spies on the call)**; the copy command's result ignored; a blocked API giving up; a share reported as copied; a cancelled share counted; the desktop wording always; the wrong media query; focus not brought back; the field not re-selected when nothing worked **(survived at first: a test's share sheet now takes focus and the selection before it's cancelled)**; "Link copied." for a share; a share not counting for Done.

### D-104 — Verifying in another browser: say what to do (owner, 2026-10-26)

- **Problem (owner):** an invited person's verification email went to spam; they copied its link into another browser, verified there, signed in, and landed on **Create company**. The pending invite is kept only in the first tab's `sessionStorage` (D-068), so no other browser or tab can continue to it.
- **Reproduced first:** a unit test (verified with no pending invite in the tab → `/onboarding/`) and E2E journey 2 (sign up from the invite in one browser, verify, sign in from another → "Create your company").
- **Decision (owner): messaging only.** Nothing about what is stored, or where, changes.
  - **Create company** (no companies yet, `/onboarding/` and `/companies/`): "Joining an existing company? Open your invite link again."
  - **Check-email, with a pending invite in this tab:** "Keep this tab open. After you verify, come back here and tap “I've verified my email” to go on to your invitation. If you verify in another browser, open your invite link again there."
  - **Check-email, always:** "Can't find the email? Check your spam folder."; the resend button is now **Send again**, and while it is off a visible line says "You can send another email in N s." (60 s, as before).
- **Wording changed from the owner's (to confirm; superseded by D-108, which makes the page notice verification and restores the owner's wording):** the owner's text said "After you verify, you'll join automatically". Checked: the original tab didn't notice the verification by itself; it moves on (to the invite, not straight into the company) when **I've verified my email** is tapped, or when Firebase next refreshes the ID token (up to an hour). So the line says to come back and tap. Making the tab notice by itself (re-checking when it becomes visible again) would be a small behaviour change, not done here.
- **Tests:** the check-email panel (the tab advice only with a pending invite; the spam line; Send again's countdown, second by second, with the button off until it ends; tapping I've verified with a pending invite goes to `/invite/` and leaves the stored invite alone; a token refresh showing the email verified does too); onboarding (the note on Create company); E2E journey 2 (the whole case across two browsers, axe, and review screenshots).
- **Mutation-checked, 9, all caught:** the tab advice always, or never; no spam line; no countdown line; the button on during the countdown; the countdown frozen; no note on Create company; a verified tab ignoring the pending invite; the check-email page clearing the invite.
- **Production:** Firebase's default sender lands in spam: a custom sender domain is on the production checklist (runbook §10).

### D-105 — The header: the switcher only when useful, and an account menu (owner, 2026-10-26)

- **The company name:** with one company, plain text under "Pilotbin", as before; with two or more, **the name is itself the switcher** (owner's choice of three): a link to `/companies/` with a chevron, named "<company>, switch company" for screen readers. The separate "Switch company" link is gone. While the person's company list is loading or can't be read, the plain name shows.
- **The account menu** replaces the email and Sign out on the header (on the `/c` pages and on `/onboarding/` and `/companies/`): a 44 px button with the person's initials (and, from 640 px, their name), named "Account: <name>" (the email when there's no name). It is the existing menu button (D-098, WAI-ARIA menu pattern: Enter, Space or Arrow Down opens on the first item, the arrows, Home and End move, Escape closes and returns focus, Tab closes). It holds **My companies** (`/companies/`), **Create another company** (`/companies/?create=1`, which opens that section with focus on its heading) and **Sign out**. With no company yet, or while the list is unknown, only Sign out (the create form is then the page itself).
- **The company list** (`/companies/`, `/onboarding/`) keeps every behaviour; only the header changes, plus `?create=1`.
- **Cost:** the `/c` shell now listens to `users/{uid}/memberships` (one read per company on load, then changes only), which `/onboarding/` and `/companies/` already did.
- **Tests:** the shell (one company: plain name, no link; two: the name is the link; loading, unreadable and empty lists: plain name and only Sign out; the menu by keyboard); the account menu (initials, its name, items for zero, unknown and some companies, Sign out); `/companies/?create=1`; E2E journey 11 at 390 px (touch) and 1280 px, light and dark; journey 1 signs out through the menu.

### D-106 — Only managers create more companies (owner, 2026-10-26)

- **Decision:** a person with **no** active membership may create their first company. A person who is a **manager** of at least one company may create more, up to `maxCompaniesPerUser`. A person whose active memberships are **all employee** ones may not.
- **On the server:** `createCompany` reads the caller's active memberships inside its transaction and refuses an employee-only caller with `PERMISSION_DENIED`: uniform, nothing written, nothing said about their other companies. The retry of a company already created still succeeds (checked first, D-034).
- **In the app:** "Create another company" is hidden in the account menu (D-105) and on the company list for an employee-only person; one who opens it anyway (`/companies/?create=1`) sees "Only managers can create a company."
- **Docs:** PRODUCT_SPEC §2 (the matrix row and the rule), FR-AUTH-03, US-AUTH-02 and a new US-AUTH-06; SECURITY §3; ARCHITECTURE §6.1 and the callable table.
- **Built (functions deploy, runbook §23):**
  - **The rule** is one shared function, `mayCreateCompany(activeRoles)`, used by the server and the app; anything that isn't exactly `manager` is not a manager.
  - **The read:** a query on the caller's own mirrors, `users/{uid}/memberships` where `status == 'active'`, inside the creation transaction, after the retry check and before the profile, the cap, the trial claims and the hourly counter. The mirrors are written in the same transaction as every member change, so accepting an invite (or a role change, or a removal) at the same moment conflicts with the query and retries; either order is a valid history. No new index (one equality filter on a subcollection). A mirror that doesn't parse counts as a membership with no role.
  - **Cost:** one more read per creation (at least 1, plus 1 per active membership).
  - **The app's word for the refusal:** "Only managers can create a company." (also if the server refuses a page that was already open).
- **Tests:** the shared rule (none, manager, both, employee-only, malformed roles); the service (no memberships, manager, manager of one and employee of another: created; employee of one or two, or a mirror that doesn't parse: `PERMISSION_DENIED` before the counter is read, nothing written, no audit; a retry while employee-only: the same company back, with no query at all); the emulator (the same over the real callable, a removed manager membership not counting, a retry after being demoted, and five rounds of accepting an employee invite while creating a company: either created first, then joined, or joined, then refused with nothing written); the app (the menu and the company list hide it for employee-only people, `?create=1` shows the notice, the refusal's message); E2E journey 11 (an invited employee: no Create another company in the menu or on the list, and the notice at `?create=1`, 390 and 1280 px, light and dark); `cloud-check-items` line 20 with a unit-tested verdict (`employeeCreateVerdict`). No Security Rule changes (the callable is server-side; the mirrors' rules are unchanged), so no rules tests change.
- **Mutation-checked, 14, all caught:** the rule allowing employee-only people, refusing a first company, or counting any non-employee role as a manager; no check in the service; the check before the retry check; the check after the hourly counter (the refusal must come before it); removed memberships counted (the emulator test); a malformed mirror counted as a manager; the wrong refusal code; the menu or the company list offering it to employee-only people; no notice at `?create=1`; the refusal shown as the generic retry message; the cloud-check verdict ignoring a company made anyway.

### D-107 — No "invitations waiting for you", for now (owner, 2026-10-26)

- **Decision:** no list of pending invitations matched on the verified email, and no joining without the link. The design note (D-104's follow-up) is recorded here and not built.
- **Why:**
  - **The link is a second proof.** Joining needs the link, which the manager sends over their own channel (Pilotbin sends no invite email), _and_ the invited address, verified. Matching on the email alone would drop the first.
  - **The danger is a mistyped address on a manager invite.** Today a wrong address is harmless without the link; with Join-by-email, whoever holds that address would become a manager.
  - **D-067 decision 7 stays:** "the page never shows the invited address, the token, or the company before acceptance (no preview)" (the wording in `features/invite/components/invite-view.tsx`; DECISIONS D-067 records it as "No invite preview in the MVP").
- **D-104's messaging** (open the invite link again; keep the tab) and D-108 (the check-email page noticing verification itself) cover the case that prompted it.
- **Revisit only if invitees keep getting stuck.** Then: Join-by-email for **employee** invites only; **manager invites always need the link**.

### D-108 — The check-email page notices verification itself (owner, 2026-10-26)

- **Decision (owner):** the page re-checks when the tab becomes visible or gets focus, and every **10 s for the first 10 minutes**, and moves on by itself once the email is verified. **I've verified my email** stays.
- **How:** `useVerificationWatch` (`features/auth/use-verification-watch.ts`).
  - Each look is `user.reload()` only (`reloadVerified`), not a new ID token, so repeating it is cheap. One look at a time; a look that fails (offline) counts as "not yet".
  - It stops for good on verification or when the page goes away: the interval and both listeners are removed, and a look still in flight is ignored. After 10 minutes only the periodic look stops; visibility and focus still work.
  - No watch at all for a user who is already verified (the page moves on anyway).
- **Moving on:** a status line that is always on the page (so screen readers read it when it fills) says "Your email is verified. Taking you to your invitation…" (with a pending invite) or "…Taking you to Pilotbin…"; after 1.5 s the page does what the button does (a fresh ID token, `ensureProfile`, then the invite or onboarding). The button is off meanwhile. Leaving the page during the 1.5 s cancels it.
- **Wording back to the owner's (D-104, now true):** "Keep this tab open. After you verify, you'll join automatically; if verifying elsewhere, open the invite link again." (They still accept on the invite page.)
- **Nothing stored changes.**
- **Tests:** the watch (every 10 s and not before; 60 looks, then the interval is gone while focus still works; visible looks, hidden doesn't; focus; once verified nothing more; one look at a time; a failed look goes on; leaving stops everything and ignores a look in flight; disabled means no timer); the page (noticed with and without an invite: the announcement, nothing before 1.5 s, then the token, `ensureProfile` and the destination, and the watch stopped; leaving during the announcement; already verified means no look; not verified stays quiet; the wording); E2E journey 2 (the first tab notices the verification while the other browser signs in, announces it, recorded as it happens, and goes on to the invite without a tap; the first CI run showed it moving on before the test looked, which is why the announcement is recorded rather than awaited). The E2E helper that taps the button now accepts the page having moved on first.
- **Mutation-checked, 16, all caught in the end:** no visibility or no focus listener; looking while hidden; polling forever; no one-at-a-time guard; no cleanup on leaving; a look in flight used after leaving; watching on after verification; the announcement region only appearing with its text; polling with a token refresh; always the invite wording; the old wording; the announcement timer not cleared; **looking every second, moving on without the 1.5 s, and watching an already-verified user (the three survived at first; tests now pin them)**.

### D-109 — D-093 fitted to what was built since; the owner's answers (owner, 2026-10-26)

The D-093 design note (fitting "Please confirm quantity" to D-096–D-108) is approved with these answers. D-093 stands where this doesn't change it.

- **(1) Usage: D-101 and D-093 agree.** A confirm answer's difference stays inside **Used** (a lower count) or **Received** (a higher one), as every Update save does (D-101's decision), **and** is also added to `usage.countedLower` or `usage.countedHigher`, the fields D-101 reserved for it. A confirming count (difference 0) adds nothing. The Usage card shows an extra **"of which counted"** row only for a period with counted differences. No new index (the aggregation already asks for all four sums). A correction of an answer follows D-101's correction rule for the counted fields too.
- **(2) No Confirmations chip.** Answers appear under **Stock changes** in History, labelled "Confirmed 14 box" (no difference) or "Counted 11 box (was 14)".
- **(3) Requests is a tab on Activity** (managers). Employees reach the open requests from the Items banner only.
- **(4) Sending, first version:** **Ask to confirm** from a category's or a location's row menu (Catalog, D-098's menu), and from a **single item's page**. Select mode on the Items list is deferred.
- **(5) Numbers kept:** at most 200 items per request, 20 open requests per company, due in 7 days by default (1–30).
- **The item page (D-099):** the open request shows in the stock card (message, due date or Overdue, one-tap Confirm with `expectedQuantity`); the Update dialog says saving answers it; once answered, "Confirmed by <name>, <date>".
- **Built since and checked:** Duplicate (D-098) builds from form fields, so it never copies the request fields (a test pins it); sending and cancelling never change `updatedAt` or `version` (D-093); "answered by" names are snapshots on the request, so employees never read members (D-096); read-only companies can't send or answer.
- **Firestore's write limit (checked 2026-10-26, official sources):** the release notes, **29 March 2023**: "Firestore no longer limits the number of writes that can be passed to a Commit operation or performed in a transaction"; the previous limit was 500; request size and transaction time limits still apply. The quotas page lists no write-count limit, only a **10 MiB** maximum request size, a **270-second** transaction time limit (60-second idle expiry) and 500 field transformations per document; the transactions page (last updated 2026-10-23) gives no count either, and adds a 20-second lock deadline and, for Security Rules, 20 document access calls per atomic operation (client writes only; Pilotbin's are server-side). So D-093's 404-write send is within the limits; its size (about 200 small documents twice) is far under 10 MiB. The 200-item cap stays (the owner's number, and contention), and so do the exact-200 tests on the emulator and in the cloud check.
- **Slice 1, built (2026-10-26):** `packages/shared/src/schemas/confirm-requests.ts` (the request and its items, with the owner's numbers as constants: 300-character message, 200 items, 20 open, 7 days in 1–30); a request's items are the **`requestItems`** subcollection (`confirmRequests/{rid}/requestItems/{itemId}`), renamed from D-093's `items` before rollout (owner) so they aren't in the company items' collection group, where every `items` index and exemption would also apply to them; they need no index or exemption of their own (one request's items, at most 200, read by document order; short snapshot fields); the item's optional `pendingConfirm` (exactly `true`) and `confirmRequestId`, both or neither; the movement's optional `confirm: { requestId }`, on manual movements only; both collections in the registry (members read, no client writes) and in `firestore.rules`; one index, `confirmRequests (status ↑, createdAt ↓)` (**47**), and `items.confirmRequestId` exempted from single-field indexing; DATABASE_SCHEMA §2, §3.10, §3.11, §3.27, §5, §8. Nothing writes them yet. **The caps are fixed product limits, not plan limits** (owner): the same for every plan, never in `plans/*` or a subscription's `limitOverrides`. They are shared constants (D-093 had said "config"; the owner's numbers are fixed, D-109 (5)).
  - **Tests:** every rule of both schemas, the item pairing, the movement rule, the numbers pinned as literals, the index and the exemption in the file; the rules matrix (get, list and every write, for every actor, in both companies) for both paths, collection-group reads denied, and the app's queries (an employee's open-requests list and the Items banner `count()`, refused to outsiders and removed members).
  - **Mutation-checked, 19, all caught in the end:** reads opened to any signed-in user (requests, and their items); member writes allowed; items readable by managers only; `pendingConfirm` allowed `false`; the pairing removed; any movement allowed to answer; no 200 cap; non-integer counts; `remaining` above `itemCount`; an open request with nothing left; `doneAt` on any status; done with items left; cancelled without who and when; partial answers; a category scope without its ID; the index missing; the exemption missing; **the message allowed 3000 characters (survived at first: the test used the constant; the owner's numbers are now pinned as literals)**. Writing the tests also found a gap: the first schema let an open request carry `doneAt`; fixed.
  - **The rename, mutation-checked, 6, all caught in the end:** the rule still matching `items` (the one-match-per-path check and the read matrix); the registry still saying `items` (the read-intent test, the distinct-names test, the fixtures, and a type error in the rules test); the rules test listing the old name; an `items` rule kept beside `requestItems` (the match-per-path check and the default-deny test on the old path); a scope added to the exemption; **the rules test seeding only the old name (survived at first: reading an absent document is allowed, so the list test now requires the seeded item itself)**. Old-path documents are denied by the default deny (tested).
- **Slice 2, built (2026-10-26):** the callables, the answer and the archive (`functions/src/features/items/service/confirm-requests.ts`).
  - **`sendConfirmRequest`** (managers: a new capability `request_confirmations`; class `write`, so not in a read-only or blocked company). One transaction: a retry (the request's ID is derived from the submission) returns the request it made; the 20-open cap (`CONFIRM_LIMIT_REACHED`); the items: chosen ones (each must exist, `ENTRY_NOT_FOUND`, and be active, `ITEM_ARCHIVED`), or a category's or location's active items (the entry must exist; **more than 200 active items is `CONFIRM_TOO_MANY_ITEMS`, refused before any write**; the cap counts the scope's active items, before any are skipped); items already in an open request are skipped and counted (one open request per item); if every item was skipped, nothing is written and no request is made. Then the request, one `requestItems` document per item, `pendingConfirm` and `confirmRequestId` on each item (**never `updatedAt` or `version`**), the audit entry `confirm_request.created` (counts and scope kind, never the message), and one `stock.confirm_requested` event. Due in `dueDays` (1–30, default 7).
  - **The answer** (in `adjustStock`'s own transaction, every member): any save on an item in an open request answers it, whatever it changes. The movement records `confirm: { requestId }`; its usage also counts the difference as counted (D-101 and D-093 agree, D-109 (1)); the item's two fields are removed (so the first save wins and later ones are ordinary changes); the request item becomes `answered` with snapshots (who, by name, when, the movement, the quantity after it); the request counts down and is `done` at 0. A retried save changes nothing. A read-only company can't answer (`adjustStock` is a write). Corrections don't answer; a correction of an answer corrects its counted part too.
  - **Archiving** (`archiveItem`'s own transaction): the request item becomes `archived`, the request counts down (`done` at 0, D-093: "every item answered or archived"), the item's fields are removed. Restoring doesn't put it back.
  - **`cancelConfirmRequest`** (managers, class `write`): the request becomes `cancelled` with who and when; the fields are removed from its still-open items (never `updatedAt` or `version`), whose request items stay `open` (unanswered); cancelling one that isn't open changes nothing.
  - **Choices made here, to confirm:** cancel is class `write` like send (a read-only company can't cancel either; its open requests stay, and the banner is hidden in read-only mode); no separate per-user rate limit on sending (D-093 had asked for one): every callable already counts against the per-user write limit, and the 20-open cap bounds requests; a retry reports `skipped: 0` (the count isn't stored).
  - **Firestore:** a 200-item send is about 403 writes; the write-count limit is gone (D-109), and the request size is far under 10 MiB.
  - **Tests:** see TEST_STRATEGY (the emulator suite with the exact-200 send and the 201st refusal, every refusal, answers, cancel, archive, and the concurrency, integrity and usage suites again with answers mixed in); the shared counted-usage and input rules; Duplicate never copying the fields; the tenant-isolation and entitlement-contract suites; `cloud-check-items` line 21 with a unit-tested verdict (`confirmFlowVerdict`). The cloud check seeds its 201 items at quantity 0 with no movement: the guard test that only `movement-repo` creates movements (D-008) caught a first version that seeded starting movements directly.
  - **Mutation-checked, 27, all caught:** sending touching `updatedAt`, or bumping `version`; no skipping of pending items; the 20-open cap off by one; no 201 refusal; an archived chosen item allowed; a missing category not refused; the message in the audit entry; no event; the retry check removed; the default due date changed; an answer keeping the item's fields, without `confirm` on its movement, without the counted part, never closing the request, or without the answerer's name; the archive hook missing; cancel keeping the fields, or writing again when not open; send allowed in read-only (`billing` class) or cancel made `account` (both caught only by the entitlement-contract suite); employees given `request_confirmations`; a correction ignoring the counted part; answers not counted, or deliveries counted; the cloud-check verdict ignoring touched items, or a refusal that wrote something.
  - **CI timing fixes (fe13b4b failed CI twice; owner: fix properly, not only longer waits):**
    - **The refusal test** started all 18 calls at once (an array of calls, awaited in turn), so the emulator started several function workers together and one user's calls raced the per-user limiter; on the 2-core runner it passed 20 s. Its cases are now functions, called one at a time: 5.5 s → 0.9 s on a laptop. Measured on the emulator: a 200-item send 93 ms, cancelling 200 items 555 ms, a refused call 10–30 ms warm, a function's first call about 550 ms (its worker starting). The tests that make several functions' first calls have an explicit 60 s limit, with the reason beside it.
    - **No test leaves a call running into the next:** the test helper tracks every callable in flight, and an after-each hook for every emulator test file (`tests/support/settle-calls.setup.ts`) waits for them (at most 25 s, under the 30 s hook limit). A callable answers only after its transaction ends, so the next test's `clearFirestore` never meets its locks. Tested (a call left running by one test has answered before the next starts), and mutation-checked, 3, all caught (the wait not waiting, the hook removed, calls not tracked).
    - **Journey 11, employee-only:** the account menu was read before the company list had loaded (the menu holds only Sign out until then). It now waits for "My companies"; the one-company case also waits for it before checking that there is no switcher (that check was true by default before the list loaded). Reproduced locally by delaying Firestore's live updates by 3 s for the employee's page: the exact CI failure at both widths; with the fix, it passes; the fix mutated away (the wait removed), it fails again.
    - **The callable's timeout:** the callables set none, so the 2nd-gen default applies, 60 s: far above a 200-item send (93 ms on the emulator; production is expected to be well under a second), and the transaction's own limit is 270 s with a 20 s lock deadline.
  - **A broken request never blocks a stock change** (owner, follow-up): an item whose request is missing, unreadable or no longer open (or whose request item isn't open) is saved as an ordinary change, its two fields are cleared, and the request is left as it is, on an Update and on archiving alike. Nothing throws; one warning is logged, with a count only (`staleConfirmPointers: 1`, no IDs). The API can't produce this state (every way a request closes clears its items' fields); the tests seed it. The first version threw on an unreadable request; the read now never does.
    - **Tests:** the read (missing, done, cancelled or unreadable request; missing, answered or unreadable request item: not open, no throw, exactly one count-only warning naming nothing; an open request: no warning); the emulator (an Update on an item pointing at a missing, a done and a cancelled request succeeds as an ordinary change with no counted part, clears the fields and leaves the request untouched; archiving one pointing at a missing request succeeds and clears them).
    - **Mutation-checked, 10, all caught:** an unreadable request throwing; no warning; the warning naming the request; a warning when open; a broken request blocking the change; a closed request still getting the answer; the fields kept; a broken request written to on an answer, or on an archive; the archive keeping the fields.
- **Slice 3, built (2026-10-26): the manager's screens.** Web only.
  - **Ask to confirm** on a category's and a location's Catalog row (Edit stays a button; a new "⋯" row menu holds Ask to confirm and Archive), and on an active item's page (managers). One sheet: the message (prefilled "Please confirm quantity. Thanks!", 300 at most, a counter), "Due in (days)" (7 by default, 1–30, with the date it lands on) and Send; one request ID per opened sheet, kept across retries. **Read-only:** shown, off, with "Your trial has ended, so requests are turned off." (the menu item is `aria-disabled` and described by the reason; the item page's button is disabled and described by it).
  - **Results and refusals:** "Asked the team to confirm N items.", plus "N items were already waiting for a confirmation and were skipped."; nothing to send (all already waiting, or no active items) as information; more than 200: the client then counts the scope's active items (the same equality-only query the server runs) and says "“Inks” has 230 active items. A request can ask about at most 200: split them across smaller categories or locations, or ask about a narrower group." (a general wording if the count fails); the 20-open limit in words; a read-only refusal re-reads the access mode.
  - **Activity → Requests** (`?view=requests`; Activity's two views are links, Log and Requests, so a request can be linked to): every request, newest first, 25 at a time, each with Open, Overdue (past due, never closed by time), Done or Cancelled, its due line, its message, "N answered · M remaining" and who sent it when; one opens (`&request=`) to its items, 25 at a time by name, each with its answer (the quantity after it, who, when), "Waiting", "Not answered" (cancelled) or "Archived"; Cancel asks first ("The N items not answered yet stop waiting. Answers already given stay."); read-only shows it off, with why.
  - **Activity wording:** "asked the team to confirm 12 items in a category (3 already waiting, skipped)" and "cancelled a request to confirm quantities (8 items not answered)"; never the message (it is never in the entry).
  - **Accessibility:** the sheet is the native modal dialog (focus trapped, Escape closes, focus returns to the menu button); the counter and hints describe the fields; results and refusals are live regions (a refusal is focused); every target 44 px; the menu by keyboard (Enter, the arrows, Escape); no sideways scroll at 390 px; axe clean in light and dark.
  - **Choices to confirm:** (a) **answers have no Activity entry**: D-083 and D-093 make the stock change the record of an answer, and Activity lists only audit entries; answers show on the request (Requests) and in the item's History (slice 4's labels). Adding an audit entry per answer would be a server change. (b) "Answered" counts every item that left the request, answered or archived (`itemCount − remaining`). (c) Suppliers keep their two buttons (they can't be asked about), so their rows have no menu. (d) A category's or location's Archive moved into the row menu.
  - **Found by the review screenshots:** on a phone the row menu opened off the left edge (the "⋯" sat on the left of the row, and the menu aligns to its right edge); the sideways-scroll check can't see that, so journey 12 now checks that an open menu lies on screen. And axe saw colours halfway through a button's transition after a theme switch or a busy state: the E2E helpers now wait for transitions and finite animations to end before axe and the screenshots (a spinner's endless one is skipped).
  - **Tests:** the sheet (prefill, counter, 300, the date, validation, each scope, results, more than 200 with and without the count, the 20-open limit, read-only, one request ID per sheet, a double tap); the messages and the request lines; the Requests list and one request (states, lines, paging with focus, Cancel with its confirmation, read-only, missing); the Catalog menu (categories, locations, suppliers unchanged, read-only); the item page (managers, read-only, employees and archived items); the disabled menu item; Activity's views and wording; E2E journey 12 at 390 px (touch) and 1280 px, light and dark.
  - **Mutation-checked, 22, all caught in the end:** the skipped count left out; more than 200 without the count, or not counted; a new request ID on every send; no 300 limit; the 7-day default on opening (**the first version of this mutant, on the initial state, survived as an equivalent: the sheet resets its fields whenever it opens, so the mutant was moved to the reset**); days not checked; an item sent as a category; read-only Ask enabled in the menu or on the item page; Archive missing from the menu; a disabled item not marked; Ask shown to employees; never Overdue; Waiting once cancelled; answered counted wrong; Cancel without asking, or on a done request; the cancel wording without its count; the message shown in Activity; no current view; the row actions back on the left on a phone (caught by the on-screen check).
- **Slices:** (1) schemas, registry, rules, indexes (deployed first); (2) the callables and the `adjustStock` and `archiveItem` hooks, with the counted fields; (3) manager UI (Ask to confirm from Catalog rows and the item page; Requests on Activity); (4) member UI (the banner, the stock-card notice and Confirm, the dialog line, History labels); (5) the Usage "of which counted" row, a cloud-check line, the rollout.

### D-110 — Confirm requests: at most 100 open, counted by count() in the send transaction (owner, 2026-10-26)

D-093 changes approved before slice 4 (the design note "Ask to confirm on item rows, and choosing the audience"). This entry is the cap; D-111 is the audience and the rest of the note.

- **100 open requests per company**, up from 20 (D-109 (5)), because a request can now be sent from a single item's row (D-111). Still a fixed product limit, not a plan limit (D-109). `CONFIRM_LIMIT_REACHED` as before.
- **Counted by the query, no counter document** (owner): the send transaction counts the company's open requests with a **`count()` aggregation inside the transaction** (owner: "if the Admin SDK supports it there, and fall back to the `select()` read if not; tell me which"). **Supported:** the Admin SDK's Firestore client (`@google-cloud/firestore` 9.3.1, as installed) has `Transaction.get(AggregateQuery)`, and the emulator runs it; the read-only probe of runbook §28 (item 4) runs one inside a read-only transaction on `pilotbin-dev` to confirm production accepts it before slice 2b ships. Cost: 1 read per send (up to 1,000 index entries), against up to 100 with `select()`. What it locks inside a read-write transaction (the matched requests, or only the index range) is to be measured in slice 2b with a concurrent answer, and written here.
- **Built in slice 2b (2026-10-27):** `CONFIRM_REQUEST_MAX_OPEN` is 100 (pinned as a literal); `openRequestCount` is `where('status', '==', 'open').count()`, read with `tx.get` inside the send transaction (`count()` it is, not the `select()` fallback; the probe's item 4 ran it in a transaction on `pilotbin-dev`, owner, 2026-10-27).
  - **Measured on the emulator:** at 99 open, six managers sending at once make exactly one more (the other five `CONFIRM_LIMIT_REACHED`; three runs out of three), so the count is not raced past: the same race with the count read outside the transaction let four through (the mutation check below). The first version of this test raced two sends by one manager, whose calls ran one after the other, so it couldn't tell; five answers (each closing a request) and five new sends at once all succeed, with exactly five done and five open after. What production locks for an aggregation inside a read-write transaction is not documented and the emulator can't show it; the send already retries on contention (`CONTENDED_MAX_ATTEMPTS`), and the cloud check sends while nothing else runs. If real use shows retries, the counter document (option 2 of the note) is the next step.

### D-111 — Confirm requests: who is asked; Ask to confirm on item rows (owner, 2026-10-26)

The design note is approved, with the owner's change: **the audience is on the request only, never on items.**

- **The audience, on the request:** `audience` is `{ kind: 'everyone' }` or `{ kind: 'people', uids }` (1–20 active members of the company, any role, no repeats); `audienceKeys` is `['everyone']` or those uids, the one array the rules and a member's queries match on; no names (they would tell an employee who else was asked). The string `'everyone'` is refused as a uid.
- **Items keep only `pendingConfirm` and `confirmRequestId`** (owner: not the note's `confirmAudienceKeys`). Every member reads items, so the audience would leak there; and one source of truth is simpler.
- **What a member reads** (owner): the **banner** is the sum of `remaining` over open requests whose audience includes them, as two `sum()` aggregations (`audienceKeys array-contains 'everyone'`, and their uid); the **open-requests list** is the same two queries, newest first; the **item page** finds its request with two queries, the request's ID and the same audience constraint, so someone outside the audience gets an empty result, not a permission error. The audiences are disjoint (everyone, or people), so the two sums never count a request twice.
- **The request stores its own ID, `confirmRequestId`** (found while building 2a, a deviation from the owner's wording, to confirm): filtering by **document ID** (`documentId() == id` with `array-contains`) is judged by Security Rules as a read of that one document, so it is **refused** (permission-denied) for a member it isn't meant for, on the emulator, with the same engine as production. Filtering by a **field** holding the ID is judged as a query: allowed, and empty when it isn't for them. The rules test pins both (the document-ID form refused; the field form empty for Bob and Alice's request, and for a request made before D-111). `audience`, `audienceKeys` and `confirmRequestId` go together (the schema refuses any one without the others); requests made before D-111 have none.
- **Rules:** managers read every request and its items; another active member reads a request only when `audienceKeys` holds `'everyone'` or their uid, and a request's items by the same test on the parent request (one `get()`); only the server writes. A request without `audienceKeys` is for managers only. Registry read intents `audience` and `parentAudience`. Written as `activeMember(cid) && (role is manager || meantFor(…))`, like the members rule, so the member document is checked once per request.
- **The first rules read of another document (R-06, D-060), found by the clean-clone CI:** until now every `get()`/`exists()` in the rules was the caller's own member document, and `rules-get-cost.test.ts` asserted exactly that. A request's items now also read their request. Kept, to keep the audience on the request only (owner); the guard now allows exactly that one other path and measures it: listing a request's items costs one member lookup and one look at the request per query (30 items, not 30 looks), for an employee and for a manager. **The alternative, to confirm:** copy `audienceKeys` onto each request item at send (server-only, never changed afterwards, never on inventory items), which keeps the rules to the member document alone, at the cost of the keys stored up to 200 times per request and a member's item query naming its key.
- **Indexes (49):** `confirmRequests (audienceKeys CONTAINS, status ↑, createdAt ↓)` for the list and `confirmRequests (audienceKeys CONTAINS, status ↑, remaining ↑)` for the banner's `sum`. The item page's two equality filters (array-contains and `confirmRequestId ==`) are expected to merge the automatic single-field indexes; the probe confirms all three shapes on `pilotbin-dev` before rollout, printing only the field names of any index it asks for.
- **Costs per member page** (replacing the note's): the banner, 2 aggregation reads (one per key; up to 1,000 index entries each); the open-requests list, two queries of at most 25; the item page of an item waiting for a request, 2 queries (at least 1 read each, even when empty; none on an item that isn't waiting); a request's items, one extra rules `get()` of the parent request per query, for managers too (measured on the emulator: the rules check a list's condition whole), billed once per request. A manager's Requests view is unchanged (plus the member list for names, slice 3b).
- **Sending (slice 2b):** the input takes the audience; each chosen uid must be an active member (`MEMBER_NOT_FOUND`, up to 20 reads); the request gets `audience`, `audienceKeys` and `confirmRequestId`; the event carries the audience (Phase 9 notifies only them); the audit entry, the kind, the count and a names snapshot. Any Update to a waiting item still answers it, whoever makes it.
- **The owner's answers:** (1) the cap, D-110; (2) the sheet opens on the last mode used, with "Same people as last time (N)" and nobody pre-ticked (on the device only); (3) the open dev requests are cancelled before rollout, and managers see a request with no audience as "Everyone"; (4) archived rows: managers get Ask to confirm, off, with "This item is archived, so nobody can be asked about it."; employees no menu; (5) answers get no Activity entry.
- **Slices:** **2a** data (schemas, rules, indexes, tests); **2b** the server (audience checks and writes, the 100 cap, audit and event, the cloud-check line); **3b** the manager's screens (the Items row menu, the picker, the remembered audience, "To:", Activity's wording); **4** the members' screens, filtered by audience; **5** Usage's "of which counted" row and the final rollout.
- **Slice 2a, built (2026-10-26):** `confirmAudienceSchema`, `audienceKeysOf`, `CONFIRM_AUDIENCE_MAX` (20) and the three optional request fields in `packages/shared/src/schemas/confirm-requests.ts`; the registry; `firestore.rules` (`meantFor`); the two indexes. Nothing writes the new fields yet (2b).
  - **Tests (2a):** the R-06 guard (the one allowed other path; the request looked up once per query of 30 items, for an employee and a manager; the member document still once); the audience (everyone; 1–20 people; none, 21, repeats, `'everyone'` as a uid, a bad uid, extra fields refused), its keys, the three request fields together or none, keys that don't match refused, items and request items refusing them; the indexes in the file; the rules matrix with requests for everyone, for Bob, for Alice and one from before D-111, in both companies (get and list for every actor, their items too); a member's two list queries, the banner sum and the item-page query (Bob sees his and everyone's, never Alice's or the old one; outsiders and removed members refused; the document-ID form refused).
  - **Mutation-checked, 23, all caught in the end:** rules: the `'everyone'` key ignored; the reader's own uid ignored; every request meant for everyone; any member reading any request, or any request item; request items judged on themselves instead of their request; managers no longer reading every request, or every request item; requests made before D-111 open to all; membership not checked; another document read in the rules (the R-06 guard); **the membership checked twice again (`activeManager || activeMember`; survived at first: the cost guard measured only a request's items, so it now also measures a member's request list)**; the registry still saying `member`. Shared: 21 people; repeats; `'everyone'` as a uid; nobody chosen; empty keys for everyone; keys not compared; the request's own ID not paired; an open audience object; the banner index missing; the list index ascending.

- **Slice 2b, built (2026-10-27): the server.**
  - **`sendConfirmRequest`** takes `audience` (required): everyone, or 1–20 uids with no repeats, never `'everyone'` (else `INVALID_INPUT`). In the transaction, after the retry check, it reads each chosen uid's member document: missing, malformed (fails closed, `INTERNAL`), or not `active` is refused; removed, another company's member, in no company, and an unknown uid are all `MEMBER_NOT_FOUND`, one code for each, so it tells a manager nothing more. Up to 20 reads. Then the 100-open cap (D-110) and the items as before.
  - **The request** gets `audience`, `audienceKeys` (`['everyone']` or the uids, in the order chosen) and `confirmRequestId` (its own ID). Answer, archive and cancel are unchanged (items carry only `pendingConfirm` and `confirmRequestId`).
  - **The audit entry** `confirm_request.created` adds `audience` (`'everyone'` or `'people'`) and, for people, `audienceCount` and `audienceNames`: the names as they are now (a snapshot), in the order chosen, joined with ", ", at most 500 characters (as many as fit, then "+N", `audienceNamesSnapshot`). Only managers read audit entries. Never on the request (the people asked read it) or in the event.
  - **The event** `stock.confirm_requested` gets a top-level `audience` (the request's own): the payload is bounded metadata of single values, and 20 uids don't fit one 500-character value. Only that type may carry it (schema).
  - **The web app sends `{ kind: 'everyone' }`** from the existing sheet until slice 3b's picker: without it, every send from the app would be refused once these functions are deployed. Its wording ("Asked the team…") is already right for that. The 100-open message follows the constant.
  - **The cloud check** gains line 22 (24 lines): a request to the manager alone and one to everyone, each about one seeded item; the manager-only request's three fields as sent; as the employee over REST with App Check, the manager-only request refused on `get`, the two open-request lists (it in neither; the everyone one listed), the banner's two sums (1 and 0) and the item page's `confirmRequestId` query for the manager-only request (empty, not refused); a send naming a removed account (the outsider, with the member document a removal leaves, seeded: no new account) refused with `MEMBER_NOT_FOUND` and nothing written. Both requests are cancelled after. Line 21 sends to everyone. The verdict is a unit-tested pure function (`audienceFlowVerdict`); one new label, `wrong-audience`, and the step `confirm-audience`.
  - **Mutation-checked, 25, all caught in the end:** server: the audience never checked; removed members allowed; missing members allowed; the cap off by one; every request counted, not only open ones; **the count read outside the transaction (survived at first: the race test's two sends came from one manager and ran in turn; it now races six managers)**; the audience not stored; the audit entry without names, or without the kind; the event without the audience. Shared: the audience optional; names never shortened; "+N" off by one; any event allowed an audience; the cap back to 20. Web: the sheet sending nobody. The cloud check's verdict and REST bodies: the employee getting the manager-only request accepted; it listed, accepted; the item page finding it, accepted; the sums unchecked; a refused send that wrote, accepted; the stored fields unchecked; the list oldest first; the banner summing `itemCount`; the item page by document ID.
  - **Tests:** the emulator suite (to chosen people of both roles: the three fields, the audit metadata with names, the event; `MEMBER_NOT_FOUND` for a removed member, another company's manager, an outsider and an unknown uid among valid ones; `INVALID_INPUT` for nobody, repeats, `'everyone'` as a uid, 21 people, an unknown kind and none at all; nothing written by any refusal; Bob outside the audience refused the request by the real rules, while his Update answers it and closes it; the 101st refused, a done one not counted; six managers racing at 99; answers and sends at once); the shared schemas (the input, the event's audience, the names snapshot at, under and over 500, the cap pinned at 100); the entitlement-contract and tenant-isolation suites send an audience; the cloud check's verdict and REST bodies.
- **Slice 3b, built (2026-10-27): the manager's screens.** Web only.
  - **The Items row menu:** managers get **Ask to confirm** then **Duplicate** on an active item in a company that can write; on an archived item, Ask to confirm off, with "This item is archived, so nobody can be asked about it." (no Duplicate); in a read-only company, off, with "Your trial has ended, so requests are turned off." (no Duplicate; an archived item there gives the archived reason). Employees: Duplicate only, and no menu where it isn't offered (as before). The menu returns focus to "⋯" before the sheet opens, so closing the sheet lands there. Catalog rows and the item page's button are unchanged. A send from a row says its result above the list.
  - **The sheet's Send to:** Everyone or Choose people (native radios: the arrow keys move). Choose people: "Find people" (name or email, ignoring case; ticks survive the filter), the active members of any role (the manager too), each row a 44 px target with a 44 px box, the name, the role and the email; nobody ticked to begin with; "N selected" (a polite live region); at 20 the other boxes turn off, described by "You can choose up to 20 people."; nobody ticked on Send is refused with "Choose at least one person, or send to everyone." (an alert; the list is outlined). The member list is read only while the sheet is open (managers may read it, D-096).
  - **The remembered audience:** on this device only (`localStorage`, `pilotbin.confirmAudience.<company>.<manager uid>`, in try/catch, schema-checked); saved after a send that went through. The sheet opens on the mode used last; when people were chosen last, "Same people as last time (N)" ticks those still active members (removed ones drop silently) in one tap, replacing any ticks. Blocked, full or unreadable storage: it opens on Everyone, and a send still goes through.
  - **The Requests view:** each request, and the request page, says "To: Everyone" or "To: Bob Employee, Erin Lee +3" (the first two names in the order chosen, then "+N"); names from the member list, removed members included; while it loads, or for someone not in it, a count ("To: 3 people", "To: Bob Employee +1"); a request with no audience (before D-111) is "To: Everyone".
  - **Activity:** "asked 3 people to confirm 1 item" ("1 person"), or "asked the team to confirm 12 items in a category"; never the message, and not the names (they stay in the entry).
  - **Beyond the spec, to confirm:** (a) the result says who: "Asked 3 people to confirm 12 items." (b) The message hint follows the choice: "Everyone in the company sees it." or "Only the people you choose see it." (c) `MEMBER_NOT_FOUND` in words: "Someone you chose is no longer a member. Choose again, or send to everyone." (d) The refusal and the limit's words sit in the sheet's footer, beside the count, so they stay in view while the list scrolls (the first screenshots showed the limit hidden under the footer). (e) The list's height: up to 38% of the screen on a phone; on a desktop up to 30rem (about eight rows) or half the window, whichever is less. (f) **An existing accessibility bug fixed:** with a search on, every sort button is off, and on a phone the sort row still scrolled sideways with nothing to focus (axe `scrollable-region-focusable`, first seen by this slice's E2E on a searched Items list); it now wraps while searching. (g) The sheet sets its fields in the render that opens it, not in an effect after it: the E2E caught a frame of Everyone before the remembered mode, which a person would see as a flicker.
  - **Tests:** the row menu (managers, employees, archived, read-only, the sheet opened for that item, focus on "⋯", the result); the sheet (opens on Everyone; the list read only while open; Choose people with roles and emails, nobody ticked, the live count; search by name and email; the refusal; the people sent in the order ticked and the result; 20 at most with the reason described; the remembered mode and shortcut without the removed; another manager's or company's memory, unreadable and blocked storage; storage that can't save; `MEMBER_NOT_FOUND`; a failed member list; axe); the "To:" line (everyone, old, names and "+N", removed, loading, unknown); Activity's wording; the sort row while searching. E2E journey 12, both widths, light and dark: the four menus, the sheet in every state, Space and the arrow keys, 44 px rows, the counter and Send in view from the top of the sheet on a phone, the remembered people, the 20 limit, Activity and "To:". Journey 7 (Duplicate by keyboard) now moves past Ask to confirm with the arrows: a manager's menu opens on it (the clean-clone run caught journey 7 still pressing Enter on the first item).
  - **Mutation-checked, 27, all caught in the end:** employees given Ask to confirm; Ask on for an archived item, or in a read-only company; Duplicate on archived rows; Duplicate before Ask; always sent to everyone; nobody ticked not refused; no 20 limit; the last mode forgotten; removed people in the shortcut; one memory for every manager; blocked storage throwing; search by name only; the last people pre-ticked; the counter not a live region; the list unlabelled; "To:" always Everyone; removed members unnamed; Activity and the result always "the team"; the members read while closed; the sort row scrolling while searching; the hint always "everyone"; the limit's words not describing the boxes; `MEMBER_NOT_FOUND` said as a failure; the fields reset after the first render (E2E); **the footer scrolling away (E2E; survived at first: the last tap had left the sheet scrolled to its end, so the check now scrolls the sheet to its top first)**.
- **Slice 4, built (2026-10-27): the members' screens.** Web only (the server and rules were done in 2a and 2b).
  - **The banner** "N items to confirm" (Items for every member; Activity for managers, the only ones who have it): two `sum('remaining')` aggregations over open requests, `audienceKeys array-contains 'everyone'` and `array-contains <uid>`, added. **Nothing is counted twice:** the two keys never match the same request (a request goes to everyone or to chosen people, and `'everyone'` is never a uid, schema), and an item is in at most one open request (the server skips an item already waiting, D-093), so the two sums are over disjoint sets of items. Hidden at 0, and on any failure. A link (48 px) to the list. A polite live region says a change of the count after the first ("1 item to confirm", "Nothing left to confirm."); the first count, on arrival, is not announced. Aggregations aren't live, so it is read again whenever the page comes back into view.
  - **To confirm** (`/c/items/confirm/`, under Items; reached from the banner, D-109 (3)): the two keys' open requests, merged by request ID, soonest due first; each with "Due …" or "Overdue · was due …" (in words, and a warning tint), the message (only when there is one), "From <manager> · N items to confirm", and a link to its items; "Nothing to confirm right now." when empty. One request (`&request=`) lists its items, 25 at a time by name, each a link to the item. A request they can't read (refused), a closed one and a missing one all show only "This request is closed, or no longer exists."
  - **The item page:** for an item with `pendingConfirm`, two queries, `confirmRequestId == id` with each key (never a document-ID filter: the rules judge that as a read of the document and refuse it, 2a). An open request found shows "Please confirm quantity" in the stock card: the message, "From <manager> · Due …" (or Overdue), and **Confirm 14 each** (48 px; one tap sends the quantity as a count with `expectedQuantity`). Not for them, missing, closed or unreadable: nothing shows, and nothing waits on it.
  - **The Update dialog:** "Saving answers the request from <manager>" when that request applies. The save is sent exactly as before: the server finds the request from the item's own two fields (there is no pointer in the input to send). Afterwards the page reads the new movement (one read): with `confirm`, it says "Confirmed 14 each." or "Counted 11 each (was 14).", and re-reads the item in place (one read) so the row goes; without it (a stale pointer, or no request), the ordinary words. A save never waits on the request lookup.
  - **History:** a movement with `confirm.requestId` reads "confirmed 14 each" (no difference) or "counted 11 each (was 14)" after the person's name; other changes and corrections keep their words (corrections never answer).
  - **Beyond the spec, to confirm:** (a) the list's page and its per-request item list (the spec names the list; a member needs a way to the items). (b) **Managers' banner, list and Confirm show the requests they were asked** (everyone, or them), by the same two queries, not every request they can read; every request is on Activity → Requests. (c) The list reads every open request for each key at once (up to 100, the company cap, D-110), so it needs no paging. (d) The button says what it confirms: "Confirm 14 each". (e) An unchanged count already reads "Confirmed 14 box." as an ordinary save (D-087), so the words differ from an ordinary save only for a different count ("Counted … (was …)" against "Used …"). (f) `useItem().refetch` now shows the item as read, so fields the server removed go (it merged before; nothing else relied on that). (g) History's labels are sentences after the name, without the item's name (History is on the item's page).
  - **Costs:** Items: 2 aggregation reads per view, again when the page comes back into view. To confirm: 2 queries (up to 100 each). An item page: 2 queries only for an item waiting on a request. After a save on such an item: 1 movement read, and 1 item read if it answered.
  - **Tests:** the query shapes (both keys, `array-contains`, open; the item page by `confirmRequestId`, never the document ID; either key finds it; one refused key doesn't hide the other; closed, malformed or refused is none; an answer read from `confirm.requestId`); the merge and sort, the due and Overdue words, the result words; the banner (link, hidden at 0 and on failure, the first count not announced, later ones politely, read again when back in view), on Items and on Activity for managers only; To confirm (each line, no blank message, empty, denied, failed, a request's items, an unreadable, closed or missing request showing nothing); the Confirm row and the dialog line, Confirm's count with `expectedQuantity`, "Confirmed" and "Counted", a stale pointer saving with the ordinary words, no movement read when nothing waits, the quantity changed meanwhile, a double tap; History's labels, a correction unlabelled; `justMade` carrying the answer. E2E journey 13 at 390 px (touch) and 1280 px, light and dark: the banner, the list (Overdue first), a request's items, Confirm, the dialog line and a count, History's labels, the server's request done, a stale pointer saving as an ordinary change, and a second employee outside the audience seeing no banner, no row and an empty list, and nothing of the request even at its own address.
  - **Mutation-checked, 25, all caught in the end:** one key only; the sums not added; the first count announced; shown at 0; never read again when back in view; no banner on Items **(survived at first: the Items tests stub the banner; they now check it is placed)**; no banner on Activity; a request listed twice; newest first instead of soonest due; Overdue by colour only; a blank message shown; a closed request's items shown; the item page by document ID; a closed request on the item page; one refused key hiding the other; Confirm without `expectedQuantity`; never reading whether a save answered; every save taken as an answer; no dialog line; reading the movement with nothing waiting; a count said as a confirmation; a double tap confirming twice; History ignoring the answer; the row staying after an answer (E2E); **History's just-made entry without the answer (survived at first in E2E: the page's re-read refreshes History at once; `justMade` now has its own test)**.
- **Slice 5, built (2026-10-27): Usage's "of which counted", the last of D-093.**
  - **The Usage card:** under Used and under Received, "of which counted" in each period that has one (`countedLower` under Used, `countedHigher` under Received), in words; already inside the total, never added to it or shown as a third figure. Its row shows only when some period has a counted part above 0; a period without one shows nothing (a screen reader hears "none"). "Earlier months can change when a correction is made" stays. **No extra query or index:** the card's three aggregations already asked for all four sums on the one composite index (D-101); the hook now keeps the two it used to drop.
  - **The cloud check** gains line 23 of 25: an item seeded at 0; the employee receives 10 (an ordinary change), the manager asks the employee to confirm it, and the employee counts 7, which answers it (its movement records the request). As the employee, the Usage aggregation under the real index: Used 3 (the answer's difference, inside it, not on top), Received 10, of which counted 3 lower and none higher. It runs before the integrity line (the item ends at 7 = 10 − 3, consistent), and goes with company A in the cleanup. A unit-tested verdict (`countedUsageVerdict`); the step `counted-usage`.
  - **Beyond the spec:** (a) a period without a counted part shows an empty cell, read as "none", rather than "0" (the line shows "only when its sum is above 0", per period). (b) The counted row is indented and in smaller, muted type under its total, so it reads as a part of it.
  - **Tests:** the card (no counted row without one; under Used and under Received, only in the periods that have one, the totals unchanged, the same three queries; one side only; axe); the verdict (passing; a failed call, an unanswered save, index and refusal outcomes, the difference added on top of Used or Received, the counted part missing or on the wrong side); E2E journey 13 (after a confirmation no counted line; after a count, Used 3 of which counted 3, under Used only), with screenshots of both.
  - **Mutation-checked, 10, all caught:** counted lines shown at 0; counted added to the totals; the wrong period; the wrong side; a period without one shown as 0; the hook dropping the counted sums; the corrections note gone; the verdict accepting the answer added on top of Used, an unchecked counted part, or an unanswered save.
- **D-093 as built (2026-10-27), and rolled out to `pilotbin-dev` (owner, 2026-10-27):** `cloud-check-items` 25 of 25; the by-hand checks of runbook §30.1, §31.2 and §32.3 done. Commits: slice 1 `f27f016` and the `requestItems` rename `cbf25b3`; slice 2 `fe13b4b`, the broken-request follow-up `5c78564`, the CI timing fixes `92ef2e5`; slice 3 `f07a602`; D-110 and D-111: 2a `8303212`, 2b `a6c2a9e`, 3b `6d79190`; slice 4 `7fb76b0`; slice 5 `95b754e`; and along the way `2df2a44` (lint, D-112) and `8f93cca` (journey 12's read-only wait).
  - **Not measured, and why:** (1) **what `count()` locks inside the send transaction in production**: the emulator shows the cap isn't raced past (six managers at 99 open, exactly one through) and that answers and sends at once all succeed, but Firestore doesn't document aggregation locking and the emulator can't show production's; the send retries on contention. If real use shows retries or slow sends, the counter document (D-110 option 2) is next. (2) **How fresh the banner is**: aggregations aren't live, so the count is read when the page opens and again when it comes back into view; how long a member sees a stale count with the page left open, and what that costs in reads with many members, isn't measured. (3) The billed cost of the rules' read of a request item's request (R-06) on `pilotbin-dev`, as for the member document before it.

### D-112 — Lint one TypeScript project at a time (2026-10-27; CI's lint ran out of memory)

- **What happened:** after 8303212, CI's "Typecheck, lint, unit tests, build" job failed in `pnpm -w lint`: `eslint .` died with "JavaScript heap out of memory" at about 2 GB. Reproduced locally with `--max-old-space-size=2048` (Node's default heap on this Mac is about 4.2 GB, which is why it passed here). Not caused by slice 2a: the slice 3 tree fails at 2 GB too and passes at 2.3 GB, so lint had grown up to the runner's limit.
- **Why:** typed linting keeps a TypeScript program per project in memory, and one `eslint .` holds all four at once: about 3.4 GB peak resident. Alone (peak resident): `apps/web` 1.4 GB, `functions` 1.5 GB, `packages/shared` 0.8 GB, `tests` 1.2 GB.
- **Decision:** `pnpm lint` runs `scripts/lint.mjs`: one ESLint process per TypeScript project, then one over everything else (`.` with each project ignored), each with a **2 GB heap, the runner's**, so a project that outgrows it fails locally first. All runs go even after one fails; any failure fails the lint. Every `tsconfig.json` in the repo must be in the list (checked before linting). Not done: a bigger heap in CI only, which would hide the growth again. Peak resident is now 1.6 GB (from 3.4 GB); the same 572 files are linted, none twice (compared from ESLint's JSON output).
- **Tests:** `tests/integration/lint-plan.test.ts` (every project listed; one run each, then the rest skipping each; any non-zero or killed run counted; the heap; `pnpm lint` running the plan).
- **Mutation-checked, 9, all caught:** a project left out of the list; the run over the rest missing, or not skipping the projects; a failure not counted; a killed run not counted; a bigger heap; `pnpm lint` back to `eslint .`; and, with the real `pnpm lint`, a lint error planted in `scripts/` (outside every project) and one in `apps/web`. The first two tries of the runner, before the plan was split out and tested, let the missing run and an uncounted failure pass silently.

### D-113 — The items check names what it leaves behind, and sweeps earlier leftovers (owner, 2026-10-27)

- **Asked:** when the cleanup fails, name the company IDs and account emails left; the next run first sweeps leftovers of earlier failed runs, only things matching the check's own naming and age; dry-run wording first; no service-account keys.
- **Built (`cloud-check-items` only):**
  - **Left behind:** after the cleanup line, a `FAIL` with its allowlisted detail as before, then one `LEFT BEHIND company <id>` / `LEFT BEHIND account <email>` line for each delete that failed.
  - **Leftovers:** before its checks, the run reads (read-only) companies named `Cloud check ` … by the automatic index on `name` (a new job helper, `jobCompaniesNamed`, beside `jobCompanyIds`), their members' emails, and the Auth user list (every page). A **company** is a leftover only when named `Cloud check <run>`, `… a` or `… b` (`<run>` 8 lower-case hex digits), made at least **two hours** ago, with at least one member and **every** member an account of that same run; an **account** only when its email is `cloud-check-<run>-manager|employee|outsider@example.com` and it was made at least two hours ago. Other checks' (trials, photos, members) are named differently and never match; the trials check's company has the same name form as the items check's employee-made one, but its account doesn't match, so it is never touched.
  - **Dry run first:** by default the run only lists them (`WOULD DELETE leftover …`) and deletes nothing; with `--sweep-leftovers` (accepted by this check alone, once, after `--project pilotbin-dev`) it deletes exactly those, as its own cleanup does (each company whole, each account and its `users` profile), and prints `DELETED leftover …`. A failure to look is one line (`leftovers not swept (<allowlisted detail>)`) and the run goes on. No key file: the owner's Application Default Credentials, as before (`GOOGLE_APPLICATION_CREDENTIALS` is still refused).
- **An exception to the check's output rule, to confirm:** until now it printed only `PASS`/`FAIL` lines whose details never hold an ID or email. These new lines do name **test** companies' IDs and the **throwaway** accounts' emails, as asked; they come only from `check-sweep-rules.ts` (tested), and the output test pins the one `say(line)` that prints them. `FAIL` details stay on the allowlist.
- **To confirm:** "the next run first sweeps": built as list by default and delete with the flag (the reading of "dry-run wording first" closest to the operator scripts' dry-run-by-default rule). Deleting on every run, after listing, is a one-line change.
- **Tests:** the rules (the three roles of one run only; other checks', other domains, look-alikes and too-new ones refused; a company with anyone else in it, of another run, with no members, named any other way, or too new, never matched; the trials company never matched); the runner with Firestore and Auth replaced (only leftovers listed, every page of accounts read, odd names and times skipped, exactly the given ones deleted; a dry run deletes nothing; the flag deletes and says so; a failure to look is one line and deletes nothing); the guard (the flag only for the items check, once, after the project; the usage line names it); the output discipline.
- **Mutation-checked, 11, all caught in the end:** a company with a real person in it swept; any name starting "Cloud check" swept; new companies swept; new accounts swept; the other checks' accounts swept; members of another run accepted; the runner keeping every named company; a dry run deleting; only the first page of accounts read **(survived at first: the test's leftover account was on page one; it is now on page two)**; any extra argument accepted; a flag accepted twice.

### D-114 — Polish: order links without https://, a neutral focus ring, Show password, the item page header (owner, 2026-10-27)

Web only; no functions, rules, indexes or data change.

- **Order links (amends D-097):** the Add and Edit forms complete what a person types before checking and sending it (`completeOrderLink`, `packages/shared/src/schemas/order-link.ts`, exported for reuse): trimmed; no scheme (`shop.example.com/item`, `//shop.example.com`) gets `https://`; `http://` becomes `https://`. Any other scheme is left as typed, so the strict check still refuses it: one followed by `//` (`ftp://`, `ws://`), or a known non-web one (`javascript:`, `vbscript:`, `data:`, `blob:`, `file:`, `about:`, `mailto:`, `tel:`, `sms:`, `intent:`, `view-source:`). Anything else before a `:` is a host (`shop.example.com:8443`, and `user:pass@shop.example.com`, which then gets "Remove the username or password from the address."). Credentials, spaces and more than 500 characters stay refused with their own words; another scheme reads "Use a web address, like shop.example.com/item. Other kinds of links can't be used." The error for a missing `https://` is gone. **The server is unchanged and stays strict:** `orderLinkInputSchema` and `createItem`/`updateItem` accept only an `https://` address (a test pins that a bare domain and `http://` are still refused there). Editing: a link typed without its scheme that completes to the stored one is no change.
- **The focus ring was the "red border":** text fields match `:focus-visible` on every focus (a tap or a click too), and the ring's outer colour was the burnt orange `#C2410C`, close to the error red `#B91C1C`, so a focused, valid field looked invalid. **Now neutral slate:** `#334155` (light; about 10:1 on white) and `#CBD5E1` (dark; about 13:1 on the page), on every control, with the inner ring in the page colour as before (the navy header keeps it visible). Tested: the outer ring alone is at least 3:1 on the page and both surfaces, and it is a low-saturation grey, never the danger colour. **Red only for an invalid field:** the field components draw red only through `aria-invalid`, always with the error text; forms set it only after a submit attempt (react-hook-form's default) or after the person leaves the field (the Catalog, Settings and custom-field dialogs). The browser's own `:user-invalid` glow is cleared (keeping the focus ring). No pure black and no text darker than `#1E2530` (existing tests).
- **Show password:** `PasswordField` (`components/ui/password-field.tsx`) on sign-in, create account and "Confirm it's you": an icon button inside the field (44 px, `type="button"`), `aria-pressed`, labelled "Show password" or "Hide password". Masked by default; masked again when its form is submitted (before the submit handler) and when the page is hidden or left; the choice is stored nowhere. The input keeps its element, `name` and `autocomplete` (`current-password` / `new-password`), so password managers fill and save it as before. There is no change-password screen, and a reset's new password is typed on Firebase's hosted page (D-041), which the app can't change.
- **The item page:** the status badge beside Update is gone; the one under the name stays, for every role. The Update button reads "± Update": the ± is `aria-hidden`, so its name stays "Update" (only on the item page; it is that page's button).
- **Beyond the spec:** (a) the browser `:user-invalid` reset; (b) the hint now gives an example ("like shop.example.com/item"); (c) the toggle also masks on `pagehide`; (d) the password field turns off spell-check, autocapitalisation and autocorrection, which matter once the text is visible; (e) every E2E lookup of the password field now matches its label exactly, since "Show password" also contains "password".
- **Tests:** the shared completion (bare, `http://`, upper case, `//`, a port; every other scheme left as typed and refused; credentials, spaces, length; the server still strict); the form (completed before checking and sending; an edit typed without its scheme is no change); the focus ring (contrast alone, a neutral grey) and the `:user-invalid` reset; every field component (pristine not red, red only via `aria-invalid`, with its words); sign-in (a field focused and left is not red; after a submit it is, with words); `PasswordField` (masked first, the toggle, pressed and labelled, the same input, never submits, masked on submit, on hidden and on leaving, stored nowhere); the item page (one status under the name for an employee and a manager, Low and Out of stock; none in the stock card); "± Update" named "Update". E2E journey 14 (the ring's computed colour in both themes; invalid only after submit; Show password with a 44 px target, masked on submit; the header for both roles) and journey 3 (a bare domain saved as `https://`).
- **Mutation-checked, 20: 19 caught in the end, 1 equivalent:** `http://` not upgraded; `javascript:` given `https://`; a bare domain not completed; the form sending, or checking, what was typed; the badge removed for employees; the badge back beside Update; the password stuck visible after submit, or while hidden; shown by default; no `aria-pressed`; the label never changing; the toggle submitting the form; the focus ring red again, or orange in dark; **red on a pristine field (validated on blur; survived at first: the test read the field before the asynchronous validation had run)**; **every field red (survived at first: nothing checked the field components' classes; a test now covers all four)**; the browser's red glow kept; the ± read out. **Equivalent:** removing the parsed-protocol check, because the raw `https://` prefix check already refuses the same addresses (two guards).
- **Exception (owner, 2026-11-23):** the Items search field has no focus ring, neither around the pill nor the box inside it; focused, the pill turns white with a darker 1 px edge (`item-search.tsx`).

### D-115 — Custom fields on some items, and "Add custom field" on the item forms (owner, 2026-10-27)

Amends D-072 item 3 and D-074 (FR-INV-07). Functions and web; **no rules, index or data change, nothing to migrate.**

- **Where a field applies:** fields stay company-wide definitions that managers create. Each gets an optional `appliesTo`, `all` or `some`; **absent means `all`**, so every existing field behaves as before. A field shows on an item if it applies to all, or if the item has a value for it (`fieldShowsOn`, `packages/shared/src/schemas/inventory.ts`). Archived fields stay hidden as before (D-072).
- **Required only with `all`:** `required: true` with `some` is refused by the input schemas, the stored-document schema and `updateCustomField` (`INVALID_INPUT`), on create and on an update that would combine them (including a change of only one of the two). Where a field applies is changed in **Catalog → Custom fields** (the spec said "Settings"; the screen is Catalog's Custom fields tab, which stays): an "On all items" switch; turning it off turns "Required for new items" off and disables it ("Only a field on all items can be required."); the list says "Only on items that have it".
- **The item page:** the custom-field rows now follow Description (before Added). An empty field on all items reads "—" (screen readers: "Not filled in"); a `some` field without a value isn't shown. There is no button on the item page: adding fields happens in Add and Edit.
- **Add and Edit item:** the separate "Custom fields" card is gone. Under **Description (optional)**, the field rows in order (every `all` field; a `some` field the item has a value for, in the stored item or the draft, or that was added or edited in this form, so it doesn't vanish while being cleared), then **Add custom field** for managers only; employees never see it (Add item is open to them; Edit is managers only).
- **The panel** (a bottom sheet on phones, a dialog from 640 px): two choices. **Use an existing field** lists active `some` fields not yet on this item (by order, with their type); picking one adds its row. **Create a new field**: Name, Type (text, number, date, choice list with its options, yes/no) and the checkbox **"Add this custom field to all items"**, unticked by default; the panel says "Creating a field adds it to your company's custom fields right away, even if you don't save this item." It calls the existing manager-only `createCustomField` (its name, 25-active and 100 checks and messages): ticked sends `appliesTo: 'all'`, unticked `some`. One request ID per opened panel and an in-flight guard: a double tap or a retry makes one field. The new field is read once (one document read) and added to the form in place, without reloading the draft, so the form checks and sends its value; focus moves to its input. If that read fails, the panel says the field was made and to reload.
- **Rollout order (new web, old functions):** an old `createCustomField` refuses the unknown `appliesTo` (strict input), and the new web app sends it on every create (Catalog too). **Deploy functions first, then restart the web app** (runbook §35).
- **Cloud check:** `cloud-check-items` line 24 of 26 (`someField`): a manager creates a `some` field and creates one item with its value and one without; as the employee, the first shows it with that value and the second doesn't (by the app's own `fieldShowsOn`); required with `some` is refused (`INVALID_INPUT`) on create and on update, no field is written and the stored one is unchanged. The verdict is pure (`custom-field-check-rules.ts`, unit-tested); new labels `field-not-shown`, `field-shown`; step `some-field`. Everything is deleted with the test company.
- **Beyond the spec:** (a) the Catalog dialog's "On all items" switch (the spec said `appliesTo` can be changed there; this is how); (b) the panel opens on "Create a new field" when there is nothing to reuse, and "Use an existing field" then says so; (c) focus moves to the added field's input; (d) a field put on the form, or edited there, stays while emptied; (e) the item page's "—" has the hidden words "Not filled in".
- **Tests:** shared (`fieldShowsOn`, `formFields`, `addableFields`, the three schemas' refusals, absent = all); functions integration (stored and audited `some`; required with `some` refused on create and update with nothing changed; `appliesTo` changed with the version); web (the fields' place and order, the button for managers only, the panel's two choices, a double tap, retries keeping the request ID and a new panel getting a new one, the box unticked, `some`/`all` sent, the field shown and focused, its value sent; the edit form; the Catalog switch and summary; the item page's "—"); the cloud verdict; E2E journey 15 at 390 and 1280 px, light and dark.
- **Mutation-checked, 24: 22 caught, 2 equivalent.** Caught: the button shown to employees; `some` fields shown on every item (the item page, and the form); required with `some` accepted (each of the three schemas, and the cloud verdict, and the server's update with its stored-document check); the existing-field list including fields already on the item; a double tap creating two fields (no guard; a new request ID per submit; the same ID across panels); absent `appliesTo` treated as `some` (item page and form); the box ticked by default; the panel not sending `appliesTo`; Catalog never sending a change of it; an empty `all` field hidden on the item page; no company-wide notice; the cloud verdict ignoring the second item; `appliesTo` not stored; **a copied value's field vanishing when cleared (survived at first: only a Duplicate copy reaches it; a test now does)**. **Equivalent:** the server's own required-with-`some` check alone (the stored-document schema refuses the same write in `toStored`: two guards), and Catalog's `toChanges` dropping `required` when moving to `some` (the switch already turns it off).

### D-116 — The dashboard's numbers, the inventory-check cards and the read budget (Phase 5 slice 1; owner, 2026-10-27)

Phase 5, slice 1. Web and shared code, and the items cloud check (an operator script). **No functions, rules, index or data change, nothing deployed.** Amends D-079 (the Items list gains an Out of stock filter) and FR-DASH-01 (a deviation from the plan, below).

- **Stock cards** on `/c/dashboard/` (every member), replacing the placeholder: **Active items**, **Low-stock items**, **Out-of-stock items**. Each is a `count()` aggregation (FR-DASH-04; no counter on any document) over exactly the filter of the Items list it opens (`ITEM_COUNTS` and `itemCountWhere` in `packages/shared/src/inventory/item-list.ts`), so a card and its list always agree: Active → All, Low → Low stock (`?show=low`), Out → Out of stock (`?show=out`). ★ **Low stock is the stored flag** (owner): an item at 0 that has a minimum is in both Low and Out; one at 0 without a minimum is only in Out. Archived items count nowhere.
- ★ **The Items list's Out of stock filter** (owner; D-079 had none): "Out of stock" after "Low stock", for every member: active items at 0 or below, lowest first, with any one category, supplier or location. It is a range on `quantity`, so it has one order (the sort turns off, "Out of stock lists the lowest stock first.") and runs on the "Lowest stock first" indexes; **no new index** (52 list shapes, still 32 item indexes). It can't be searched without a new index: while a search is typed it is off and disabled, like the sort ("Out of stock is off while you search."), and comes back when the search is cleared. The request schema refuses out of stock with archived, with low stock, or with a search.
- **Deviation from the Phase 5 plan:** no "pending low-stock reports" or "Ordered/overdue" cards. Their data arrives with Phase 6; they come then. The low-stock list with quick actions (FR-DASH-02) and recent activity (FR-DASH-03) are later slices.
- **Inventory checks:** **Items to confirm**, for every member (managers too: they can be asked, D-111): the banner's own two `sum(remaining)` queries, one per audience key, added; the keys never match the same request and an item is in at most one open request, so no item counts twice. It opens To confirm. **Open requests**, managers only: their number and "Next due Thu 29 Oct" (or "Overdue · was due …", in words), opening Activity → Requests. Firestore has no `min()`, so this is one list of the open requests (at most 100, D-110) on the Requests list's existing index (`status`, `createdAt desc`): one read per open request, at least one. An index on (`status`, `dueAt`) would make it 2 reads; it is a new index, so it wasn't added.
- ★ **No "Ask to confirm" shortcut:** the sheet asks about a category, a location or one item (`sendConfirmScopeSchema`); the whole company's items isn't a scope it supports, so the shortcut is left out (owner's instruction).
- **States:** each card loads, fails and retries on its own. Loading: a placeholder in the card, still a link, said "Loading Active items". A failure: "Couldn't load" in that card only, quietly (no alert), with **Try again** (44 px; said "Try again (Low-stock items)"), and no link. All cards read again when the page comes back into view, as the banner does; a card keeps its number on show while it re-reads.
- **Accessibility and layout:** each card is one link named by its number and words ("12 Active items", "1 Out-of-stock item"), at least 112 px tall. One polite live region says changes after the first load only; changes arriving within 400 ms (one re-read) are said together ("4 Low-stock items. 2 Out-of-stock items."). Low and Out are tinted (the status colours) only when above 0, and the words always say it. Two headed sections, Stock and Inventory checks; on phones a grid (Active across, Low and Out side by side), from 1024 px one row each. Dark mode via the tokens; no sideways scrolling.
- **The read budget** (DATABASE_SCHEMA §7.1): an employee's load is 5 queries (3 counts, 2 sums), 5 reads for a company under 1,000 items; a manager's adds the open-requests list (at least 1, at most 100 reads). `DASHBOARD_QUERIES` holds the numbers; a test runs the real page over a recording Firestore and fails on any extra query, any listener or document read, or a list without a limit (or above the 100 cap), and checks that coming back into view costs one load again. **Reads per page load for every screen** are in DATABASE_SCHEMA §7.2 for the owner's Firebase usage check, with estimated rows marked.
- **Rules and indexes (confirmed, unchanged):** `items` is readable by every active member (rules v3), so the counts are allowed to members (emulator test: manager and employee get the fixtures' numbers; another company's member, a removed member, an outsider and a signed-out visitor are refused). The counts use the single-field `status` index, the `(status, lowStock, …)` composites and `(status, quantity)`; the sums the `(audienceKeys, status, …)` composites (D-111); the open-requests list `(status, createdAt desc)`, which the rules allow to managers only (an employee's list is refused, tested).
- **Cloud check:** no new line. `cloud-check-items` line 5 ("every list shape") now also runs the dashboard's queries under the real indexes: the three counts and both to-confirm sums as the employee and the manager, and the open-requests list as the manager. Still 26 lines; no new detail labels (`index-missing`, `index-building`, `httpStatus=N` as before).
- **Beyond the spec:** (a) the Items list's Out of stock filter itself (owner-approved here); (b) "No items yet." with **Add item** under the stock cards when there are no active items and the company can write; (c) changes from one re-read said together; (d) "Overdue · was due …" on the open-requests card.
- **Open:** the dashboard has no entry in the navigation (Items is the landing page, D-079; the phone bar already has five entries for managers). It is reached by its address. Where it goes is the owner's call.
- **Tests:** shared (the out-of-stock spec and refusals, the counts' filters, 52 shapes on 32 indexes); web (the Items filter, its notes and the request; every card's name, link, tone, loading, failure and Try again; re-reading and the live region; roles; the soonest due date; the read budget); emulator (counts allowed to members with the fixtures' numbers, refused outside; the open list managers only; every list shape); the REST bodies of the cloud check; E2E journey 16 at 390 and 1280 px, light and dark.
- **Mutation-checked, 31: all caught (one after a test was added).** A wrong filter for each card (active on archived, low on every active item, out below 0 instead of at or below; each caught by the unit tests and the emulator's fixture numbers); out of stock counted as low (the Low card reading the out count; the low count with the out filter); a card counting archived items (the status filter dropped); the same item counted twice in To confirm (the `everyone` key twice; a sum without its key; the sum added twice; the first key's sum counted twice); a card hidden or shown for the wrong role (Open requests for employees; Open requests hidden from managers; To confirm hidden from employees); the page issuing an extra query (an employee reading the open requests; a fourth count; the open list without its limit). Also: the first load announced; no re-read on return; Try again reading nothing; the Out card linking to Low; Out of stock applied during a search; the Out filter for managers only; overdue not said; the open count only of parsed requests; the cloud check's `<=`, its number value and its open-request filter. **Survived at first:** the open-requests card taking the latest due date instead of the soonest (the page tests replaced the reads); a test of `openRequests` itself now catches it.

### D-117 — Home first; the dashboard's low-stock list and recent activity (Phase 5 slice 2; owner, 2026-10-27)

Phase 5, slice 2. Web, shared code and the items cloud check (an operator script). **No functions, rules, index or data change, nothing deployed.** Supersedes D-079's "Items first" (navigation and landing).

- **Home first, and where a company opens, for every role:** a **Home** entry (the dashboard, `/c/dashboard/`) heads the navigation, and `COMPANY_HOME` is the dashboard: after sign-in, onboarding with one company, the company picker, creating a company and accepting an invite.
- **The entries:** employees: Home, Items. Managers from 1024 px: Home, Items, Catalog, Activity, Members, Settings, inline in the sidebar. **Managers on phones:** Home, Items, Catalog, Activity and **More**; More opens a menu with Members and Settings. It is the existing `MenuButton` (D-098), so keyboard and screen-reader behaviour are its own: Enter, Space or Arrow Down opens it on the first item, Arrow Up on the last; arrows, Home and End move; Escape closes it and returns focus to More; Tab closes it; a tap outside closes it. Three small additions to `MenuButton`: `placement="above"` (the menu opens over the bar), `current` on a link item (`aria-current="page"`, tinted), and `fullLoad` (a plain link that loads the page, as the bar's own entries do, so Members and Settings read the entitlement the same way whichever way they're opened). **When Members or Settings is open,** More looks current (bold, its pill filled like a current tab's tile), its name is "More, Members open" (or Settings), and the menu marks that page. Every bar entry is at least 56 px tall; five fit 320 px; the bar never scrolls sideways.
- **The low-stock list** (FR-DASH-02), under the stock cards, every member: the 10 lowest active items with `lowStock == true`, quantity ascending (`lowStockListSpec`: the Low stock list's own query in "Lowest stock first" order with limit 10, so its existing index). Each row opens the item page and shows the name, the quantity with its unit, the minimum, and **Out** at 0 or below. Beside it, **± Update** (named "Update <item>") opens the existing Update dialog (`UpdateStockDialog`, taken out of the item page's stock actions unchanged) for any member; in a read-only company it is disabled and described by "Your trial has ended, so stock changes are turned off. …". After a save the result is said in a status region ("Used 1 box. Now 3 box.") and the list, the stock counts and recent activity are read again (a few more reads, only after a change). **See all N** opens Items → Low stock, N being the Low-stock card's number. Empty: "Nothing is low right now." No "Report low stock" yet (Phase 6).
- **Recent activity** (FR-DASH-03), every member: the company's latest 10 stock movements, newest first (`companies/{cid}/stockMovements` by `createdAt desc`, `__name__ desc`, limit 10). **No new index and no rule change:** `createdAt`'s automatic single-field index serves it, and every active member reads movements (rules v3). Each row is History's sentence from the same describer (who, what; corrections and confirm answers in the same words), then the item, from → to ("5 → 2 roll", or "Started at 12 roll") and when. **Names come from the movement** (`performedByName`, `itemName`), never from the member list, which employees can't read. Each row opens the item. Managers get **See all in Activity**; employees don't (Activity is managers only). Empty: "No stock changes yet."
- **Layout and accessibility:** an `h2` for each section (Stock, Low stock, Inventory checks, Recent activity); the rows are lists; every row and button at least 44 px; the page's polite live region still says only changes after the first load (the Update result has its own status region); dark mode by the tokens; phone first, no sideways scrolling.
- **The read budget** (DATABASE_SCHEMA §7.1, §7.2): an employee's load is 7 queries, a manager's 8 (the low-stock list and recent activity added, 10 reads each at most, at least 1). `DASHBOARD_QUERIES` is 7 and 8; the recording-Firestore test also checks both lists' paths, filters, order and limits, and that nothing reads the member list.
- **Cloud check:** no new line. Line 5 also runs the low-stock list and recent activity as the employee and the manager under the real indexes. Still 26 lines.
- **Tests that assumed Items first** now expect the dashboard (the onboarding, picker, create-company and invite tests; E2E journeys sign in to Home, then tap Items where they continue on the list; on phones they reach Members and Settings through More with a shared `openSection` helper).
- **Beyond the spec:** (a) the More pill filled like a current tab when Members or Settings is open; (b) the Update result shown and said on the dashboard, and the counts read again with the list; (c) "From → to" says "Started at …" for a new item's first movement; (d) the lists have a quiet "Couldn't load" with Try again, like the cards.
- **Tests:** shared (the low-list spec); web (the navigation for both roles, More's menu, its current state and keyboard; the lists' rows, order as read, Out at 0 and below, links, See all N, empty states, failures, the Update dialog from a row and the re-reads, read-only; recent activity's words for a change, a confirm answer and a correction, "Someone" for no name, See all for managers only; the headings; the read budget); emulator (both lists allowed to members with the fixtures' order and limit, archived and another company's data left out, outsiders refused); the cloud check's REST bodies; E2E journey 16 (the lists, the Update dialog from the list, the phone bar closed, with More open and with Settings open, desktop inline) and the journeys that assumed Items first.
- **Mutation-checked, 23: all caught (one after a test was added).** The low list not ordered, not limited, or including archived items (each caught by the shared test and by the emulator's fixture order); recent activity unlimited or oldest first (emulator); the Update action on in a read-only company (in the list, and from the page); activity read from outside the company; names read from the member list (a members listener: the budget test); More not marking the current page, its name not saying it, its look not showing it; Items still the landing page. Also: Home not first; Members and Settings inline on phones; See all in Activity for employees; no re-read after a save; See all N from the list's length; the actor taken from the uid; More's items navigating in-app instead of loading the page. **Survived at first:** "Out" shown only below 0 (no unit-test row at exactly 0; one was added).
- **Amended (D-206, 2026-11-24):** the bar's entries and the menus' company pages open inside the running app (`next/link`), not by a page load; the shell reads the entitlement again for each page opened from them instead. `fullLoad` stays for another company and the company list.

### D-118 — A vibrant dashboard, the header's bell, coloured navigation (Phase 5 slice 3; owner, 2026-10-28)

Phase 5, slice 3. **Web only: no functions, rules, index or data change, nothing deployed.**

- **Dashboard accents:** every dashboard box has its own hue as tokens (`--color-box-{active,low,out,confirm,requests}-{bg,border,icon,fg}`, light and dark): a tinted background, a 2 px border in the hue and a decorative icon (`aria-hidden`; each card's name is still its number and words). Active items green, low stock amber, out of stock rose, items to confirm blue, open requests violet. The accent is the box's identity, so it stays at 0; the number and words carry the meaning. Red (rose) is used only for out of stock (and errors, as before). A box that can't be read keeps its accent, with "Couldn't load" and Try again.
- **Small square stock cards** (owner's follow-up the same day: "1/2 smaller"): Active, Low and Out are `aspect-square`, **three in a row at every width**, at most 18rem across on phones (about 88 px each at 320–390 px) and 32rem from 1024 px (about 160 px each). Number, label and icon sized to fit; nothing overflows at 320 px (E2E-checked). This replaces the first draft of this slice (two on phones with the third wrapping), which the owner asked to halve. A card in its failed state may grow taller than square at 320 px (its Try again button is 44 px); it never overflows. **Fixed 2026-10-28 (GitHub Actions, Linux):** with the runner's wider fallback font (DejaVu Sans), "Out-of-stock items" took three lines and the phone card grew 2.3 px taller than wide; the square's phone padding and gap are now smaller (`px-2 py-1.5`, `gap-0.5`), and journey 16 checks the squares with a wide font at 390 and 320 px.
- **Section headings** get an icon in their accent (Stock green, Low stock amber, Inventory check requests blue, Recent activity violet). The low-stock rows carry a chip, **Out** (rose) at 0 or below and **Low** (amber) above. Recent activity rows carry the change as a chip (+2 green, −3 amber, 0 blue); it repeats the from → to beside it, so it is `aria-hidden`.
- **Rename:** the "Inventory checks" heading is now **"Inventory check requests"**.
- **The bell** (header, beside the account menu): shown only when there is something to act on. Sources: every member's items to confirm (the banner's two sums) and, for managers, the open requests, counted with one `count()` (`status == 'open'`, which a manager may read in full; the automatic single-field index). The badge is the total, in text, at most "99+"; the button's name says each count and kind ("Notifications, 3 items to confirm, 2 open requests"). One kind: a link straight to its page (To confirm, or Activity → Requests). Two kinds: the existing `MenuButton` with both. Its links load the page (as the navigation's do). An unknown count (loading or failed) is left out, never guessed. A change after the first load is said in a polite live region ("No notifications." when none are left). 44 px target, badge ringed in navy, the two-tone focus ring, dark mode. Built as a list of kinds (`bell-sources.ts`) so Phase 6 purchase requests and Phase 9 notifications can join; neither is built.
- **Who reads the bell's counts (owner's choice, 2026-10-28): the shell, once per page.** A `NotificationsProvider` in the shell reads the two to-confirm sums for every page and shares them, so the banner (Items, Activity) and the dashboard no longer read their own. A page rendered outside the shell (tests) reads its own. A manager's open-requests `count()` is read by the shell too, **except on Home**, where the dashboard's own list of open requests reports its number (no count). The cost per page load: **Home +0**; **Items and Activity +1** for managers, +0 for employees; **every other page (Catalog, Members, Settings, item pages, To confirm, forms) +2, +3 for managers**, about one read each. Coming back into view reads them again. The owner was asked first because "no page more than one extra aggregation" can't hold on pages that read nothing of it; the alternatives (a cached last value; the bell only where already read) were declined.
- **Coloured navigation:** each entry's icon tile has its own light hue: Home blue, Items green, Catalog purple, Activity amber, Members teal, Settings slate (`--color-tile-*`, `-fg`, `-strong`, `on-tile-strong`; page headers use the same tiles). **The current page never shows by colour alone:** bold label, its tile filled in the section's strong hue, an **edge bar** (above the entry on the phone bar, at its left in the sidebar), and `aria-current="page"`. The phone bar uses the same hues; **More follows the hue of the page it holds** when Members or Settings is open (edge bar and filled pill in that hue). Replaces the primary-blue current tile of D-078/D-117.
- **Contrast, checked by `theme-contrast.test.ts` from globals.css, light and dark:** box text on its tint ≥ 4.5:1; box icons and borders on their tint ≥ 3:1; nav icons on their tile and on the sidebar ≥ 3:1; the filled tile and edge bar on the sidebar ≥ 3:1; the icon on the filled tile ≥ 3:1; the badge on the navy header ≥ 3:1. No text darker than #1E2530, no pure black. Also: no accent but out of stock is red (hue 340°–15°), and no two boxes, or two hued sections, are within 10° of each other.
- **Tests:** web (the accents, squares and rename; the chips; the bell for nobody, one kind each way, two kinds with the menu and keyboard, the 99+ cap, a failed count, the announcement after first load only and not for a manager's second count, Home taking the page's number; the bell's read budget on a page with nothing, on Items with the banner and on Home, in the real shell over a recording Firestore; the navigation's hues and the current page shown without colour); emulator (the managers' count allowed and equal to the list; employees and outsiders refused); E2E journey 17 (the bell: nobody, one kind for each role, two kinds and the menu, keyboard, a change said, the navigation's bold and edge bar) and journey 16 (squares in one row, at 320 px too, the rename, the Low chip).
- **Not changed:** the cloud check (an operator script in `functions`, out of scope for a web-only slice). The managers' count uses the automatic single-field index on `status`, not a composite one.
- **Amended (D-206, 2026-11-24):** "once per page" now means once for each page opened from the frame (the navigation, its menus, the bell), which used to be page loads: the shell reads the bell's counts again then, and the bell's links no longer load the page.

### D-119 — Items polish 2: Delete in the row menu, unset details hidden, a lighter Add item (owner, 2026-10-28)

**Web only: no functions, rules, index or data change, nothing deployed.** Amends D-115 (an empty "all items" custom field no longer shows "—") and D-094 (the photo chooser's look and place).

- **Amended (D-154):** the action below is now **Archive item**, with archiving's words (its dialog "Archive “<name>”?", the done message "Archived “<name>”. Its history is kept, and a manager can restore it from Archived."). The text below is as built in D-119.
- **Delete item** in each active row's "⋯" menu on Items, **managers only**, after Ask to confirm and Duplicate. It **archives** the item through the existing `archiveItem` (a delete in words, an archive in fact: FR-INV-08, no hard deletion). It asks first, in the existing confirmation dialog: "Delete “<name>”?", "This removes the item from your lists. Its history is kept, and a manager can restore it from Archived.", **Delete item** / Cancel. Cancel returns focus to the row's "⋯" (the dialog's opener). Done: "Deleted “<name>”. A manager can restore it from Archived.", the list is read again, and focus moves to that message (the row is gone). A refusal shows its reason (the item page's messages, now in `item-errors.ts`). In a read-only company it is shown off, with "Your trial has ended, so deleting items is turned off." Employees never see it. Archived rows: the menu never offered Restore, so nothing new there (Restore stays on the item page).
- **The item page's Details leave out any unset field** (category, supplier, location, order link, minimum, reorder level, description, and custom fields, "all items" ones included, which **amends D-115's "—"**). "Not set" and the managers' "Low stock isn’t tracked" hint are gone with them (the Items row still says "No minimum"). Edit still shows every field.
- **Removable fields on Add item:** Order link, SKU, Description and every custom field that isn't required have a small × beside the label (a 44 px target named "Remove <field>"). A removed field is left blank and **never sent** (the draft is blanked before it is checked and sent). **"Add field"** (the existing menu button) lists the removed ones and puts one back, focused. Focus goes to "Add field" after a ×. The choice is **remembered per device, person and company** in localStorage (`pilotbin.addItem.removed.<uid>.<companyId>`, inside try/catch; blocked or unreadable storage: every field shows, and a removal still holds on the form). **Name and required fields can't be removed**, even if the device's list says so. **Duplicate shows what it copied** even in a field this person removed (the copy's data isn't silently dropped). Edit item keeps every field and has no ×.
- **Required marking:** no "(optional)" anywhere on the item form, on Add and Edit (Order link, SKU, Description and custom fields; then, in the owner's follow-up the same day, Category, Supplier, Location, Minimum and Reorder up to): **the red asterisk is the only marker**. **Name**, and a **required custom field when creating** (required applies to new items, D-074), have a **red asterisk** (the `danger` token, 4.5:1 or better on the card in both themes, already in the contrast test), `aria-required`, and a visually hidden "required". The asterisk and that word sit beside the label, not in it, so the field's name stays its label and screen readers say "required" once (from `aria-required`). A `FieldLabel` shared by TextField, TextArea and SelectField draws it (`requiredMark`), and the × (`labelAside`).
- **The required-input audit, and the owner's answers (follow-up, 2026-10-28):** Name and required custom fields are marked. The **"Other…" unit dialog's unit name** and the **"New category…" dialog's name** are required and now marked the same way (asterisk, `aria-required`, hidden "required"); the unit dialog's Decimals always has a value and isn't. **Starting quantity** is required ("Enter a quantity.") but starts at 0, so it is never empty: **it stays unmarked** (owner).
- **Decimals** is no longer on a new item's form: the item takes its unit's default precision (the unit picker already set it; the "Other…" unit dialog still asks for a new unit's decimals). **Edit and Duplicate keep the field** (a copy keeps the source's precision). Nothing changes in what is sent or checked server-side.
- **"Choose a photo"** is the first thing on Add item: a square tile (`aspect-square`) with an icon and those words only, in the form controls' design (the secondary button's border, surface and font size). It uses the existing photo flow (D-094: prepared when picked, sent after the item is saved; the "Item saved, photo failed, try again" screen unchanged), **so no functions change was needed**. A chosen photo fills the tile, which says "Change photo"; "Don’t add a photo" sits under it. **Size (owner's follow-up the same day: "1/4 of current size"):** first built the form's full width, it is now a quarter of the form's width, at least 7rem (112 px) so its words fit at the form's font size. That is 192 px on desktop and 112 px on phones (a true quarter there, about 89 px, would cut the words).
- **"+ / −" icon** on the Update buttons (the item page and the dashboard's low-stock list), replacing "±": a plus, a slash and a minus, evenly spaced and bold (`PlusMinusIcon`, inline SVG, `aria-hidden`). The buttons' names stay "Update" (and "Update <item>" on the list). It is drawn from the description given; no reference image was attached.
- **Add item on the dashboard:** the Items page's own button, now a shared component (`AddItemButton`): from 1024 px in the page header, on phones the round + above the bar. In a read-only company both pages show it **off, with why** ("Your trial has ended, so adding items is turned off. You can still view them."). Items had hidden it and shown that sentence as a warning above the list; the sentence now sits under the disabled button. The plan's item limit is checked when the item is saved (the form says so), as before; no page checks it ahead.
- **Tests:** web (Delete for managers only, off when read-only, the confirmation, Cancel's focus, the archive call and nothing else, the re-read, a refusal; unset details left out; the ×, Add field, focus, the device memory, blocked storage, required fields never removable, a removed field never sent, the asterisks, "(optional)" gone, Decimals gone on Add but kept on Edit and Duplicate; the tile first, square and a quarter; the "+ / −" icon; the dashboard and Items button and its read-only state; pure tests for the hidden-field rules); E2E journey 18 (all of it at 390 and 1280 px, light and dark, the archive checked in Firestore), and journeys 3, 7, 12, 14, 15 and 16 for the new menu entry, the hidden rows, the icon and exact labels.

### D-124 — Teal add buttons, a teal Items header icon, and the Stock counts as one compact row (owner, 2026-10-29)

**Web only; committed with D-122 (owner, 2026-10-29); nothing deployed.**

- **Every orange button is teal #0AC5B2** (new tokens `go`, `go-hover` #2DD4BF, `on-go` ink #1E2530: 7.1:1 and better, in the contrast test): the button variant once called `attention`, now `add` (Add unit, Add category/supplier/location, Invite, Create company, Add item on the form, the category dialog), the Add item button in the page header and the round + on phones, and Add item on an empty dashboard. **Orange stays** where it is not a button: the bell's count, the "items to confirm" banner, and the request notes on the item page (`attention` tokens, unchanged).
- **The Items page-header icon is teal #0AC5B2** (owner: "the icon beside 'Items' on top of the page"; token `items-header-icon`), on Items, Add item, Edit item and To confirm. The sidebar's and bottom bar's Items tile keep their green. In light mode the teal icon is about 2:1 on its mint tile, below the 3:1 the other tiles meet; it is decorative (hidden, beside the heading's words), so WCAG 1.4.11 does not apply, and it is not in the contrast test.
- **The dashboard's Stock counts (amends D-118, D-121):** no longer three tinted squares but **one compact row in a white card** (`bg-surface`, the card border), three cells divided by hairlines, side by side at every width, like the Low stock list's rows. Each cell: a small icon tile in its colour, the number in the page's ink, the words muted (under the number on a phone, beside it from 1024 px). Cells are 56 px on desktop and up to 82 px on a phone (two-line words), against 96 px and 160 px squares before. **Colours from the Inventory check family:** active blue (`confirm`), low indigo (new `box-indigo-*` tokens, light and dark, in the contrast and hue tests), out violet (`requests`). The Low and Out chips in the lists keep amber and rose. D-121's neutral ink (`box-ink`) and 60% edge are gone with the squares.
- **Tests:** contrast (teal buttons, indigo); the add variant; the header icon (Items teal, other sections and the sidebar tile not); the Stock row (white card, cells, colour only in the tile, ink and muted words, the colour at 0); E2E journey 16 (one row, 44 px targets, at most 84 px tall on phones and 64 px on desktop, nothing overflowing at 320 px with a wide font).
- **The Restock row** (D-126) needs no compact treatment: the owner removed the dashboard's Restock section, so the Stock row is the only count row.
- **Mutation checks (2026-10-29), caught by the unit tests:** the on-teal ink (contrast), a missing dark value for indigo, the `add` button variant's colour, the Items header icon, the Stock row's white card, the number's neutral ink, the 44 px cell height, and low stock's indigo accent. **Not caught by any unit test:** the header Add item button's teal (P5; journey 16 and the review shots show it, but nothing asserts its colour).

### D-123 — CI costs less per run, with the same checks (owner, 2026-10-29)

**Workflow and docs only; no app code.** GitHub Actions was at 90% of the free 2,000 minutes a month.

- **Docs-only changes skip CI.** `ci.yml` runs on pull requests and pushes to `main` only when something outside `docs/**` changes (`paths:` with `'**'`, `'!docs/**'`, then two files put back). **Not every `*.md` file is skipped, as first asked:** Prettier checks Markdown outside `docs/` (README.md, CLAUDE.md; `docs/` is in `.prettierignore`), and `tests/integration/emulator-isolation.test.ts` reads the ports tables in README.md, `docs/ENVIRONMENT_SETUP.md` and `docs/TEST_STRATEGY.md`. Skipping those would let a broken format or ports table reach `main` unchecked. **If a test ever reads another file under `docs/`, add it to both `paths:` lists.**
- **The emulator suite and E2E share one job** (`emulators-e2e`). Both need the same checkout, pnpm install, Java 21, functions build and emulator JARs; one runner sets them up once, and the job is rounded up to a minute once instead of twice. E2E runs even if the emulator suite fails (`!cancelled()` and a successful install), so a run still reports both; the rules coverage is uploaded the same way, and the E2E screenshots when E2E fails. Timeout 50 minutes (30 + 20 before); 75 since 2026-11-10 (D-172). **Cost:** the two run one after the other, so the run takes longer from push to result. The checks job stays separate and in parallel: it is the quick signal.
- **Not merged, and why:** the checks job builds the web app for production and E2E builds it for the test emulators, with different settings, so neither build can serve the other. Gating the emulator job on the checks (`needs:`) would save minutes only on failing runs and add the checks' time to every run.
- **Caches:** the pnpm store was already cached (`setup-node` `cache: pnpm`). The **Firebase emulator JARs** (about 190 MB, downloaded on each first start) are now cached in `~/.cache/firebase/emulators`, keyed on the runner OS and the pinned firebase-tools version, which decides the JAR versions. **No Playwright browser is cached because none is downloaded:** `playwright-core` drives the runner's Google Chrome (D-045).
- **`actions/cache` (new action):** v5.1.0, pinned by full commit SHA `caa296126883cff596d87d8935842f9db880ef25` (committed 2026-06-26, four months old; tags `v5` and `v5.1.0` both point at it). From the `actions` organisation; runs on node24, like the other pinned actions; restores in the step and saves in the post step; needs no extra `permissions:` (it uses the job's runtime token). The only change since v5.0.5 is the `@actions/cache` 5.1.0 bump to handle read-only cache access.
- **Kept:** `cancel-in-progress` (a newer run on the same branch cancels the older), every check on pushes to `main`, the actions' pins, `permissions: contents: read`, and both artifacts.
- **Estimate and what to watch:** in the delivery report for this commit. If a pull request ever waits on "expected" checks that never start, a required status check is set on a docs-only change: make those checks not required or drop the filter for pull requests.

### D-122 — The item page's top: one white card, the stock beside the photo and name on desktop (owner, 2026-10-28)

**Web only; committed with D-124 (owner, 2026-10-29); nothing deployed.** As in the owner's reference image, then redesigned the same day ("one section, white background, one 'In stock'"):

- **One card** holds the item's top: the photo with its Photo menu and the name, SKU and status, then the stock (the quantity, Update, and "Where to order" when shown). It uses the page's card tokens (`bg-surface`: white in light mode, the card colour in dark; the card border and radius), so it matches Usage, Details and History.
- **Desktop (1024 px and up):** one row, the photo and name on the left (5 parts) and the stock on the right (7 parts), centred, with a hairline between them. **Phones:** stacked, with the hairline across the card. The order in the page is the same at every width, so screen readers and the keyboard go through it as before.
- **One "In stock":** the label above the quantity is gone; the status pill under the name says it (and says Low or Out when it is). The quantity stands alone, larger, with its unit in the muted ink; screen readers hear "Quantity:" before it. The stock part keeps its region name, "Stock".
- **Notices** (a result, "This item is archived") go under the card, at every width.
- Amends D-099's layout (and D-114's single status). Checked by E2E journey 8's shots (390 and 1280 px, light and dark) and the 14 other journeys that open the item page; no unit test, as the change is markup and CSS only.
- **Mutation checks (2026-10-29):** neither the single "In stock" (the label coming back above the quantity) nor the white card around the top (its background and border removed) fails a unit or E2E test; they are checked by the journey 8 review shots and by hand only (runbook §46).

### D-121 — Before slice B: stock cards in neutral ink, answers for managers, Sign out only, out of stock counted once (owner, 2026-10-28)

**Web and shared code only; no functions, rules, index or data change, nothing deployed.** The operator's REST helper learns the `>` filter for the items check (its line 5 runs the changed low count).

- **Stock cards (amends D-118):** the Active, Low-stock and Out-of-stock cards show their number and words in a neutral ink (`--color-box-ink`, #444444 light, #E2E8F0 dark; 4.5:1 or better on every tint, checked) and their 2 px border at 60% opacity. The 60% border is decorative and no longer meets D-118's 3:1 for the stock cards: the number and words carry the meaning. The Inventory check request cards keep their full accent.
- **What an answer did, in Activity → Requests (amends D-086):** each answered item says "Confirmed 12 each" (the count matched) or "Updated 10 → 12 each" (it changed), then who and when, and the person's note under it ("Note: …"), as plain text. It is read from the answer's stock movement: one `__name__ in […]` query on `stockMovements` per page of items, which every member may read. The note is still stored only on the movement and never copied. If the movements can't be read, the answer keeps its old words.
- **The bell tells managers about new answers (owner's choice: a seen-mark on this device):**
  - **What it counts:** a third kind, "N requests with new answers", leading to Activity → Requests. It is one `count()` of `confirmRequests` whose `updatedAt` is later than when this manager last opened Activity → Requests on this device (`pilotbin.requestsSeen.<uid>.<companyId>` in localStorage). Every answer updates its request.
  - **When it counts:** the first time on a device, "now" is recorded and nothing is read. Opening Requests records "now" again and clears the count.
  - **Limits:** a cancellation updates a request too, so it counts; the time is the device's clock against the server's; blocked storage shows nothing of this kind.
  - **Replaced in Phase 9** by notifications with read state on the server.
  - **Cost:** +1 aggregation per page for managers, Home included (`BELL_QUERIES` manager 4).
- **The account menu: Sign out only (amends D-105, D-106).** "My companies" and "Create another company" are gone.
  - **Still reachable:** the company list from the company name when the person has two or more companies, and creating another company on that list (or at `/companies/?create=1`).
  - **Not reachable from the header:** with one company, neither the list nor "Create another company" is.
- **An out-of-stock item counts only as out (amends D-116):** the Low-stock card counts `lowStock == true` **and `quantity > 0`**. It uses the Low stock list's own index (status, lowStock, quantity), so no new index. The dashboard's low-stock list still shows out-of-stock items, marked **Out** (owner, the same day), and so does Items → Low stock. "See all" therefore has **no number** now: the card's count would be fewer than the rows.
- **Tests:** contrast (the ink on each tint); the stock cards' classes; the Requests view's "Confirmed" / "Updated", the note as text, the fallback, and a read answered after the items arrive (a bug the E2E run found: the read was dropped on re-render); the bell's third kind, the first-time rule, the seen-mark clearing it, employees never counted, the read budget; the account menu; the counts' filters (shared, the REST body, emulator: low 1, out 3 from the fixtures); rules for the two new queries; E2E journeys 11 (header), 16 (counts, the list with Out, See all) and 17 (an answer with a note: the bell, the Requests line and note, cleared after looking).

### D-120 — Deactivating and reactivating a company (owner, 2026-10-28)

The design note (`docs/design/company-deactivation.md`) is approved with every recommended answer (questions 1–11), and three additions: reactivating a company whose trial ended while it was deactivated returns it to the trial-ended read-only state; the read-only wording says "deactivated" while deactivated and "trial ended" after reactivation (with a test); reactivation is refused with a clear message while the operator has suspended the company. Built as two slices: **A, server (built, deployed 2026-10-28; the lifecycle check 8 of 8 on `pilotbin-dev`)** and **B, web (built, not deployed)**.

- **Answers:** the status on the company document (+1 read per entitlement check); a plain confirm dialog, no typed name, no recent sign-in; employees may open a deactivated company by its address, read-only, and never see "Show deactivated companies"; the other managers learn from the banner, Activity and an event (notifications in Phase 9); no reason field; pending invites kept, acceptance refused while deactivated; the bell hidden while deactivated; a deactivated company still counts toward `maxCompaniesPerUser`; billing left to Phase 11 (Stripe); open confirm requests left open; the wording as written.
- **The status (slice A):** `companies/{cid}.status` is `'active' | 'deactivated' | 'deletion_pending'`, with `deactivation: { by, byName?, at }` only while deactivated (removed on reactivation). The membership mirror gains `companyStatus: 'active' | 'deactivated'` (optional; missing means active, so no migration).
- **The resolver:** `resolveCompanyAccess(companyStatus, subscription, now)` returns the access mode and `readOnlyReason` (`'deactivated' | 'trial' | 'billing'`, null unless read-only):
  - an operator suspension wins (`blocked`);
  - `deletion_pending` is `blocked` until Phase 8 decides;
  - `deactivated` is `read_only` for `'deactivated'` whatever the subscription says;
  - otherwise the subscription decides, and a read-only company says `'trial'` (trialing past its end, or `trial_expired`) or `'billing'`.

  Reactivating therefore returns whatever the subscription now gives: a trial that ended meanwhile is read-only for `'trial'`. `assertEntitlement` and `getEntitlement` read the company document as well (one `getAll`-style parallel read); a missing or malformed company fails closed (`INTERNAL`). `getEntitlement` returns `readOnlyReason`, and `showTrialBanner` is false while deactivated (the page shows the deactivation instead).

- **A new operation class, `lifecycle`:** allowed in `full` and `read_only`, never `blocked`. So a trial-ended company can be deactivated and reactivated, and an operator-suspended one can't (`ENTITLEMENT_BLOCKED`, which slice B words as "suspended by Pilotbin"). A new capability, `deactivate_company`, managers only.
- **Callables:** `deactivateCompany` and `reactivateCompany`, input `{ companyId }`, result `{ status, changed }`.
  - **Checks:** the wrapper checks the capability and the class, and the service re-checks both inside its transaction.
  - **Idempotent by state:** already so returns `changed: false` and writes nothing.
  - **One transaction writes:** the status and `deactivation`; the access hint from the resolver; `version + 1`; every active member's mirror; one audit entry (`company.deactivated` / `company.reactivated`, actor the manager, metadata `accessModeTo`); and one event (`company.deactivated` / `company.reactivated` at `company_<kind>_<ms>`, payload `{ companyId, byUid }`, for the Phase 9 dispatcher).
  - **Concurrency:** two managers deactivating at once write once.
  - **Phase 8:** refused when `deletion_pending`.
- **Unchanged:** `acceptInvite` already refuses a company that isn't active (`INVITE_INVALID`, as for any invalid invite). `sweepTrials` still ends a deactivated company's trial (true record). The operator's extend-trial now works on a deactivated company (only `deletion_pending` is refused), and its access hint counts the company's status. **No rules or index change.**
- **Reads:** +1 per entitlement check, so +2 per write callable (wrapper and transaction) and +1 per `getEntitlement` (DATABASE_SCHEMA §7).
- **Cloud check:** `cloud-check-lifecycle` prints eight lines: the setup, the six checks of the design note, and the cleanup. It is guarded to `pilotbin-dev` and its own throwaway company, with a manager and an employee who joins by a real invite.
- **Tests:** shared (the resolver table, the trial-ended-while-deactivated sequence, suspension winning, the class policy); functions (the entitlement step with the company's status, company missing or malformed; the service's re-checks inside its transaction: suspended or demoted meanwhile, or being deleted, writes nothing); the operator (unsuspending a deactivated company leaves it read-only); emulator (both callables: roles, idempotency, the mirrors of active members only, audit and event, concurrency, read-only with the reason for both roles, writes refused, a trial-ended company deactivated, suspended refused both ways, the trial-ended sequence, an invite refused; the entitlement contract over every operation in a deactivated company; tenant isolation); the cloud check's output discipline.

- **Slice B, the web (built, not deployed):**
  - **Read-only wording names the cause:** one helper (`readOnlyText(reason, effect)`, `useReadOnlyText()`) gives "This company is deactivated, so …", "Your trial has ended, so …" or "Your subscription has ended, so …" from `getEntitlement`'s `readOnlyReason`, on every read-only notice and every disabled action's reason. A server refusal (`ENTITLEMENT_READ_ONLY`) carries no cause, so it now says only "Changes are turned off for this company right now."; the banner says why. The trial banner stands aside while deactivated and says "Your subscription has ended." for billing.
  - **The banner** (the trial banner's place): "<Company> was deactivated by <name> on <date>. Changes are turned off for everyone." (from the company document's `deactivation`); managers get **Reactivate**, employees "You can view it; changes are turned off. Ask a manager if you need it back."
  - **Settings, last:** "Deactivate company" with a plain confirm dialog ("Deactivate <Company>?" and the approved sentence; no typed name, no recent sign-in); while deactivated, **Reactivate** instead. It works in a trial-ended company too.
  - **A suspension refuses either in words:** "Pilotbin has suspended this company, so it can’t be deactivated or reactivated now. Contact support."
  - **The company list:** deactivated companies are left off. "Show deactivated companies (N)" appears only for someone who manages one (open by itself when nothing else is active), listing each with **Reactivate** and **Open** (read-only).
  - **Landing:** a deactivated company never opens by itself: one active plus deactivated ones opens the active one. An employee whose companies are all deactivated is told "Your company has been deactivated. Ask a manager if you need it back." The header's company switcher still counts every company, so the list stays reachable.
  - **The bell:** hidden while deactivated. **Activity:** "deactivated the company" and "reactivated the company".
  - **Tests:** the wording (deactivated, then trial ended after reactivating), the banner for both roles with Reactivate and a suspension refused, the trial banner standing aside, Settings' dialog and both actions, the company list, the landing, the bell hidden, Activity's words; E2E journey 19 at 390 and 1280 px, light and dark.

### D-144 — Phase 7 slice 4: preview and saved mappings, the server (owner, 2026-11-02)

Server only, no screens (slice 6). Built from `docs/design/phase-7-import.md` §5–§6, §9–§13 and §16 (D-133, D-140, D-142, D-143).

- **`runPreview({ companyId, jobId, requestId, config })`** (class `write`, `import_data`, 1 GiB and 120 s like `startParse`; `runPreviewPerHourPerUser`, failing closed without it). `config` is the sheet, the header row, the mapping and every option; **`quantityMode` is required by the input schema, with no default** (§17 Q2). The job must be at the Columns step (`needs_mapping`) or have a preview (`preview_ready`, to change options); otherwise `IMPORT_NOT_READY`.
  - **Like a parse:** a first transaction moves the job to `validating` (and counts the call); the sheet is read again with slice 2's reader, every row normalized with `normalizeImportRow` and classified with `classifyImportRows` (New, Updated, No change, Problem) outside it; a last transaction stores the result only if the job is still in that same preview (a cancel meanwhile stands). A refusal (the file, too many rows, a mapping outside the sheet) takes the job back to `needs_mapping` and is thrown; a retry of the request that made the current preview returns it and counts nothing; a preview that stopped midway runs again after 150 seconds.
  - **Nothing is written to items, references, costs or anything else of the company's** (tested by counting, in the unit and emulator tests).
  - **Blank cells keep what's there; a duplicate in the file makes every copy a Problem; units never change on an existing item; an archived match is a Problem** (slice 1's rules, through the real callable).
  - **Updated rows keep `baseVersion` and `baseQuantity`** (the item's `version` and `quantity` at the preview), for slice 5's "Changed meanwhile". Unit cost is a target; "Order up to" is not (D-136).
  - **The lookups (plain reads, outside any transaction):** items by `skuLower` (`in`, 30 at a time), then by `nameLower` for rows without a SKU, or whose SKU matched nothing when matching by name (any status); their unit costs only when Unit cost is mapped; the categories, suppliers and locations the rows name (`nameLower in …`) and each named kind's `count()`; the custom fields; the company's units and stock setting. **No new index:** single-field `in` queries.
  - **What it stores:** row documents `rows/{create|update|unchanged|problem}_{nnnn}`, at most **50 rows** each and closed early before **700 KB** (a row can carry 2,000 characters of description and 25 custom texts; 50 such rows would pass Firestore's 1 MiB). Each row holds its row number, the mapped cells (trimmed to 150 characters for display), its diff, what it writes, its matched item, `baseVersion`, `baseQuantity` and its problems; "Also in rows …" keeps 20 row numbers and the count of all. A rerun replaces an earlier preview's outcome documents (the sheet previews stay). On the job: `status: preview_ready`, `config`, `previewAt`, `previewRequestId`, and the summary (counts per outcome, new references by kind, quantity changes, documents per outcome, rows read, column names, formula cells without a value, `decimalAsk` when a number reads either way, `planRoom`: how many more items the plan allows, and the report's row count).
  - **The problem report** `importFiles/{cid}/{jobId}/problems.csv`: every row with problems, its original cells under the file's headers, every cell neutralized (slice 1's builder). **Bounded at 2 MB** (D-144): a hostile file's cells could make it far larger, and the download returns it in one response (§17 Q10); past the limit it stops at a whole row and its last line says how many rows were left out ("… more rows with problems aren’t listed: the report is limited in size. Fix these and run the preview again.").
- **`downloadImportReport({ companyId, jobId, requestId })`:** class **`read`** (a read-only company can still download what its preview found, §9), `import_data`, `downloadImportReportPerHourPerUser` (failing closed), audited (`import.report_downloaded`, the job and the row count). Returns `{ fileName: import-problems-YYYY-MM-DD.csv (the company's day), csv }`; never a link, never the uploaded file's name. No report (no problems): `ENTRY_NOT_FOUND`.
- **Saved mappings:** `saveImportTemplate({ companyId, requestId, templateId?, name, mapping, headerSignature, matchKey })` saves a new one (its ID from the uid and requestId, so a retry finds it) or, with `templateId`, renames or remaps one; `deleteImportTemplate({ companyId, requestId, templateId })` hard-deletes one (`deleted: false` when it's gone). Both class `write`, `import_data`, audited (`import.template_saved`, `import.template_deleted`). At most **20** a company (`TEMPLATE_LIMIT_REACHED`; the transaction reads them all, so two saves at once for the last place make one); names unique ignoring case (`NAME_TAKEN`); a template never holds a quantity mode. **Listing is through the rules** (managers read, at most 20, no index, slice 3's rule); the screens offer the one whose `headerSignature` matches (`suggestMapping`). The signature is now checked as slice 1 makes it (`h1-` and 16 hex digits).
- **No new refusal codes:** the slice uses `IMPORT_NOT_READY`, `IMPORT_MAPPING_INVALID`, `IMPORT_TOO_MANY_ROWS` and the file refusals (slice 3), `TEMPLATE_LIMIT_REACHED`, and the existing `NAME_TAKEN`, `ENTRY_NOT_FOUND` and `UPLOAD_EXPIRED`. The web maps the last two for imports ("You already have a mapping with that name. Choose another name.", "That import or mapping no longer exists. Reload the page.").
- **No rules change:** slice 3's read rules cover the row documents and templates. Rules tests added: the saved-mappings list (managers only, not across companies).
- **Read and write cost of a 5,000-row preview** (the lookups measured in `preview.test.ts` with Firestore's billing: a query is at least one read):

  | File                                                     | Reads                                                                                                                                                                                                                                                               | Writes                                                                                                                         |
  | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
  | 5,000 new rows with SKUs and one supplier                | ~192: 10 in the first transaction, 171 lookups (167 SKU queries, the supplier and its count, the fields, the company), ~10 to list the row documents, 1 at the end                                                                                                  | 105: 100 row documents, the job, the lock and the rate counter, the job and lock again at the end                              |
  | 5,000 new rows matched by name                           | ~190 (169 lookups)                                                                                                                                                                                                                                                  | 105                                                                                                                            |
  | 5,000 rows all matching existing items, Unit cost mapped | ~10,024 (5,000 items, 5,000 costs)                                                                                                                                                                                                                                  | 105                                                                                                                            |
  | the same without Unit cost mapped                        | ~5,024                                                                                                                                                                                                                                                              | 105                                                                                                                            |
  | **Worst case**                                           | about **2,600 + 3 × the company's items**: 334 item queries (every SKU unmatched, matching by name), 501 reference queries and up to 1,500 references found, 100 custom fields, every item returned by both queries and its cost read; **~17,600** with 5,000 items | up to ~2,000: documents close early at 700 KB, so very long rows can need ~1,000 documents, plus deleting an earlier preview's |

  A rerun costs the same, plus deleting the earlier documents. The report is a Storage write, not a Firestore one.

- **Tests:** the preview's unit tests (20, in-memory Firestore and lookups: outcomes and row documents, no item written, `baseVersion`/`baseQuantity`, blank cells, the quantity modes, duplicates, archived matches and unit changes, the report and its 2 MB bound, 50 rows a document and the 700 KB close, reruns and retries, the plan's room, the decimal question, every refusal, a cancel during the preview, a stopped preview, and the three cost measurements); the templates' (8); `integration/imports.test.ts` now 76 (a preview over the wire against a real item, the report download and its read-only case, the template list through the rules, two saves at once for the last place, and the standard battery for all four callables); tenant isolation and the entitlement contract with the four callables; the rules' saved-mappings list; the shared schemas and the bounded report; the web's two new messages.
- **Mutation checks: 14 of 14 caught.** From the note's §15: `set` defaulted on the server (1); a blank cell clearing a field (3); an employee previewing, saving or deleting a mapping (4); the report's neutralization removed (7); `baseVersion` not recorded (8); the first duplicate winning (14); a unit changed on an existing item, an archived match updated (15). Extras: the template limit and name uniqueness unchecked, a preview stored over a cancel, a retried preview counted and read again. Not this slice's: 2, 5, 6, 9–13, 16–18 (the commit, slice 5, or the reader, slice 2).
- **Cloud check:** `cloud-check-imports` gains two lines after the parse (CLOUD_DEV_RUNBOOK §56.4): the preview (two New rows, the row document read by the manager through the rules, no item) and the mappings (saved, listed by the manager through the rules, refused to the employee, deleted). Nine lines in all.

### D-143 — Phase 7 slice 3: upload and parse, the server (owner, 2026-11-02)

Server only: rules, schemas, three callables, config keys, a cloud check. No screens (slice 6). Built from `docs/design/phase-7-import.md` §4, §9–§11, §13 and §16 (D-133, D-140, D-142).

- **Schemas (`packages/shared/src/schemas/imports.ts`):** `importJobs/{jobId}` with every status (`paused` included), the file, the sheet list, the config (`quantityMode` required, no default), `progress` as §10 (`nextDoc, docsTotal, applied, skipped, conflicts, failed, pausedReason?`), `errorCode`; `meta/importLock` (`{ jobId, until }`, server-only); `uploadIntents` is now a union by `kind`: `item_photo` as before, or `import_source` (`jobId`, `maxBytes` ≤ 5 MB, `contentType` fixed by the kind: the xlsx type or `text/csv`). `importTemplates` gets its schema and read rule now (the registry and the rules tests need one); slice 4 writes it.
- **Where the previews live (a choice the note left open):** not on the job. Ten sheets × 20 rows × 50 cells of up to 2,001 characters can pass Firestore's 1 MiB, so each previewed sheet has its own document, `importJobs/{jobId}/rows/sheet_0001`…`sheet_0010` (the outcome prefixes of slice 4 stay free), with text trimmed to 150 characters for display. The job keeps the sheet list: name, estimated rows and columns, the detected header row (1-based), formula cells with no value, and whether it was previewed.
- **Rules (tests first):** Firestore: `importJobs`, their `rows` and `importTemplates` read by active managers only; no client writes; collection-group reads denied by the default; the lock unreadable (`meta` stays `usage` only). Storage: `importFiles/{cid}/{jobId}/source`, `create` only, for an active **manager** (the membership read, which holds the role) with the intent at `uploadIntents/{jobId}`: kind `import_source`, made for this uid, unused, unexpired, size ≤ `maxBytes`, content type equal to the intent's. Two Firestore reads, as for photos. No reads, updates, deletes or lists of `importFiles/**` for anyone. SECURITY §6.1's `companies/{cid}/imports/…` becomes the top-level `importFiles/` (one lifecycle rule by prefix, as `staging/`, D-094).
- **The callables (class `write`, capability `import_data`, already never switchable; the standard pipeline; every check again inside the transaction):**
  - **`createImportJob({ companyId, requestId, fileName, sizeBytes, kind })`:** one transaction makes the job (`uploaded`, 24 hours to live), the intent (10 minutes) and the lock. The job ID comes from (company, uid, requestId), so a retry returns the same job and counts nothing. Refusals: `IMPORT_IN_PROGRESS` with `{ jobId }` (the fourth code allowed a detail) while another job holds the lock; `IMPORT_FILE_TOO_LARGE` over the plan's cap (never above 5 MB); `RATE_LIMITED`; `INTERNAL` without its rate-limit key (fails closed, as D-125).
  - **The lock:** held while its job is open and within its 24 hours, or committing or paused (only their end frees it, slice 5). An open job past its 24 hours is marked `expired` by the next `createImportJob`, which takes the lock. Every step moves the job's `expiresAt` and the lock's `until` on (24 hours of no activity, §17 Q16). Released when a job fails, is cancelled or expires; a job never frees another job's lock.
  - **`startParse({ companyId, jobId, requestId })`** (1 GiB, 120 s; a new `runtime` option of `defineCallable`): the file must be in Storage first (before that: `INVALID_INPUT`, the intent untouched; once the intent has expired with no file: `failed`, `UPLOAD_EXPIRED`). A first transaction uses up the intent and sets `parsing`; the file is read outside it with slice 2's `inspectImportFile` (60 s budget); a second transaction stores the result only if the job is still in that same parse (a cancel meanwhile stands): `needs_mapping` with the sheets and previews, or `failed` with the refusal's code, the lock freed and the file deleted. Called again it returns the state; a parse that stopped midway (the function ended) runs again after 150 seconds.
  - **`cancelImport({ companyId, jobId, requestId })`:** any open job, or a paused one; the intent used up, the lock freed, `import.cancelled` audited (job ID and file kind), then the source and the report deleted. Again: the same state. A running commit or an ended job: `IMPORT_NOT_READY`. Another company's job ID is `ENTRY_NOT_FOUND` in every step.
  - **Reader addition:** a sheet name over 100 characters (Excel allows 31) refuses the file as unsafe (`sheet_name`), so the job document stays bounded.
- **Errors:** the 12 refusal codes join the thrown `ErrorCode` list (server HTTPS codes; the cloud checks' allowlist), and the web maps them to their plain messages (`apps/web/features/imports/import-messages.ts`: the refusal's own words from `importRefusalMessage`, "Only managers can import.", the read-only refusal; a stored `errorCode` reads the same). `readOnlyText(reason, 'import')`: "This company is deactivated, so importing is turned off."
- **Config:** `platformConfig.rateLimits` gains `createImportJobPerHourPerUser` 10, `runPreviewPerHourPerUser` 30, `commitImportPerHourPerUser` 5, `downloadImportReportPerHourPerUser` 30 (optional in the schema; each callable refuses without its own; only the first is used in slice 3). The plans' import values (trial 10 MB, business 25 MB and 20,000 rows) are not reseeded: the code's 5 MB and 5,000 ceilings apply anyway (§17 Q1).
- **Storage prefixes:** `companyStoragePrefixes` now names `importFiles/{cid}/` too, so Phase 8's company deletion and the cloud checks' cleanup cover it.
- **Tests:** rules first: the new Firestore and Storage cases failed against the old rules (13 failures) and pass with the new ones (all five rules files, 1,591, the coverage gate included); the service's unit tests (27, in-memory Firestore: the lock, retries, caps, the parse, a cancel during the read, a stopped parse); `integration/imports.test.ts` (41: real uploads to the Storage emulator, the lock under two calls at once, and the standard battery for each callable); the three callables in tenant isolation and the entitlement contract; the shared schemas (`imports.test.ts`) and the web messages (`import-messages.test.ts`).
- **Mutation checks: 15 of 15 caught.** The owner's: an employee creating a job, or calling startParse or cancelImport (the capability opened to every member); the Storage rule without the manager check, or without the kind check; the lock not released, or not checked; a retry with the same requestId making a second job; a status moved without its transaction's check (startParse's result stored over a cancel, startParse not checking the status before moving it, cancelImport moving an ended job). Extras: the intent not used up, the declared size unchecked, a refused file kept, the photo service taking an import intent.
- **Cloud check:** `cloud-check-imports` (CLOUD_DEV_RUNBOOK §55): a manager's xlsx parsed with its sheet listed and the intent used up; the employee refused by the callable and by Storage; a second job refused with the open one named; cancel deleting the source and freeing the lock; a zip bomb refused with `IMPORT_FILE_UNSAFE`, its file deleted. Its files are built at run time (`operator/import-fixtures.ts`, read by the real reader in its test).

### D-142 — Phase 7 slice 2: the import readers, and their three dependencies (owner, 2026-11-02)

Functions only; nothing calls the readers yet (slice 3's callables will); no deploy.

- **Dependencies (owner's yes on the slice 2 report):** devDependencies of `functions`, pinned exactly, **bundled into `lib/`** like zod, so the deployed `package.json` still lists only firebase-functions and firebase-admin. No install scripts anywhere (`allowBuilds` unchanged); no `minimumReleaseAgeExclude` written; pnpm's supply-chain check passed. The lockfile gained six packages:

  | Package          | Version (published) | Licence       | Integrity (sha512) | Depends on                  |
  | ---------------- | ------------------- | ------------- | ------------------ | --------------------------- |
  | yauzl            | 3.4.0 (2026-06-07)  | MIT           | `jIH9yLR9…cJuDw==` | pend 1.2.0 (MIT)            |
  | sax              | 1.6.1 (2026-07-24)  | BlueOak-1.0.0 | `42tBVwLW…Su64Q==` | —                           |
  | papaparse        | 5.7.0 (2026-08-24)  | MIT           | `qBGxg/7Q…/+6RA==` | —                           |
  | @types/yauzl     | 3.4.0               | MIT           | `NRPn5w6h…KKBAw==` | @types/node (already there) |
  | @types/papaparse | 5.5.2               | MIT           | `gFnFp/JM…qWliA==` | @types/node (already there) |
  | pend             | 1.2.0               | MIT           | `F3asv42U…cHXLg==` | —                           |
  - **sax, not saxes:** saxes' repository is archived (last release 2021), which the guide rules out for parsing untrusted input. sax with `strictEntities` expands only the five XML entities and numeric references; nothing declared in a DTD, ever. A short local declaration (`reader/sax.d.ts`) types it; `@types/sax` describes an older version. exceljs is not used.
  - **Tarballs against their source:** each published tarball's files are byte-identical to the repository at its version's tag (yauzl `3.4.0`, sax `v1.6.1`, papaparse `5.7.0`, each tag at the tarball's `gitHead`). No repo licence policy exists; nothing blocks BlueOak-1.0.0 (permissive, OSI-approved).

- **The reader's rules (the owner's answers):** workbook-level external relationships refuse the file, sheets' relationships are never read (their hyperlinks are fine); entries under 1 MB are exempt from the 100× ratio, the 100 MB total still applies; a cell keeps 2,001 characters and only a cell over 32,767 refuses the file; line breaks are kept (`\r\n` becomes `\n`); a sheet's size in the list is its declared dimension, unknown when absent. **The owner's three additions:** any XML part that isn't UTF-8 (another byte-order mark, UTF-16 without one, another declared encoding) is unsafe, and the DOCTYPE/ENTITY scan ignores case; an Excel error cell is its text (`#N/A`), never blank; formula cells with no stored value are counted in the result.
- **What's built (`functions/src/features/imports/reader/`):** the file's kind by its bytes (ZIP, an old `.xls`, a password-protected xlsx); the ZIP checks before inflating (entries, names, method, encryption, total, ratio, local headers, overlap) and counted inflation; the XML layer (UTF-8, the scan across chunks, strict sax, depth 64); the xlsx reader (content types, package and workbook relationships, workbook, shared strings, date styles, the sheet streamed with an early stop); the CSV reader (UTF-8 only, no NUL, delimiter from 20 lines, 64 KB records, 50 columns, the row cap); the 60 s and 60 M-character budget. Refusals are `ImportReadError` with a refusal code and a reason.
- **Tests:** 75 (valid xlsx and CSV; every hostile fixture refused with its own code and reason within 15 s, the big ones under 300 MB of heap). Fixtures are generated at test time by `reader/fixtures.testkit.ts` (TEST_STRATEGY §7 updated, and its "default is `set`" corrected to "no default").
- **Mutation checks: 16 of 17 caught.** The owner's eight (ratio, DOCTYPE, overlap, entry cap, formula text, error cells, the 64 KB line cap, the shared-string index) are all caught. The survivor is the parser's own DOCTYPE refusal removed while the byte scan stays: the two are defence in depth, and the scan always refuses first. **Closed 2026-11-02:** `createXmlParser` (the sax layer of `parseXmlPart`) is exported, and a test feeds it a DOCTYPE directly, so removing that refusal now fails two tests (17 of 17).

### D-140 — Phase 7 slice 1: the import's shared foundations (owner, 2026-11-01)

`packages/shared` only: no functions, rules, screens, config or dependencies. Built from `docs/design/phase-7-import.md` (D-133, with D-136's amendments).

- **What's built (`packages/shared/src/import/`):** cells and parsing (numbers in both decimal styles, thousands only in the chosen style, decimals counted from what was typed so nothing is ever rounded; money through the shared helper; dates; yes/no; `decimalStyleOf`, which asks when a value reads both ways); header detection in the first 20 rows; the English synonym table; `suggestMapping` (a matching template wins); template signatures; row normalization; classification (New, Updated, No change, Problem) with the per-field diff and what each row would write; the problem report with formula neutralization; the row problems and their sentences.
- **The refusal codes** (`IMPORT_FILE_TYPE` … `TEMPLATE_LIMIT_REACHED`) live in `packages/shared/src/errors/import-codes.ts` with their messages and the hard caps (`importCaps`: a plan only lowers 5 MB and 5,000 rows). They join the thrown `ErrorCode` list in slice 3: that list is mapped in functions and the web, which this slice doesn't touch.
- **Choices the note left open, settled here:**
  - **A row's SKU always matches first.** A row carrying an archived item's SKU is that item ("Archived; restore it first"), and one carrying another item's SKU updates that item, even when matching by name. So `ROW_SKU_TAKEN_ARCHIVED` can't arise in the preview; it stays for the commit. A SKU in another case is the same SKU: no change.
  - **Name matching counts active items:** two active items with the name is a Problem; one active and one archived matches the active one; only archived ones is "Archived".
  - **Decimals on an existing item** that differ are a Problem (`ROW_UNIT_CHANGE`, "decimals can't change"), never silently ignored.
  - **The decimal separator:** besides asking on "1,500"/"1.500" (§6), the values themselves decide when they can ("2,5" is a comma; "2.5" a point); two that disagree also ask. Nothing tells: a point.
  - **xlsx numbers** read as Excel shows them (15 significant digits), so a stored 0.30000000000000004 is 0.3; that is Excel's precision, not rounding.
  - **An unknown unit's words** point to how units are added today (an item's Unit → Other, D-070), not the note's "Settings → Units", which no longer exists.
  - **A new item in `add` mode** starts at the amount added; in `ignore` mode it starts at 0.
- **Tests:** 84 unit tests over synthetic fixtures (`import-fixtures.ts`); the words are checked for "conflict" and "error". **Mutation checks: 16 of 16 caught** (§15's 1, 3, 7, 14, 15, the float unit cost, and six more).

### D-139 — The item page on a phone: Details under Restock, Usage last; no line under Unit cost (owner, 2026-11-01)

Web only; amends D-129's phone order and D-136 §5's Unit cost description.

- **On a phone (below 1024 px):** the dark item card, then **Restock, Details, History, Usage** (was Restock, Usage, History, Details). The markup follows this order, so screen readers and keyboards read it as a phone shows it. From 1024 px nothing moves: History is the wide left column, and Restock, Usage and Details keep their places on the right (each has its own grid position).
- **Unit cost** on Add and Edit item has no line under it (the note's "What you pay for one {unit}. Only managers can see it unless you let employees." is gone); screen readers still hear its currency.
- **Boxed fields' focus ring:** Starting quantity, Minimum and Unit cost drew a second ring inside their box, over the "each" or "$" (the global `:focus-visible` rule is unlayered and beat the input's `outline-none`). The box now draws the one two-tone ring, and the input none.

### D-138 — Employees' switchable actions wait for the company's switches (owner, 2026-11-01)

A follow-up to D-135, web only.

- **The flaw it fixes:** until the company's switches loaded, the screens used the defaults, so an employee whose company had turned an action off saw it for a moment, and then it disappeared. Journey 23 caught this on a phone.
- **The rule:** for an employee, "not loaded yet" (and "the company document can't be read") now means **off** for every switchable action. That covers Add item and Duplicate, Edit, Minimum, Add custom field, Receive delivery, the arriving question, and the unit-cost row once it exists. It lives in one place: `canDo` in `apps/web/features/company/employee-access.ts`.
- **No "off" lines while loading either:** "Ask a manager to add items." and "A manager records deliveries…" wait until the switches are known (`switchesKnown`). Add item and Edit show their loading line instead of the "off" notice. The Update dialog's "not known" state asks nothing and says nothing.
- **Managers are never limited by a switch,** so they see everything at once.
- **Tests:** a test of every capability while loading; each screen while loading, for an employee and for a manager; journey 23's wait is removed, so it checks at once again.

### D-137 — Polish: the arrival date only, "Reorder up to" off the screens, restock steps in History (owner, 2026-11-01)

Web, tests and one approved index; no functions, rules or config.

- **Arrival date only:** Mark as ordered and Change arrival date ask for a date; every display shows the date only, an older order's stored time included.
  - **No server change was needed:** without a time, `overdueFromMs` makes an order overdue at the next day's start in the company's zone, and the overdue counts and the bell read only `overdueFrom`.
  - **The same date again** in Change arrival date sends nothing, so it never removes an older order's time or counts as a change.
- **"Reorder up to" (D-136 slice A1):** gone from Add/Edit item, the item page, Duplicate's copy and Settings. Switch 3 is "Set the minimum". "How many to order" starts empty, and `suggestedQuantity` is removed, so a manager's Mark as ordered amount for an item nobody reported starts empty too. Stored values stay, and the server still accepts the field: refusing it is slice A2.
- **Restock steps in History, every member:**
  - **The chip:** a **Restock** chip, and the steps under All. They read: reported, followed up, ordered (with its date), arrival date changed, received (partial or complete; a close at 0), not ordered, withdrawn, cancelled, closed when archived.
  - **How they're read:** the item's reports newest first, on one new composite index `purchaseRequests (itemId ↑, createdAt ↓)` (52 → 53; the owner approved it, and my earlier "60 → 61" counted the 8 field overrides by mistake). Five reports at a time, and each report's steps (≤ 52) only until a page of 25 steps is filled. Time order holds because an item has one open report at a time (D-125).
  - **Filters:** "Only mine" and the dates apply to one report's steps; the reports query takes the range's end, and reading stops at the first report that ended before the range.
  - **Never shown:** the note is never read into an entry or shown. Restock words only. A step has no Correct button.
  - **Duplicates:** under All a delivery with a quantity is left out, because its stock change already says it.
  - **A failed read:** under All, a failed restock read (the index still building, say) leaves the steps out instead of failing History; the Restock chip shows the failure.
  - **Reads:** an item never reported costs 1 read; otherwise about 30–60 a page.
- **Mutation checks:** 13 of 13 caught. One survived at first (a restock step offered for correction): the test now renders a manager who can correct, beside a correctable change.

### D-136 — Unit cost, currency and usage analytics: the design approved (owner, 2026-11-01)

The owner approved `docs/design/unit-cost-and-analytics.md`, with every recommendation in its §17 accepted. **Part A** (unit cost, currency, the sixth switch, "Reorder up to" removed) comes **before Phase 7 slice 1**; **Part B** (usage analytics) comes **after Phase 8**. Nothing is built yet.

- **Unit cost:** optional, integer minor units, in a manager-only `itemCosts/{itemId}` with an append-only history (≤ 500 changes, `COST_HISTORY_FULL`); ≤ 1,000,000.00. Entered and changed by managers only (never switchable) through `createItem`/`updateItem` in the item's transaction. Audited without values (`item.cost_changed`: added, changed or removed).
- **Duplicate (owner's addition):** copies the unit cost for managers only; an employee's copy has none.
- **The sixth switch, "See item costs":** off by default, view only. Enforced by the first rule that reads a switch, whose default is pinned to `EMPLOYEE_SWITCH_DEFAULTS` by a test. +1 billed read per employee cost read.
- **Currency:** `settings.currency`, USD by default; USD, CAD, EUR, GBP, AUD, NZD, MXN, INR, CHF, AED (all two decimals). Changeable any time, with no warning and no lock, and never converted: costs carry no currency of their own. One plain line under the setting says so.
- **"Reorder up to":** off every screen; stored values and the schema field stay. Report low stock's "How many to order" starts empty. Switch 3 becomes **"Set the minimum"**. After the web change is running, the server refuses new `reorderTarget` values (slice A2).
- **Import and export:** Unit cost is a Phase 7 mapping target (the Phase 7 note is amended: "Order up to" removed, `ROW_COST_INVALID`) and an export column.
- **Part B:**
  - **Cost at the time:** a manager-only `movementCosts/{movementId}` per priced movement.
  - **Monthly totals:** manager-only `usageMonths/{itemId}_{YYYY-MM}`, with daily amounts, written in the stock transaction. The company's month total is a `sum()` aggregation over them (no per-company documents, no shards).
  - **The rules for counting:** corrections count in the original month at its remembered cost; imports count in neither; months use the company's zone; a month keeps its first currency.
  - **Screens:** the item page's chart and "Show on dashboard" (10 pins, `PIN_LIMIT_REACHED`); the managers' dashboard "Total material costs".
  - **Also:** a backfill script; plan flags `analytics` and `analyticsYears` seeded and not enforced.
- **Slices:** Part A A1–A4, about 7.5 days; Part B B1–B6, about 14 days.
- **Slice A1** is D-137.
- **Slice A2 (built, not deployed): the server and the shared reader, no screens.**
  - **Money** (`packages/shared/src/money/`): the ten currencies, `parseMoney` (on the digits, never floats; a third decimal, a negative or more than 1,000,000.00 refused, never rounded; the decimal comma only when chosen) and `formatMoney` (`Intl`, whole minor units only).
  - **Reader before writer:** `settings.currency` (missing is USD) and `settings.employees.seeItemCosts` (missing is off; `EMPLOYEE_SWITCH_DEFAULTS.seeItemCosts` is `false`) are optional keys of the strict company schema, read by server and web. **Nothing writes them yet** (A3). The switches writer still takes exactly the five action switches, so Settings' save now sends only those five (it would otherwise send the sixth and be refused).
  - **Documents:** `itemCosts/{itemId}` `{ unitCostMinor, updatedAt, updatedBy, version }`; its history is **`costHistory`** (not the draft's `history`: collection names are unique, D-109), entries `0001`…`0500` `{ unitCostMinor | null, currency, at, by }`.
  - **Rules:** `itemCosts` read by active managers, and by active members only while `seeItemCosts` is exactly `true` (`costsVisible`, the first rule that reads a switch; its default literal is pinned to the constant by `switch-rule.test.ts`); `costHistory` managers only; no client writes; collection-group reads refused. No index.
  - **createItem / updateItem:** an optional `unitCost` (minor units; `null` clears on update; missing leaves it alone), written in the item's transaction with a history entry and an `item.cost_changed` audit (`{ name, cost: 'added' | 'changed' | 'removed' }`, never the amount). From anyone but a manager: `PERMISSION_DENIED` (`cost_managers_only`), whatever the switches; `manage_item_costs` joins the never-switchable list. A cost change alone bumps the item's version (so an open form sees it) without an `item.updated` entry. The 501st change is `COST_HISTORY_FULL` (counted with one `count()` read). Duplicate's copy carries a manager's cost through `createItem` (A3 wires the screen).
  - **"Reorder up to" refused:** both input schemas no longer have `reorderTarget`, so sending it is `INVALID_INPUT`; stored values stay and are never cleared by an edit.
  - **`cloud-check-items`:** lines 26 (unit cost, read back through the rules as the manager; the employee's read and own cost refused) and 27 ("Reorder up to" refused): **29 lines** with the cleanup line.
  - **Mutation checks (note §8, 1–8 and 11, plus the Settings save):** 21 of 22 caught, with the rules suite and the pin test each catching the default flipped and `!= false`. The one survivor is the control for 11: with the pin test removed, nothing else in the shared suite notices the rule's default drifting (the rules suite still does), which is why the pin test exists.
  - **Rollout:** rules → functions → restart the web (runbook §53).
- **Slice A3 (built, not deployed): the writer and the screens.**
  - **`updateCompanySettings`** takes `currency` (audited `currencyFrom`/`currencyTo`, codes only; USD over nothing stored is no change) and the sixth switch (`employees_seeItemCosts: 'on' | 'off'`). Every save that changes a switch stores all six; a save without the sixth (a web app older than A3) keeps what is in force, so the rollout can't turn it off.
  - **Settings:** **Currency**, its own section right under Company profile (the profile is `updateCompany`, the currency `updateCompanySettings`, so one Save never calls both): the ten by name ("Canadian dollar (CAD)") and "Costs already entered keep their numbers; they aren't converted." **What employees can do** ends with **See item costs**, off by default; Settings sends all six. A read-only company shows it off, with the page's reason.
  - **Add and Edit item (managers only):** **Unit cost** in the Stock row, after the quantities: the currency's symbol inside the box ("$", "CA$", "€"), no line under it (the owner removed the note's "What you pay for one {unit}…" after A3), read with a dot for decimals like every number on the form ("12,50" is "Enter an amount, like 12.50."), at most 2 decimals and never rounded. Clearing it removes the cost (`null`). A manager's Edit waits for the cost, so a save can never clear a cost it hadn't seen. Employees never see, read or send it.
  - **Duplicate:** a manager's copy reads the source's cost (one more read) and carries it; if that read fails, the notice says the cost wasn't copied. An employee's copy never reads a cost.
  - **The item page:** Details' **Unit cost** "$12.50 per box", for managers ("—" with Edit when empty), and for employees only while "See item costs" is on and there is a cost, live both ways. Nothing cost-related before the switches load (D-138, `canSeeCosts`); the listener runs only then and treats a refused read as nothing to show. Never in the Items list.
  - **Money is written `en-US` style** ("$12.50", "CA$12.50"), as the note's examples; `en-CA` would write USD as "US$".
  - **Activity:** "added a unit cost to “Cyan ink”" (changed, removed), "changed the currency from USD to CAD", "let employees see item costs" / "stopped employees seeing item costs".
  - **Tests:** every state of the field, the row and Settings; journey 24 at 390 and 1280 px, light and dark. Journeys 2, 3 and 23 adjusted (seven switches; "Unit" and "Edit" matched exactly, since the forms now have "Unit cost" and the row's "Edit the unit cost").
  - **Mutation checks (§8 7–10, and seven more):** 14 of 14 caught. Two survived at first: the form's float parsing, because the tests' amounts happened to be exact in floating point (now 1.15 and 0.29 too), and "How many to order" prefilled, which mutated a value the sheet resets on opening (the reset itself is caught).
  - **`cloud-check-items`:** line 28, "See item costs" on through the real callable, the employee reads the cost through the rules, off again and refused; line 25 expects six stored switches. **30 lines** with the cleanup line.
  - **Rollout:** functions → restart the web (runbook §54). No rules, index or config.

### D-135 — Employee permission switches: the design approved (owner, 2026-10-31)

The owner chose Option B: a few company-wide switches, which only managers see and change, apply to every employee of the company. The design is `docs/design/employee-permissions.md`. **Replaces D-131's fixed grants with switches that have the same defaults; amends D-077, D-097 (order link) and FR-PUR-04 as the slices land.**

**Switches and defaults** (each equals today's behaviour, so no migration):

1. **Add items:** On. Includes Duplicate.
2. **Edit item details:** Off. A new power when on: name, SKU, description, order link, category, supplier, location and custom field values. Levels only with switch 3 too. Never the unit, quantity, archiving or photos (photos stay every member's, D-094).
3. **Set low-stock levels:** On.
4. **Add custom fields:** On. Required fields stay manager-only (D-134).
5. **Receive deliveries:** On.

**Never switchable, manager-only:** archive and restore, members, settings, import and export, company profile and lifecycle, corrections, confirm requests, ordering and order cancels, Don't order, suppliers and locations, editing custom fields. **Always every member:** Update, Report low stock, Follow up, Withdraw report, photos.

**Storage and checks:**

- **Where:** optional `settings.employees` on the company document, written only by `updateCompanySettings` (managers, audited).
- **One check:** a shared resolver (`resolveCapability`) decides every switchable action. `hasCapability` accepts only non-switchable capabilities.
- **When:** the switch is applied after the company document is read in the pipeline, and again in every write transaction (`reverifyAccessInTransaction`).
- **Reads, errors and rules:** no extra reads; a switch that's off is the same `PERMISSION_DENIED`; rules unchanged.

- **Slice 1 deployed (owner, items check 26/26):**
  - **Shared:** `settings.employees` (optional; nothing writes it yet), `EMPLOYEE_SWITCH_DEFAULTS`, `employeeSwitches()`, `resolveCapability`, the matrix's switchable entries and the new `edit_item_details`, `hasCapability` typed to non-switchable capabilities, and the frozen `NEVER_SWITCHABLE` list.
  - **The pipeline:** an employee passes the membership check provisionally (`mayHoldCapability`), and `checkCompanyAccess` (the entitlement step) decides the switch from the company document it already reads, before the access mode.
  - **Transactions:** every write service now re-checks through `reverifyAccessInTransaction` (14 services). Plain `reverifyInTransaction` refuses a switchable capability.
  - **The four switched callables:** `createItem` (levels by switch), `updateItem` (now `edit_item_details`; an employee changes details only, levels only with the levels switch, never the unit or decimals), `createCustomField` (D-134), `receiveItem`.
  - **The item form** reads the switches. `cloud-check-items` expects an employee's levels to be stored, and refused once the switch is off. The stale ARCHITECTURE and runbook lines are fixed; DATABASE_SCHEMA §3.3 has the field.
  - **Mutation checks:** 25 of 25 caught, none survived. They covered a switch ignored in each of the four callables; each default flipped; `manage_catalog` made switchable, `manage_settings` given to employees, or `archiveItem` moved to a switchable capability; `required: true` allowed; unit or decimals allowed, or levels without their switch (edit and create); the transaction re-check skipping the switch (three ways); a manager limited; the denial given its own code; missing switches read as all off; the web showing levels or Add custom field with the switch off; and the membership check granting everything.
  - **Firestore and Storage rules, and the indexes, are unchanged.**

- **Slice 3 built (the employee screens, web only), not deployed:**
  - **Live:** the switches ride on the company-document listener screens already hold (`useCompanyHeader().switches`), so a manager's save reaches open screens without a reload and with no extra reads. `canDo` (`features/company/employee-access.ts`) asks the shared resolver; missing switches mean the defaults, as on the server.
  - **Hidden, not disabled, when a switch is off; read-only wins** (shown off with its reason, §6.1):
    - Add item (the Items header, the phone's +, the dashboard) and the rows' Duplicate follow "Add items". Items with no items, the dashboard's empty state and the Add item address say "Ask a manager to add items."
    - The item page's Edit follows "Edit item details": an employee gets Edit and nothing else of the managers' set.
    - Minimum and Reorder up to follow "Set low-stock levels" (on Edit, both switches).
    - Receive delivery (On order, the Restock card) follows "Receive deliveries", with "A manager records deliveries in this company." in its place.
  - **Add custom field, refined:** with "Add custom fields" off, the button becomes **Use an existing field**, so an employee can still give an item a value for a field some items have; it's gone when there are none. The "Add field" menu for fields taken off the form is the one that stays as it was.
  - **The Update dialog,** with "Receive deliveries" off, never asks "Is this the order arriving?" and says to tell a manager; Update still saves.
  - **The employee's Edit:** §3's fields only. The unit is shown as text ("Only managers change the unit."), with no Decimals.
  - **Stale saves:** a save refused (`PERMISSION_DENIED`) while the live switch is now off says "A manager has just turned this off for employees." on Add item, Edit, Receive delivery (the sheet closes) and the field panel. An open form or sheet stays as it was until Save (§8.2). The levels refusal now says "A manager has turned off setting low-stock levels for employees."
  - **Tests:** component tests for every state, on and off, the live flip and the stale saves; E2E journey 23 (two contexts, 390 and 1280 px, light and dark, deactivated).
  - **Mutation checks:** 20 of 20 caught, none survived. They covered each hidden action shown with its switch off (Add item, Duplicate, the dashboard, Edit, the edit form, the unit, the levels on Edit and on Add item, Add custom field, Receive delivery on the card and the rows); the arriving question asked with switch 5 off; a manager limited; missing switches read as all off; the stale message never shown, or shown for every refusal; read-only no longer winning; and the open field panel not kept as it was.
  - **Docs:** PRODUCT_SPEC §2 (the switch rows and a rule), FR-INV-07 and FR-PUR-04; SECURITY §3.3; ARCHITECTURE §7.3 and §12; DATABASE_SCHEMA §3.3; runbook §50.
- **Slice 2 deployed (owner).**
- **Slice 2 built (the writer):**
  - **The callable:** `updateCompanySettings` takes an optional `employees` with all five switches, managers only, versioned with `STALE_VERSION` as before. A change stores all five; saving what is already in force (the defaults over nothing stored) writes nothing.
  - **Audit:** the existing `company.settings_updated` entry, with one flat key per changed switch, **`employees_<key>: 'on' | 'off'`**. That's an underscore, not the note's dot, because audit metadata keys allow only letters, digits and `_`.
  - **Settings → "What employees can do":** five switches with their descriptions and the two fixed lines; "Applies when employees can add or edit items." under Set low-stock levels while both are off, its value untouched; off with the reason in a read-only company.
  - **Activity:** "let employees …" or "stopped employees …" for each changed switch.
  - **`cloud-check-items`** gains line 25 (27 lines with the cleanup line): a manager saves "Set low-stock levels" off, then "Add items" off, through the callable. The employee is refused each and can't save the switches; the manager is never limited; on again, the employee adds items; the audit names only the changed switches. Line 2 no longer writes the company directly.
  - **No employee screens yet (slice 3).**
  - **Mutation checks:** 12 of 12 caught, none survived. They covered an employee able to save (three ways); a default flipped; missing switches read as all off (web and server); the audit's on/off inverted, or naming unchanged switches; a save sending only the changed switches; the levels note always shown, or changing the stored value; Activity's on/off swapped.

**Owner's answers:** all 14 recommendations in the note's §16 accepted as written (switch 4 On; D-131 assumed not deployed, so slice 1 is its first deploy). There are no config changes at all, and no rate-limit key for `createCustomField`. Slices: 1 server and shared reader; 2 writer and Settings; 3 employee screens; 4 E2E and docs, about 9.5 days.

### D-134 — Required custom fields stay manager-only, enforced on the server (owner, 2026-10-31)

D-131 let every member create custom fields from the item form, and the form always sends `required: false`. The server, however, accepted `required: true` from an employee, which would make a field required on every new item for the whole company. **Decision:** `createCustomField` refuses `required: true` from anyone but a manager (`PERMISSION_DENIED`, nothing written), whatever the custom-fields switch says (D-135). Implemented in slice 1 of D-135, with tests; there is no separate slice.

### D-133 — Phase 7, import: the design approved (owner, 2026-10-31)

The owner approved `docs/design/phase-7-import.md`. Nothing is built yet; slice 1 has not started. Amends D-009's parser choice, and, as the slices land, FR-IMP-02, FR-IMP-07, SECURITY §6.1/§6.4 and ARCHITECTURE §6.3.

- **Answers:** Q1–Q8 and Q10–Q18 accepted as recommended (the note's §17). In short:
  - **Caps:** hard ceilings of 5 MB and 5,000 rows in code, which a plan can only lower.
  - **Choices:** no quantity mode preselected (Import stays off until one is chosen); existing SKU matches default to Update (Skip and "treat as problems" offered); blank cells keep what's there; unknown categories, suppliers and locations are created and listed in the preview; unknown units are a problem.
  - **Records and limits:** one `item.imported` audit entry per created or updated item; Import off while the file is over the plan's item limit.
  - **Delivery:** the problem report is returned by a callable (signed URLs come with exports in Phase 8); the commit runs through Cloud Tasks; a job pauses when the company turns read-only and resumes later.
  - **Placement and rules:** Import sits in the Items header, managers only; `add` refuses negative values; a preview is valid for 24 hours; row cleanup is deferred to Phase 8; there is no undo.
- **Q9, the parsers:** Option A, our own xlsx reader on **yauzl** and **saxes**, with **papaparse** for CSV, is approved in principle; **exceljs** (D-009's choice) is not used. Before slice 2 adds any of them, a report gives each one's exact version, licence, known advisories, install scripts and number of transitive dependencies, and nothing is added until the owner says yes. SheetJS stays excluded.
- **Estimate:** about 24 working days over seven slices, accepted.
- **Owner steps accepted:**
  - at slice 3, a bucket lifecycle rule deleting `importFiles/` after 30 days, **merged with the existing `staging/` rule, never replacing it**;
  - at slice 5, enabling the Cloud Tasks API on `pilotbin-dev`.

### D-132 — The Items page in the Graphite & tangerine style (owner, 2026-10-30)

The owner approved the Items mock-ups (phone and desktop, the Design canvas). Amends D-079's list layout and its one-tap sort, and D-078/D-127's item search in the shell header.

- **Header:** a large "Items" title, with Restock (outlined pill) and Add item (tangerine; the floating + on phones) beside it.
- **One toolbar:** the search, then Show (All, Low stock and Out of stock with honey and tangerine dots, Archived for managers), then **Filter by** and **Sort by as pill selects** (their names are hidden labels). One white card on desktop; stacked on a phone. The search moved out of the shell header into the toolbar, and the header slot is gone. While the sort is off (a search, or Out of stock) its select shows the order the list is really in and its note describes it.
- **One white list card:** rows split by lines, each with a 52 px thumbnail (48 on desktop), the name, "category · SKU" on a phone, the status and restock chips, and the quantity and unit on the right. From 1024 px a table: Item, Category (a chip), **Stock** (quantity, unit, "· min N", and a decorative bar of the quantity against the minimum, honey when low, tangerine when out), Status, "⋯". The footer holds "N items shown" and Load more.
- **Status chips as the mock-ups (owner):** in stock green, low stock honey, out of stock light tangerine, each with its dot, bold and small, everywhere the status pill shows (the list and the item page); the restock chip is grey, without a border.
- No reads, writes, permissions, messages or URLs change.

### D-131 — Every member sets stock levels and adds custom fields on Add item (owner, 2026-10-30)

The owner opened two manager-only parts of Add item to employees. **Amends D-077** (only managers set stock levels) **and D-115** (only managers get "Add custom field").

- **Stock levels:** `configure_stock_levels` is now every member's. On Add item an employee sets the Minimum and Reorder up to; `createItem` stores them (no `STOCK_LEVELS_MANAGERS_ONLY` for a member; the code stays for an unknown role). A copy (D-098) keeps the source's levels for an employee too. **Changing an existing item's levels stays with managers**, because editing an item is `manage_catalog`.
- **Custom fields:** a new capability `create_custom_fields` (every member) lets `createCustomField` run from the item form's "Add custom field"; it is in the operation manifest instead of `manage_catalog`. Editing, archiving and restoring fields, and Catalog → Custom fields, stay with managers. A field is a company-wide change, so an employee's new field shows for everyone at once, as a manager's does; the 25-active and 100-in-all limits still apply.
- Tests: the permission matrix, `createItem` (unit and emulator), the callable × role battery (`createCustomField` no longer manager-only), and the web form tests.

### D-130 — Add item (and Edit) in the Graphite & tangerine style (owner, 2026-10-30)

The owner approved the Add item mock-ups (phone and desktop, the Design canvas), after two rounds: SKU and Order link out of the top section, and no summary column. The item form is shared, so Edit gets the same look. Amends D-119's form layout (not its rules: still no "(optional)", the asterisk only on required fields, the × on removable fields, the photo first).

- **The top is a dark card, as the item page's:** on Add item the photo tile (96 px on phones, 132 px on desktop; "Choose a photo" with a tangerine camera) beside a large white **Name** field, and "A clear photo helps everyone find it on the shelf." On the dark card Name's label is light and its asterisk tangerine; an error sits in a light box.
- **Then, each heading over a white card:** **Stock** (Unit, then Starting quantity, Minimum, Reorder up to side by side from 640 px), **Where it belongs** (Category, Supplier, Location side by side), **More details** (SKU and Order link side by side, Description, the custom fields, "Add field" and "Add custom field").
- **Cancel and Add item (Save on Edit) are pinned at the bottom** while the form scrolls: a full-width bar over the phone's tab bar; a floating rounded bar on desktop with "Name and unit are all you need to add it."
- **The page header:** an "All items" pill, the title, and "Only the name and unit are needed. You can add the rest later."
- **Stock, as one row:** Unit, Starting quantity, Minimum and Reorder up to share one row that fills the width however many show; each quantity shows the unit inside its box; a honey note under them explains the minimum (and describes the Minimum field).
- **A field's description sits under the field** (owner), on every text field, text area and dropdown in the app (they were above it); the error follows it. Removable fields keep their × beside the label; "Add custom field" (managers) is a dashed + button, the last thing in More details.
- No reads, writes, validation or messages change.

### D-129 — The item page in the Graphite & tangerine style (owner, 2026-10-30)

The owner approved the item page mock-ups (phone and desktop, the Design canvas "Pilotbin Dashboard Redesign"), with two changes: **no order button beside Update**, and **no SKU under the name**. Amends D-099, D-122 and D-097's "Where to order" button.

- **The dark item card** (D-127's `hero` tokens), as Home's overview card: the photo (76 px on phones, 128 px on desktop) with the name and status beside it; then the stock, large, with its unit and, when set, "· minimum N" and a decorative bar of the quantity against the minimum; then **Update**, now tangerine (`attention`), the page's one bright action. Beside the photo and name on desktop, under them on a phone.
- **No "Where to order" on the card** (owner): the order link stays in Details, as the host in a new tab. **The SKU is a row in Details** (first, when set), no longer under the name (owner).
- **Managers' actions at the top right:** Edit and Ask to confirm as outlined pills (icons with their names for screen readers on a phone, labelled from 1024 px), and **Archive in "⋯"** (marked as the dangerous choice). Restore on an archived item; the read-only "Ask to confirm" stays off with why.
- **Sections as on Home:** each heading above a white card. Restock (an icon, its state, Report low stock in graphite), Usage (the same table, read as three columns: Used large, Received in green under it), History (initials and a +/−/0 chip on each stock change; filters, corrections and notes unchanged), Details. From 1024 px, History is the wide left column and Restock, Usage and Details sit beside it; on a phone they stack in that order, with History before Details (D-139 changes the phone order to Restock, Details, History, Usage).
- No reads, writes, permissions or messages change.

### D-127 — Graphite & tangerine: a new look, the Block P logo, and a phone-first dashboard (owner, 2026-10-29)

The owner chose the "Graphite & tangerine" direction from the dashboard mock-ups (phone first; clean and minimal mixed with soft and friendly; charcoal, grey, orange and yellow). **Replaces D-078's Dusk palette, D-118's hue per section and per dashboard box, and D-124's teal add buttons and teal Items header icon (add buttons are tangerine); amends D-116/D-118's dashboard layout, D-121's stock cards and D-124's compact Stock row (the counts now sit in the overview card). D-122's item page card and D-126's Restock screens keep their layout and take the new tokens.**

- **Palette (tokens in `apps/web/app/globals.css`, both themes, checked by `theme-contrast.test.ts`):** a cool light-grey page (#F3F4F6), white cards, graphite text (#353C45, never darker than #1E2530) and graphite primary buttons with white text; **one accent, tangerine (#F26B1D, graphite text on it)**, for the most important action on a screen (Add item, Review) and the current page. Low stock is honey yellow, out of stock burnt tangerine; red is only for errors. The navy header token is gone: the header, sidebar and phone bar are white "chrome" (`--color-chrome`).
- **Logo:** the owner's Block P mark (nine rounded blocks reading as a "P") as an SVG component (`components/ui/logo.tsx`), graphite on a tangerine tile in the header and on the sign-in screens, and as the favicon (`app/icon.svg`).
- **Navigation:** every section shares one quiet grey icon; the current page's icon sits in a tangerine pill, with bold text, the edge bar and `aria-current` (never colour alone). The `--color-tile-<section>` and `--color-box-*` tokens are removed.
- **Shape:** buttons and filter chips are pills; cards 22 px, controls 14 px, tiles 12 px.
- **Dashboard:** a dark overview card ("N things need you" — **removed by D-148** — then the active, low-stock and out-of-stock counts, each still a `count()` link named "12 Active items") beside **To do**, the rows that need the person now, most urgent first: out-of-stock items (tangerine Review), items to confirm (Start), a manager's open requests with the soonest due date (overdue in words), low-stock items. A row shows only when there is something to do; nothing at all says "Nothing needs you right now." Under them, **Running low** (quantity "2 of 5 each" and a decorative bar against the minimum) and **Recent activity** (initials, a +/−/0 chip). Every part still loads, fails and retries on its own; the counts' failures show only on the overview card. Reads and queries are unchanged (`DASHBOARD_QUERIES`).
- **Mock-ups:** the Design canvas "Pilotbin Dashboard Redesign" (phone and desktop, Graphite & tangerine).

### D-125 — Phase 6, Restock: the design approved, and slice 1, the server foundations (owner, 2026-10-29)

The design note `docs/design/phase-6-restock.md` is approved with the owner's answers and fixes (its §16). **Slice 1 is built, not deployed** (rollout: CLOUD_DEV_RUNBOOK §43).

- **Names:** the Restock family (Report low stock, low-stock report, order, Follow up, Receive delivery, Mark as ordered, Don't order, Items → Restock). The count-check side keeps every word it has. The rule is one-way: Restock screens never say request, confirm or check.
- **Follow-ups (amends FR-LOW-03 and D-028):** **any active member may follow up on any pending report.** The throttle is shared per report: the first after `minDaysBeforeFirst` from the report, each later one after `minDaysBetween` from the last follow-up by anyone, at most `maxPerRequest`. History and audit record who. Withdraw stays with the reporter or a manager. There is no `NOT_REPORTER` code.
- **One open request per item: the item's `procurement.requestId` is the guard** (amends AI guide rule 15c and DATABASE_SCHEMA §3.12; no `uniq/openreq_*`). Every request transaction reads and writes the item, so two reports conflict on it. **A transaction abort is retryable with the same `requestId`:** the derived request ID, or the history entry's `opId`, makes the retry find what the first attempt did. A pointer to a request that isn't open never blocks a report or an archive (replaced, logged as a count).
- **`updatedAt` and `version`** (D-109's rule): procurement-only writes touch neither; a delivery updates `updatedAt` as a stock change; a follow-up doesn't write the item; `updateItem` keeps `procurement`.
- **Archiving, split:** a pending report is cancelled (`closeReason: item_archived`) in the archive's transaction; an item on order is refused with `ITEM_ON_ORDER` ("This item is on order. Receive or cancel the order first."). Restore doesn't reopen.
- **"Mark order as received?":** asked before saving, as a required choice with nothing preselected, shown only when the item is Ordered and the change is an increase (slice 4).
- **The bell:** managers get "N low-stock reports" and "N orders overdue"; employees get no restock line; Home shares the dashboard's counts; reporters' own updates wait for Phase 9.
- **No overdue job in Phase 6:** overdue is derived at read time; `order.overdue` is a reserved event type for Phase 9. **3 new indexes, 49 → 52.**
- **Caps:** at most 20 deliveries per order (the 20th must complete or close it) and 10 arrival-date changes; so a request has at most 52 history entries and `version` ≤ 52. History IDs are zero-padded (`0007_ordered`).
- **Delivery movements are not correctable in Phase 6:** no Correct button; `correctMovement` refuses them with "Deliveries can't be corrected; use Update to fix the quantity." (slices 2 and 4).
- **Notes:** both note fields say "Everyone in the company can read this." (slices 3, 4).
- **Rate limits: one key per callable, per user per hour** (`reportLowStockPerHourPerUser` 60, `sendFollowUpPerHourPerUser` 30, `cancelPurchaseRequestPerHourPerUser` 60, `rejectPurchaseRequestPerHourPerUser` 120, `markOrderedPerHourPerUser` 60, `updateExpectedArrivalPerHourPerUser` 60, `receiveItemPerHourPerUser` 120). Optional in the config schema like D-094's; each callable fails closed (`INTERNAL`) until its key is set. Retries and refused calls count nothing. All seven are seeded in slice 1, so the config changes once.
- **Rollout order, each slice:** rules and indexes; wait for the indexes; rate limits (`seed-config --set rateLimits`, dry run, then apply); functions; then the web.
- **Built in slice 1:**
  - **Shared:** `purchaseRequestDocSchema`, `purchaseRequestHistoryDocSchema` (with `opId`, no notes), `purchaseOrderDocSchema` (2–50, no number); the item's `procurement` with `expectedArrivalDate`, `expectedArrivalTime`, `overdueFrom` (replacing the Phase 5 placeholders, which no stored item had); the status machine (`nextRequestStatus`, `transitionRefusal`); `followUpAvailability`; `overdueFromMs`, `zonedWallTime` and `arrivalDateProblem`; the inputs of the four callables; event types; the registry; the error codes `REQUEST_ALREADY_OPEN`, `REQUEST_NOT_PENDING`, `REQUEST_NOT_ORDERED`, `FOLLOW_UP_TOO_SOON`, `FOLLOW_UP_LIMIT_REACHED`, `FOLLOW_UPS_OFF`, `ITEM_ON_ORDER`.
  - **Rules:** the three paths read by active members, no client writes. **Indexes:** `purchaseRequests` `(status, createdAt desc)`, `(status, overdueFrom)`, `(status, closedAt desc)`; `note` and `decisionNote` exempted.
  - **Callables:** `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest` (pending reports; orders come with slice 2), `rejectPurchaseRequest`; `archiveItem`'s split.
  - **Error details, widened:** besides `RATE_LIMITED`'s `retryAfterSeconds`, `REQUEST_ALREADY_OPEN` sends `{ purchaseRequestId }` (every member reads it on the item anyway) and `FOLLOW_UP_TOO_SOON` sends `{ availableAtMs }`. The wrapper checks the shape per code at run time and drops anything else.
  - **Tests:** shared unit tests (every status-action pair, the throttle's boundaries, overdue across zones and daylight saving, the schemas and the index file); rules (the matrix, the tabs, counts and history queries, collection groups denied); the emulator suite `restock.test.ts` (28 tests: every refusal with nothing written, `updatedAt` and `version` untouched, no notes outside the request, the archive split, read-only and deactivated, the rate limits, and the races: 10 reports for one item passed 3 runs of 3, so 6 wasn't needed); the entitlement contract and tenant isolation cover the four; `cloud-check-restock` (9 check lines, runbook §43).
- **Slice 1 deployed to `pilotbin-dev`** (owner, 2026-10-29): the restock check 11 of 11.
- **Built in slice 2 (2026-10-29):** `markOrdered` (pending reports, 1–50, all or nothing, a group of two or more; or an item nobody reported, created already ordered), `updateExpectedArrival` (managers, at most 10; the same date again writes nothing), `receiveItem` (any member: a `delivery` movement with usage Received, the item's quantity, `lowStock`, `updatedAt` and `updatedBy` but never `version`; partial with `receivedSoFar`, complete clears `procurement`; the 20th must complete; 0 closes an order that has received something, without a movement; `expectedQuantity` → `QUANTITY_CHANGED`; a delivery never answers a count check), cancelling an order (managers only; deliveries stay), and `correctMovement` refusing a delivery with the new `DELIVERY_NOT_CORRECTABLE`. New codes: `ARRIVAL_DATE_INVALID`, `ARRIVAL_CHANGE_LIMIT_REACHED`, `RECEIPT_LIMIT_REACHED`, `DELIVERY_NOT_CORRECTABLE`. Their rate-limit keys were seeded in slice 1. Tests: `restock-orders.test.ts` (25: every refusal with nothing written, the caps, the races: five parallel deliveries then two completes, a delivery against an Update, overlapping orders, archive against order and against the last delivery; the integrity job and usage with deliveries mixed in); the entitlement contract and tenant isolation cover the three; the cloud check gains ten lines (runbook §44).
- **Slice 2, beyond the note, to confirm:** (e) `markOrdered`'s input is `target` (reports with a quantity each, or one item); (f) an item ordered unreported starts at `0001_ordered` and writes no `request.created`; (g) `request.received` is keyed by the request's version, not the movement (a close at 0 has none); (h) receiving with `expectedQuantity` uses the existing `QUANTITY_CHANGED` instead of the note's `STOCK_CONFLICT`; (i) the reporter can't cancel their own report once it is ordered.
- **Beyond the spec, to confirm:** (a) the error details above; (b) a pointer to a request that isn't open is replaced rather than refused; (c) a reason on a withdrawal is a manager's only (an employee who sends one is refused with `PERMISSION_DENIED`); (d) the cloud check moves its own report's `createdAt` two days back with the Admin SDK to reach a follow-up without waiting a day.

### D-126 — Restock, slice 3: the report screens (owner, 2026-10-29)

Web only, from the design note's §11 and §12 and the owner's answers (D-125). **Built and approved, not deployed** (rollout: CLOUD_DEV_RUNBOOK §45). The dashboard's Restock section was removed and the low-stock rows' chips added in a follow-up commit (owner). No functions, rules, index or data change.

- **Report low stock** (a sheet): how many to order (optional, prefilled with reorder-up-to minus the quantity when set and above 0), a note (optional, one line, a 200-character counter) with "Everyone in the company can read this.", and Report. One requestId per opened sheet, kept across retries. Opened from the item page's Restock card, each item row's "⋯" on Items (every member, beside Ask to confirm, Duplicate and Delete item), and a "⋯" beside Update on the dashboard's low-stock list. While a report is open, those menus offer Follow up instead (nothing while on order: the badge says it).
- **A second report** is refused by the server (`REQUEST_ALREADY_OPEN`): the sheet closes, the place says "“X” already has a low-stock report." with **See the report** (the item page's Restock card), and re-reads its items.
- **The Restock card** on the item page, under the stock card, for every member: nothing open (Report low stock, any active item); Reported (who and when, how many, the note, the follow-ups so far; Follow up for any member, off with "You can follow up from …" while too soon, gone with a sentence once all are used; Withdraw report for the reporter or a manager, after a confirmation); Ordered and Overdue (the date, the supplier, the quantities, read-only until slice 4). One read, only when the item points to a report. The follow-up limits come from the company document the shell already listens to (no read).
- **Badges** from the item document (no read): "Reported", "Ordered · Thu 5 Nov", "Overdue · was due Thu 5 Nov", a dot and words, on Items rows and the item page's card. **On the dashboard's low-stock list** (owner, 2026-10-29): a chip the same size as "Low" and "Out", beside it, saying "Reported", "On order" or "Overdue", each with its own hue and a decorative icon (a clipboard, a truck, an alarm clock).
- **No Restock section on the dashboard** (owner, 2026-10-29, replacing the design note's §11 cards and a first build of them): the dashboard reads no restock counts (7 and 8 queries, as before).
- **The bell:** managers get "N low-stock reports" and "N orders overdue", two `count()`s on every page, Home too; employees get no restock line. Until slice 4, both lines open Items, whose rows show each item's badge. `BELL_QUERIES` manager 4 → 6; DATABASE_SCHEMA §7.1 and §7.2 updated, and their tests.
- **Words:** Restock screens never say request, confirm or check (a test reads every string); nothing on the count-check side is renamed. `readOnlyText(reason, 'restock')`: "This company is deactivated, so restocking is turned off." Archiving or deleting a reported item says "Its low-stock report will be cancelled."; archiving an item on order says "This item is on order. Receive or cancel the order first.".
- **Settings:** the first follow-up field is "Wait before allowing a follow-up (days)", with "If a low-stock report has had no answer after this many days, any member can send a reminder to the managers." before its range.
- **Tests:** unit and component tests for the words, the badge, the sheet (prefill, counter, validation, one submission across retries, a second report), the card (every state, who may withdraw, too soon, all used, read-only, a failed read), the row and dashboard menus, the low-stock rows' restock chips, the bell for both roles, and the read budgets; E2E journey 20 (report from all three places, a second refused with a pointer, follow-up too soon then allowed, withdraw, the bell for both roles, ordered and overdue, read-only and deactivated) at 390 and 1280 px, light and dark.
- **Beyond the spec, accepted by the owner (2026-10-29, (a)–(f)):** (a) the bell's lines open Items until Items → Restock exists (slice 4); (b) Settings' follow-up section also says "low-stock reports" and "Follow-ups per report, at most" (the one-way rule, on a Restock setting); (c) on Items, every member now has a "⋯" on active rows (Report low stock), and in a read-only company it shows Report low stock off with why, where employees had no menu before; (d) Follow up from a menu calls the server straight away and, when too soon, says from when (no read); (e) the Ordered card says "Receiving a delivery comes in a later update; for now, add it with Update." until slice 4; (f) the dashboard has no restock counts, so the managers' bell reads its two on Home as well (+2 there).

### D-128 — Restock, slice 4: the manager and receiving screens (owner, 2026-10-30)

Web only, from the design note's §10–§12 and §17 and the owner's slice 4 prompt. **Built, not deployed** (rollout: CLOUD_DEV_RUNBOOK §47). No functions, rules, index or data change: every query uses slice 1's indexes, and every call slice 1's or 2's callables.

1. **Three answers (owner, 2026-10-30), where the prompt and the note differed:** the arrival date stays **required** (as the note, the schema and the deployed `markOrdered` have it; the time is optional); select mode orders **1–50** reports, and two or more make one order (as the callable does); the **Reported and On order tabs show counts**.
2. **Items → Restock** (`/c/items/restock/?tab=reported|on-order|closed`), every member: three tabs as links (each has its own address), "Reported 4", "On order 3 · 1 overdue", "Closed"; 25 a page with Load more; empty, loading and failed states. Reached from a **Restock** link in the Items header, the bell, and each row's item name leads to its page's Restock card.
3. **Reported**, newest first: who and when, how many they asked for, the note, the follow-ups. **Managers** get **Select to order**: a checkbox per report (at most 50) and a bar that stays at the top while the list scrolls, with "N selected", **Mark as ordered**, **Don't order** (one report at a time) and Done. Employees read "Managers mark reports as ordered." and get no select mode.
4. **Mark as ordered** (a sheet): expected arrival date (required, from today up to a year ahead in the company's calendar, checked before the call too), time (optional), supplier (optional; prefilled when every item has the same one), and how many of each (optional, prefilled with what the reporter asked for). All or nothing: a report ordered or closed meanwhile refuses the whole call, and the page says "Some of these were ordered or closed meanwhile, so nothing was saved." and reads the list again. One requestId per opened sheet.
5. **The supplier prefill reads the selected items** (one read each, ≤ 50, managers only, when the sheet opens): a report doesn't carry its item's supplier. From the item page the item is already loaded (0 reads).
6. **Don't order** (reason required) and **Cancel order** (reason optional; "What has arrived so far stays in stock."): one sheet, a 200-character counter and "Everyone in the company can read this.".
7. **On order**, soonest first, so overdue orders lead: the badge ("Ordered · Thu 5 Nov" or "Overdue · was due Thu 5 Nov", derived from `overdueFrom` and the device's clock), the time, the supplier, the amount ordered, "6 of 10 box received", who ordered it. **Receive delivery** for every member; for managers a "⋯" with **Change arrival date** and **Cancel order**.
8. **Change arrival date** (a sheet, managers): prefilled with the estimate; "This date can change N more times." (cap 10); with none left it says so and offers no save. The same date and time again says "That was already the arrival date." and doesn't count.
9. **Receive delivery** (a sheet, every member): the quantity received, prefilled with what's left; "Is the order complete?" (Yes when this reaches the ordered amount, else No); on the **20th delivery only Yes**, with "This is the 20th delivery for this order, so it closes the order."; **0 only with Yes, after something has arrived** (said under the field); a note for History; and, tied to Save, "**A delivery can't be corrected afterwards, so make sure the quantity is right.**". If the order was completed or cancelled meanwhile (`REQUEST_NOT_ORDERED`), it says so and offers **Add it to stock instead** (an ordinary Add stock, the same submission), so a real delivery is never lost.
10. **The Update dialog asks "Is this the order arriving?"** (FR-PUR-04) only when the item is on order and the typed quantity is an increase: "No, an ordinary change" / "Yes, record it as the delivery", **neither selected, Save off until one is**. Yes shows "Is the order complete?" and the sentence above, and saves through `receiveItem` with the increase and the quantity the dialog opened at (`expectedQuantity`). On `QUANTITY_CHANGED`, "Apply my change" records the same increase as the delivery on the new quantity ("Keep my total" isn't offered for a delivery). On `REQUEST_NOT_ORDERED` it says so, stops asking, and the next Save is an ordinary change. With a confirm request meant for this person, Yes says "A delivery doesn't answer <who>; that stays open." (D-093). The dialog reads the order once when the item is on order. The dashboard's low-stock Update asks the same.
11. **The item page's Restock card** replaces "Receiving a delivery comes in a later update…" (D-126 (e)) with the actions: managers also **Mark as ordered** (a report, or an item nobody reported, with its own supplier) and **Don't order**; on an order, **Receive delivery** for everyone and **Change arrival date** / **Cancel order** for managers; "Ordered with N other items" from one read of the order group, when there is one. A delivery shows the new quantity at once (from the result), then the item is read again for its Restock state. **Archive is off on an item on order**, with "This item is on order. Receive or cancel the order first.".
12. **History:** a delivery reads "received a delivery of 6 box of “X”" and has no Correct (as built in slice 2); `correctMovement`'s `DELIVERY_NOT_CORRECTABLE` reads "Deliveries can't be corrected; use Update to fix the quantity.".
13. **Activity** gets one sentence per Restock entry, in Restock's words: reported (with the amount asked for), followed up, withdrew, decided not to order (with a reason), ordered (one item, or N items with their names, the supplier and the arrival), changed the arrival date (from → to), received (an amount; "and the order is complete"; or "closed the order …: nothing more is coming"), cancelled the order or the report (with a reason; or because the item was archived). Built only from names, quantities, units, dates, counts and whether a reason was given; notes and reasons are never in the entry.
14. **Errors in plain words:** `REQUEST_NOT_PENDING`, `REQUEST_NOT_ORDERED`, `QUANTITY_CHANGED`, `ITEM_ON_ORDER`, `DELIVERY_NOT_CORRECTABLE`, `FOLLOW_UP_TOO_SOON` (with its time), and also `ARRIVAL_DATE_INVALID`, `ARRIVAL_CHANGE_LIMIT_REACHED`, `RECEIPT_LIMIT_REACHED`, `ENTRY_ARCHIVED` (an archived supplier). `PERMISSION_DENIED` on an order action says "Only managers can do this.".
15. **Read-only and deactivated companies:** Select to order, Mark as ordered, Don't order, Receive delivery, Change arrival date and Cancel order are off, with `readOnlyText(reason, 'restock')`, as in slice 3.
16. **The bell:** "N low-stock reports" opens the Reported tab and "N orders overdue" the On order tab (ending D-126 (a)). **On Items → Restock the managers' bell takes the page's own pending and overdue counts** (as Home passes its open requests, D-118): it reads no restock counts there, and follows each action on the page.
17. **Read cost** (DATABASE_SCHEMA §7.2): Items → Restock reads 3 `count()`s and one page of ≤ 25 (`RESTOCK_PAGE_QUERIES` = 4), the managers' bell −2 there; Load more 25. The Update dialog +1 on an item on order; the item card +1 for an order group; the Mark as ordered sheet from the list ≤ 50 (no. 5). Pinned by the bell budget test.
18. **Words:** Restock screens never say request, confirm or check; the naming test now reads every slice 4 string and error too (it caught "Check your connection" in a first draft).
19. **Not built:** orders aren't grouped on the On order tab (each line is its own row; the item card names the group's size); no "My reports" (as the note); no overdue job (Phase 9).

- **Tests:** unit and component tests for the tabs, the counts, select mode (managers only, all lines in one call, a stale selection), On order's rows and "⋯" (managers only), Closed (no notes), the sheets (Mark as ordered: the date required and the range, the prefills, `kind: 'item'`; Receive: the prefill, the default, the 20th, 0, the delivery gone; Don't order, Cancel order), the Update dialog's question (not preselected, Save off, not asked for a decrease or an item not on order, Yes and No, the 20th, the order gone), the card (who gets which action, the group), Archive off on order, History and Activity sentences, the error words, the tab indexes, and the read budgets; E2E journey 21 (report → follow up → order → partial delivery → complete delivery, then a date change and a cancel, Activity, deactivated) at 390 and 1280 px, light and dark.
- **Mutation checks (19, all caught by the unit tests):** an employee given Mark as ordered (the card, an unreported item) or select mode (the page); "Is this the order arriving?" preselecting No, Save on with nothing chosen, or asked on a decrease; the 20th receipt off by one, or still offering No; an employee given Change arrival date and Cancel order (the card, the On order "⋯"); On order sorted the wrong way; the bell reading its own counts on Items → Restock; Archive on while on order; 0 accepted before anything arrived; the Update delivery without `expectedQuantity`; a delivery made correctable; a Restock word saying "request"; Activity showing a reason. The server's own refusals (an employee's `markOrdered`, cancelling an order, the 20th receipt) are slice 2's, unchanged and tested there.

### D-141 — The web app moves from Vercel to Firebase Hosting (owner, 2026-11-01)

- **Context:** the web app is a static export by design (D-010, D-042): no route handlers, Server Actions or middleware, and all server work (callables, schedulers, and later the Stripe webhook, ARCHITECTURE §7.4) runs in Cloud Functions. The host only serves files. Vercel's free plan forbids commercial use, so a paying product needs Pro (US$20 a month per member) to serve static files.
- **Decision (owner):** serve `apps/web/out` from **Firebase Hosting** in each environment's own project (staging, prod; dev optional). **Replaces Vercel** in D-003 (the rule stands: the web host holds no privileged credential), D-019 (GitHub environments carry the web build's public config), D-042 (headers in `firebase.json`, not `vercel.json`) and Phase 0 task 8.
- **Why:** no seat fee, and the no-cost allowance (10 GB stored, 360 MB a day) covers the expected traffic, since phone users load the Capacitor bundle; one project per environment for data, functions and web (one console, one bill, one IAM); Hosting serves Firebase Auth's `/__/auth/*` pages on the app's own domain, so `authDomain` can match the production domain (SECURITY §8); preview channels replace Vercel's PR previews.
- **Alternatives:** Vercel Pro (works with no code change; costs more for what it does here); Cloudflare Pages (free, but another vendor and account).
- **Built:**
  - `firebase.json` → `hosting`: the export as the public folder, `trailingSlash: true`; baseline security headers on every response (HSTS, nosniff, referrer policy, permissions policy, `X-Frame-Options: SAMEORIGIN`, a CSP of `frame-ancestors 'self'; base-uri 'self'; object-src 'none'`); pages `no-cache`, `/_next/static/**` immutable for a year. The full CSP stays in Phase 10 (ENVIRONMENT_SETUP §6 step 6, with D-094's photo needs). `frame-ancestors 'self'`, not `'none'`, so Auth's own iframe works when `authDomain` is the app's domain.
  - **Predeploy check** `scripts/check-hosting-build.mjs` (logic in `scripts/lib/hosting-build.mjs`): a deploy never builds, so it refuses an export with no config for the target project, one that mentions any other project in `.firebaserc` (an emulator build from `apps/web/.env.local`, or staging's build going to prod), a demo target, or the App Check debug path (D-095, the same checks as `run-e2e.mjs`). **Amended (D-147):** it also checks the web app ID, API key and App Check site key against `firebase/web-apps.json`; project ID text alone let a build with dev's three values through.
  - **`.github/workflows/deploy-web.yml`:** a pull request → a preview channel `pr-<number>` on staging (7 days; none for forks); a push to `main` → staging's live site; a manual run → staging or production (production only from `main`, behind the `production` environment's reviewer). Workload Identity Federation, no keys; public values from environment variables; skipped until the repository variable `HOSTING_DEPLOYS` is `true`.
  - `pnpm dev:emulators` now runs with `--only auth,firestore,functions,storage,eventarc,tasks`, so the new `hosting` block does not start a Hosting emulator on port 5000 (macOS AirPlay).
  - `firebase.test.json` carries the same `hosting` block, since it must stay the deploy config plus the probe codebase (D-032, `probe-exclusion.test.ts`); the test emulator runs use `--only`, so it starts nothing.
  - Tests: `tests/integration/hosting-build.test.ts` (the check's rules, the export reader, and the `firebase.json` hosting block).
- **Verified (2026-11-01, sandbox):** an export built with `pilotbin-staging` values passes the check for staging and is refused for `pilotbin-prod` and `demo-pilotbin`. Served by the Hosting emulator: every header above on `/`, `/login` → 301 `/login/`, `/_next/static/**` immutable, an unknown path 404, and `/c/items/?company=…` 200.
- **Not verified:** the emulator suite and E2E journeys in this sandbox (the Firestore emulator JAR could not be downloaded; to run on CI or locally), a real deploy, a preview channel with App Check and Auth, the custom domains, the Workload Identity setup, a run of `deploy-web.yml`. The owner's setup steps are ENVIRONMENT_SETUP §6.
- **Unchanged:** ENVIRONMENT_SETUP §7's planned `deploy-staging.yml` for rules, indexes and functions; production still deploys only from `main` through CI after checks.
- **Amended (D-149):** staging is not its own project: it is `pilotbin-dev`'s Hosting site, `https://staging.pilotbin.com`, so "staging's build going to prod" above is a `pilotbin-dev` build. The sandbox check above used a made-up `pilotbin-staging` export; that project does not exist.

### D-145 — Functions deploys: `functions/.npmrc` with `legacy-peer-deps` (owner, 2026-11-02)

- **Context:** the first functions deploy to `pilotbin-prod` failed in Cloud Build: `npm error Cannot read properties of null (reading 'edgesOut')`. Cloud Build runs `npm install` on `functions/package.json`, with no lockfile (D-001), so peer dependencies are resolved against today's registry. npm 10 crashes resolving vitest 5's optional peer dependencies (`@vitest/browser-*` and others), even with `--omit=dev`. Reproduced in the sandbox with npm 10.9.9: the crash needs only `vitest` in devDependencies; without it, or with `legacy-peer-deps`, the install succeeds. `pilotbin-dev` deployed before, so a peer published since then is the likely trigger; it hits every project's next deploy, not only production.
- **Decision:** `functions/.npmrc` sets `legacy-peer-deps=true`, and the deploy ignore list `**/.*` becomes `**/.!(npmrc)` (in `firebase.json` and `firebase.test.json`), so `.npmrc` is uploaded and every other dotfile (the emulators' `.secret.local`, any `.env`) still is not. `firebase-admin` and `firebase-functions` are listed explicitly, so skipping automatic peer installs changes nothing at run time. pnpm ignores the file.
- **Tests:** `probe-exclusion.test.ts` now expects exactly `.npmrc`, `lib/index.js` and `package.json` to deploy, checks the setting, and its ignore helper handles `!(name)` as minimatch does (checked against firebase-tools' own matcher: `.npmrc` kept; `.secret.local`, `.env*`, `.npmrc.bak` ignored).
- **Verified (sandbox):** firebase-tools' own file walk with the new list collects `.npmrc`, `lib/index.js`, `package.json`; `npm install` of the deployed `package.json` with the `.npmrc` succeeds and loads `firebase-functions` and `firebase-admin`. **Not verified:** a Cloud Build run (the owner's next deploy).
- **Alternatives:** moving the functions' dev dependencies out of `functions/package.json` (larger change to the workspace layout); deploying a generated `package.json` without devDependencies (changes D-032's checked file set more).

### D-146 — Bug batch 1: no Decimals on the item forms; no "No SKU" in the item list (owner, 2026-11-02)

- **Screens only.** No change to stored data, the server, quantity display, stock arithmetic, restock, import or Activity text (`added the unit “crate” (0 decimals)` and "updated decimals" stay).
- **Decimals (owner's option A): the unit decides.** The "Decimals" field is gone from Edit and Duplicate; Add item had none since D-119, and the item page's Details none since D-099. Picking a unit sets the item's precision to the unit's, as before.
  - **Edit is unchanged otherwise.** Managers can still change the unit: the precision follows it and is sent with it, and with recorded stock the confirmation stays ("Change the unit to “kg”? … Quantities won't be converted"). An employee's Edit still shows the unit as text ("Only managers change the unit."). The only thing gone is a precision change on its own, without a unit change.
  - **Duplicate (owner's choice):** a copy takes its **unit's** precision, not the original's. This changes what `createItem` receives only for an original whose precision was set by hand to differ from its unit's.
  - **Data left as it is:** an item's stored precision can still differ from its unit's (set by hand in Edit or Duplicate before D-146, or by an import's Decimals column). Nothing rewrites it, and no form can now change it except by changing the unit.
  - **The "Other…" dialog** still asks for a new unit's precision, in plain words: label **"Decimal places"**, hint "0 for whole pieces, 2 for litres or metres."
- **"No SKU"** is gone from the item list's rows, which are also the search results. A SKU still shows. On phones the line under the name is "Category · SKU", the category alone without a SKU, and no line at all with neither; on desktop the category has its own column, so the line shows only a SKU. No other screen had the placeholder: the item card has no SKU (D-129), Details shows one only when set, and restock, history and the dashboard lists never show it. Duplicate's notice ("A copy of “…”, with no SKU, …") is a sentence about the copy, and stays.
- **Tests:** `duplicate.test.ts` and `item-create-duplicate.test.tsx` (litre at 2, not the hand-set 1, in the draft and in what is sent), `item-edit-view.test.tsx` (no Decimals for a manager; the unit-change confirmation sends the new unit's precision, unchanged), `item-create-fields.test.tsx` and `item-create-view.test.tsx` ("Decimal places" and its hint), `items-view.test.tsx` (the three line cases). The 8 changed tests failed before the change. E2E journey 18 at 390 px and 1280 px, light and dark: the list without "No SKU" (Paint's line "Inks" on the phone, hidden on desktop; none for Rag), Edit with no Decimals, "Decimal places" in "Other…", and a copy of a hand-set litre item saved at precision 2 with the original still at 1.

### D-147 — Production web builds come from one committed source and are checked value by value (owner, 2026-11-03)

- **Incident:** a production web build was made by a hand-typed script holding `pilotbin-dev`'s API key, web app ID and reCAPTCHA site key next to `pilotbin-prod`'s project ID, auth domain and bucket. `check-hosting-build.mjs --project pilotbin-prod` passed, because it only looked for project ID text, and none of those three values contains a project ID. `app.pilotbin.com` failed with `appCheck/recaptcha-error` until it was rolled back.
- **Decision (owner):**
  1. **`firebase/web-apps.json`** is the one source of a cloud project's public web config: project number, web app ID, App Check site key, auth domain, bucket, `appEnv`, and optional `appUrl` and `supportEmail`. These are public by design (they are in every page the site serves). **The API key is recorded only as its SHA-256 fingerprint** (`apiKeySha256`): GitHub secret scanning flags `AIza…` strings, and the build looks the key up anyway. Only `pilotbin-dev` and `pilotbin-prod` have entries; any project without one (staging today) is refused by name.
  2. **The predeploy check** (`scripts/lib/hosting-build.mjs`) keeps D-141's checks and adds, for the target's entry:
     - the build must hold the target's **web app ID**; every other `1:<number>:web:<id>` in it is refused, naming the project number and, when known, whose it is;
     - it must hold the target's **API key** (every `AIza…` key in it is hashed and compared); another project's key, or any unknown key, is refused;
     - it must hold the target's **App Check site key**; another entry's site key anywhere is refused. **Unknown `6L…` strings are ignored:** minified code holds runs of that shape (the prod bundle has `6LFFBIICFFBqBqBFBBiBFFBIICFFBQQ6BFFBkCkC`), so only known site keys can be judged. The check prints what it ignored.
     - `--live <origin>` crawls the live site (its pages and every script chunk they load, through Node's own `fetch`), checks it the same way, and compares its config with the local build's row by row; `--live-only` checks the live site alone (before a build, after a rollback).
  3. **`scripts/build-web.mjs --project <project id>`** replaces any hand-typed build script. It refuses uncommitted changes under `apps/web`, `packages/shared` or `firebase/`, and a commit not already on `origin/main`, with no override. It looks the API key up with `firebase apps:sdkconfig WEB <appId>` (the owner's CLI login, no key file), refuses it unless the project ID, web app ID, project number (`messagingSenderId`), bucket and key fingerprint match the entry, and never prints it. It then builds with every `NEXT_PUBLIC_*` name in `apps/web/env.d.ts` set from the entry or to `''`, so nothing comes from the shell or `apps/web/.env*`; emulators off and no App Check debug token (D-095). It ends by running the predeploy check. `--print-entry` shows Firebase's values next to the entry's, the key only as its fingerprint, to fill in or confirm an entry.
  4. **[RELEASE_RUNBOOK](RELEASE_RUNBOOK.md):** the whole production web deploy (commit, the live site before, build, same config as the live site, deploy, the live site after, a phone check) with the proof line of each step, the rollback (console, or rebuilding the last good commit), and the public-callable check: every Cloud Run service in `northamerica-northeast2` allows `allUsers` to invoke it except `integritycheck` and `sweeptrials`. Every command uses `--project pilotbin-prod`, never the alias `prod`. ENVIRONMENT_SETUP §6 step 2 and CLOUD_DEV_RUNBOOK §57.1 point to it instead of hand-exported values.
  5. **`deploy-web.yml` is unchanged for now** (it is off): it still builds from its environment's variables, and its check would refuse staging until staging has an entry (**since D-149** staging is `pilotbin-dev`, which has one: the `staging` environment must hold `pilotbin-dev`'s values). Phase 10: move its build step to `build-web.mjs` (pre-launch checklist).
- **No new dependency** (D-045): `node:crypto`, `node:child_process`, the built-in `fetch`, and the repo's pinned `firebase-tools`.
- **Tests:** `tests/integration/hosting-build.test.ts`: the incident exactly (prod's project ID with dev's app ID, API key and site key: six named refusals), each wrong value alone, another web app with the right project number, unknown keys and app IDs, the real noise string ignored in its real context, no entry, the committed file's consistency (each app ID carries its project number; no project number, app ID, key or site key shared; dev and prod only), a prod build holding dev's real app ID and site key, the comparison rows and the crawl. `tests/integration/build-web.test.ts`: the build environment (every name set; `.env*` cannot fill one; the debug token empty; the same names as cloud-dev mode), the `apps:sdkconfig` output, matching it against the entry, `--print-entry`'s rows without the key, and the uncommitted-changes refusal.
- **Where the values came from:** `pilotbin-prod`'s from the live site (`--live-only`, every value the owner gave matched, plus `supportEmail` `support@pilotbin.com`, which the live build sets) and its key fingerprint from the live bundle; `pilotbin-dev`'s from the owner's `apps/web/.env.cloud.local` (the key hashed, never shown), as dev has no hosted site. `--print-entry` against Firebase is the owner's to run (RELEASE_RUNBOOK §1.3). **Dev's site key is unverified** against dev's App Check registration: it is the key the dev server uses, nothing more.

### D-148 — Bug batch 2: no "N things need you" line on the dashboard (owner, 2026-11-03)

- **Screen only (amends D-127).** The dark overview card no longer has its headline ("4 things need you", "1 thing needs you", "All caught up") or the headline's loading text ("Checking what needs you…"). The card keeps its heading row (the Today pill and the "Stock" heading that names the region) and the three counts, each still a `count()` link ("12 Active items") that loads, fails and retries on its own. **To do** beside it is unchanged, its empty message ("Nothing needs you right now.") too.
- **Nothing else changes:** what the dashboard reads, its queries and counts (`DASHBOARD_QUERIES`), To do's rows and the bell. `needsYouText`, the two messages and `todoCount` (which only fed the headline) are deleted; no other screen, test helper or doc used them.
- **Spacing:** on a phone the counts now sit 40 px under the heading row (the card's gap and the divider's padding, as before under the headline). From 1024 px the card used to stretch to To do's height with its counts pushed to the bottom (`justify-between`); without the headline that left an empty middle, so the card now keeps its own height (`lg:self-start`) and To do may run taller beside it.
- **Screen readers and loading:** nothing depended on the line. The region's name is still its "Stock" heading; each count has its own loading placeholder said as "Loading Active items"; To do has its own loading rows. The headline was never announced (the page's live region says count changes only).
- **Tests:** `dashboard-view.test.tsx`: the card's text is exactly its heading row and the three counts, it does not stretch on desktop, and no "need(s) you" or "caught up" text is on it while To do loads or with four, one or no To do rows, while the three counts and To do (its rows, or its empty message) stay. Both tests failed on the old card. E2E journey 16 at 390 and 1280 px, light and dark: the card's text with no items and with items, and the counts at most 48 px under the Today pill (failed on the old build, which still said "All caught up").

### D-149 — Staging is `pilotbin-dev`'s site, and every web change goes there first (owner, 2026-11-03)

- **The setup (owner, done):** `https://staging.pilotbin.com` serves the web app from **`pilotbin-dev`**, with dev's data. A Namecheap CNAME `staging` → `pilotbin-dev.web.app`; the domain connected in Hosting and added to Auth's authorized domains; Google Cloud: the domain added to dev's browser API key and to the `pilotbin-dev-web` reCAPTCHA key; App Check needed no change. There is no `pilotbin-staging` project (amends D-019 and D-141); the stale `.firebaserc` alias `staging` that pointed at one is removed (owner).
- **`firebase/web-apps.json`:** `pilotbin-dev`'s entry gains `appUrl` `https://staging.pilotbin.com` (it is in invite links). Nothing else changed: the live staging bundle (`--live-only`, a public read) holds the entry's app ID, API key (fingerprint `f638b2b3399a…`), site key, `authDomain` `pilotbin-dev.firebaseapp.com`, bucket and `appEnv` `dev`, and no support email; the owner's `--print-entry` for dev says `same` on every row.
- **Staging first:** RELEASE_RUNBOOK §1 deploys every web change to staging (`build-web.mjs --project pilotbin-dev`, `--live https://staging.pilotbin.com` before and after, `firebase deploy --only hosting --project pilotbin-dev`, a phone check), and §2 (production) starts by confirming the same commit passed it. Rollback for both in §3. Always the project ID, never the aliases `dev`, `staging` or `prod`.
- **No hand-typed build:** the staging setup used `~/pilotbin-staging-build.sh`. It must not be used; staging builds only through `scripts/build-web.mjs`, and RELEASE_RUNBOOK §5 deletes the script after the first staging deploy through §1.
- **A staging build can never go to production, or the reverse:**
  - The predeploy check now also requires the build's `authDomain`, `storageBucket`, `appEnv`, `appUrl` and `supportEmail` (as `readPublicEnv` holds them in the bundle) to be exactly the entry's, and an optional one the entry leaves out to be empty. A staging build sent to production is refused with every value named (13 reasons on the real live bundle), a production build sent to staging too, and a `pilotbin-dev` build with another `appUrl` (a cloud-dev build) is refused for staging.
  - `--live <origin>` refuses an origin that is not the target's own site (its `appUrl`, `<project>.web.app` or `<project>.firebaseapp.com`), naming whose site it is: `--project pilotbin-dev --live https://app.pilotbin.com` and `--project pilotbin-prod --live https://staging.pilotbin.com` stop before any comparison.
  - Both proof lines name the site: `… is pilotbin-dev's build of <sha> for https://staging.pilotbin.com (…)`.
- **What `pilotbin-dev` being staging means:** the cloud checks (D-113, `pilotbin-dev` only) make and delete their test companies and accounts in staging's data; staging uses dev's functions, so the public-callable check (RELEASE_RUNBOOK §4) applies to `pilotbin-dev` too.
- **Owner's follow-ups (same day):** debug tokens: production's App Check list always empty; `pilotbin-dev`'s empty except while a cloud check runs, cleaned up straight afterwards (staging is public); the long-lived cloud-dev token (D-095, amended) to be deleted, since phone tests use staging. Restore drills run in a scratch project, never in `pilotbin-dev`. Both on the Phase 10 checklist. The plans for a separate staging project elsewhere (restore drills into staging, `deploy-staging.yml`, the staging smoke suite) stay as written for a future project.
- **No new dependency** (D-045).
- **Tests:** `hosting-build.test.ts`: a staging build passes for `pilotbin-dev` and is refused for `pilotbin-prod`, a production build the reverse (each with its full list); a cloud-dev `appUrl`, no `appUrl`, production's `appUrl`, another `appEnv`, a support email the entry lacks, and a second `appUrl` each refused alone; `--live` origins (the target's three sites accepted; the other project's named; an unknown one and a project with no entry refused); the committed file (dev's `appUrl` staging, prod's `app.pilotbin.com`). `build-web.test.ts`: a `pilotbin-dev` build gets `https://staging.pilotbin.com` and no support email. Checked on the real live bundles: staging passes as `pilotbin-dev`, production as `pilotbin-prod`; each is refused as the other.

### D-150 — Bug batch 3 (part 1): "Ask to confirm" becomes "Stock count request" (owner, 2026-11-03)

- **Screen only.** No route, callable, data field, audit action, event or error code changes (`sendConfirmRequest`, `confirmRequests`, `/c/items/confirm/`, `confirm_request.created` stay).
- **Renamed, as one flow** (the label and title live in `CONFIRM_MESSAGES`, `features/confirm/confirm-messages.ts`, so every screen uses one string):
  - the button: **Stock count request**, on the Items row menu (managers), on an active item's page (the header pill, an icon with a hidden name on phones, labelled from 1024 px; and the read-only button, off, with why), and on a category's and a location's Catalog row menu;
  - the sheet's title: **Stock count request for “Inks”** (category, location or item);
  - the result: "Stock count request sent to the team for 12 items." ("to 3 people", "to 1 person"), and the skipped lines "N items were already in an open stock count request and were skipped.";
  - nothing to send: "Nothing to send: every item here is already in an open stock count request.";
  - Activity → Requests, empty: "No requests yet. Send a stock count request from a category, a location or an item."
- **Unchanged, for the owner to decide** (each still says "confirm"):
  - the sheet's prefilled message "Please confirm quantity. Thanks!" (what members read);
  - the member's side: the **To confirm** page (title, "Nothing to confirm right now.", "N items to confirm"), the Items banner, the item card's "Please confirm quantity" with **Confirm N each**, the Update dialog's "Confirm quantity …"/**Confirm**, and "Confirmed …" after it;
  - History and Activity lines: "confirmed 10 each", "asked the team to confirm 12 items in …", "cancelled a request to confirm quantities";
  - the dashboard's To do row "N items to confirm" and its "Inventory check requests" row, and the bell's lines;
  - unrelated uses: "Confirm it's you" (members' sign-in check) and the unit-change confirmation.
- **The Restock naming rule holds** (Restock screens never say request, confirm or check): the new label is on no Restock screen, and the Restock messages' test still refuses those words. **Shared screens:** the Items row menu and the item page hold both features' actions ("Stock count request" next to "Report low stock" in the row menu; the header pill above the item card, whose Restock panel says "Report low stock" and "Mark as ordered"). That was already so with "Ask to confirm".
- **The menu fits its longest label:** at 390 px "Stock count request" wrapped to two lines in the 176 px row menu. `MenuButton`'s menu is now `w-max` (at least `min-w-44`, at most the screen less 2 rem), and an off item's reason no longer widens it (`contain: inline-size`), so it wraps under the labels. Every menu in the app gets this; a long label (a custom field name in "Add field") still wraps at the screen's edge.
- **Tests:**
  - component tests: catalog, items view, item page, the sheet, the result lines, the Requests empty state, and the menu width;
  - E2E: journeys 7, 12 and 18. Journey 12 adds the item page's header button (one line, inside the page, at 390 and 1280 px) and the row menu's item (one 44 px row).
  - The 18 renamed component tests failed before the change, and the menu test and journey 12's row check before the width fix.

### D-151 — Permanently deleting an archived item: the design (approved, not built)

- **Status: approved (owner, 2026-11-03), with all eight recommendations** (the note's §15): orders lose the item's report (an order left with one is deleted); stock count requests lose only its row; ended imports' rows are rewritten without it; its rows are found by a scan, no new index; not in a read-only company; Q6's rename done as D-154; the name matched ignoring case and spacing; 30 an hour per manager, failing closed. **Built after Phase 7 slice 5 (D-153)**, which provides the Cloud Tasks setup. Docs only: [design/item-deletion.md](design/item-deletion.md).
- **The owner's decisions it follows (option B):**
  - deleting erases the item and all its history, leaving one Activity line (who, which item by name, when);
  - managers only (never switchable), archived items only, nothing open on it, not restorable;
  - the manager types the item's name to confirm;
  - the SKU is freed.
- **The proposal in short:**
  - **The callable** `deleteArchivedItem` (class `write`, uniform `ITEM_NOT_FOUND`, `requestId` idempotency, rate limit `deleteArchivedItemPerHourPerUser` failing closed). One transaction deletes the item and its SKU guard (only its own), creates a server-only tombstone `itemDeletions/{itemId}`, and writes the audit entry `item.deleted_permanently` (`targetType: 'deleted_item'`, metadata the name only).
  - **The purge:** a private Cloud Tasks function, `purgeItemChunk`, then removes the history in chunks of 2,000 from a checkpoint. A sweep re-enqueues a stalled one. The item goes first, so a half-deleted item can't be read, restored or flagged by `integrityCheck`.
  - **One fenced exception to S-4 / D-008:** one delete function each for movements and audit entries, importable only from the deletion folder, refusing without a tombstone, with a source scan test. A registry coverage test makes every item-keyed collection declare its deletion.
- **Already true, so not new:** an archived item has nothing open, isn't counted in `itemCount`, and its name was never unique. Only its SKU guard is held.
- **Depends on** Phase 7 slice 5's Cloud Tasks setup.
- **Open:** orders and stock count requests shared with other items (Q1, Q2); ended imports' rows (Q3); how to find its stock count rows (Q4: a scan, or a new field and collection-group index); read-only companies (Q5); renaming D-119's "Delete item" (which archives) to "Archive" (Q6); the name match (Q7); the rate limit (Q8).

### D-152 — Bug batch 4: "New supplier…" and "New location…" in the item form (owner, 2026-11-03)

- **Screen only.** No functions, rules, index or data change: entries are made by the existing `createReferenceEntry`, which allows suppliers and locations to managers only (`manage_catalog`).
- **How "New category…" works, unchanged (D-077):** `CategoryPicker` (`features/items/components/category-picker.tsx`) is the Category dropdown with a last option, "New category…" (value `__new__`), for **every member** (`create_categories`). Choosing it opens the picker's own small dialog (one name field); the dropdown is controlled, so it never shows `__new__`. Saved, the category is remembered in the session's names (`rememberReferenceName`, no read), added to the picker's own list, and selected.
- **The two new options mirror it:** `ReferencePicker` (`features/items/components/reference-picker.tsx`) replaces the form's plain Supplier and Location dropdowns.
  - For **managers only** (`canDo(role, 'manage_catalog')`, passed from Add item and Edit as `newReference`), the dropdown ends with **New supplier…** or **New location…**. Employees see the dropdowns as before.
  - Choosing it opens the **Catalog's own dialog** (`EntryDialog`, the same fields, checks and messages: a supplier's name, contact name, email, phone and notes; a location's name and notes).
  - Saved: the entry is selected and the rest of the form is untouched.
  - Cancelled or closed: nothing changes and the dropdown keeps its value (it never changed), with focus back on it (the dialog returns focus to its opener).
  - Keyboard: the dropdown is a native select, so choosing the option with the keyboard is the browser's own, as with "New category…"; the dialog then works by keyboard alone (Escape cancels, Enter saves).
- **The reuse needed no boundary change:** web features have no import rule between them, and `CategoryPicker` already imports the catalog's client. `EntryDialog`'s `onDone` now also hands back an add's new entry (`{ id, name }`). The Catalog ignores it, so the Catalog page and its dialogs are unchanged.
- **Where:** Add item, Edit, and Duplicate (which is Add item pre-filled), each through the one `ItemForm`; nowhere else has these dropdowns.
- **Failures, in the open dialog (the Catalog's messages):**
  - a name taken by an active entry, ignoring case ("There's already a supplier called …");
  - a name taken by an archived one ("An archived supplier already uses the name “…”. Restore it from Archived, or choose another name.");
  - a failed save (retrying reuses the request ID, so it can't add two);
  - a company that became read-only or deactivated meanwhile: said, and the page reads its access again (`onEntitlementChange`), which replaces the form with its read-only notice.
- **Not offered** in a read-only or deactivated company: Add item and Edit show their read-only notice instead of the form, as before.
- **Tests:**
  - **Component:** `item-create-view.test.tsx` covers the options for managers and not employees, the supplier dialog's fields, save, selection and the form kept, a location, Cancel, the taken and archived names, a failed save, and read-only meanwhile. `item-edit-view.test.tsx` covers the options on Edit, for a manager and not an employee allowed to edit. The 9 new tests failed before the change.
  - **E2E journey 3** at both widths: Cancel (value and focus), save and select (the item's name kept), the same name in other letters refused, a location's dialog by keyboard alone (Escape cancels with focus back, typing and Enter saves), both in Firestore with the item pointing at them, the dialog in light and dark with axe, and an employee's dropdowns.

### D-153 — Phase 7, Import slice 5: the commit through Cloud Tasks, on the server (owner, 2026-11-03)

**Server only, not deployed.** The design is D-133 §7–§9 ([design/phase-7-import.md](design/phase-7-import.md)), amended as below. Owner steps: CLOUD_DEV_RUNBOOK §62 (the Cloud Tasks API first; every function; 52 functions after it).

- **The owner's answers:**
  1. **A running commit can be cancelled:** the next row document stops, what is written stays, and the answer and `import.cancelled` say how far it got. Amends §7 ("A running commit can't be cancelled").
  2. **Audit as the note says:** `import.started`, then `import.completed` or `import.paused`, and one `item.imported` per created or updated item (field names only).
  3. **A full cost history (500, D-136):** the row's other changes apply, the cost stays as it was, and the row and the final report say "Cost not changed: this item’s cost history is full." (`ROW_COST_HISTORY_FULL`).
- **Built:**
  - **`commitImport`** (managers, `import_data`, class `write`, `commitImportPerHourPerUser`, failing closed): the job `preview_ready`, the preview under 24 hours old, at least one New or Updated row, room in the plan for its new items now (`PLAN_LIMIT_EXCEEDED`), the lock its own. It sets `committing`, the committer (uid and name), `commitRequestId`, `commitRound` 0 and `progress`, writes `import.started`, and enqueues the first task. A second call returns the state.
  - **`importChunk`**, a Cloud Tasks function (`onTaskDispatched`), **private: no `invoker`**, so only its queue can invoke it. Queue settings (`TASK_FUNCTIONS`, pinned by a test): 5 attempts with backoff 10 s to 5 minutes, at most 10 at once and 5 a second, 300 s, 1 GiB. Retrying is always safe (below); an import's tasks run one after another anyway, so the rate only bounds how many companies' commits write at once. The last attempt's failure pauses the job instead of dropping it.
    - **Who commits:** from the job, through `contextForImportCommitter` (ESLint: only the commit service), never from the task. Every transaction re-runs the access re-check (membership, the manager role, entitlement `write`); a refusal **pauses** the job (`read_only` or `committer`).
    - **New references first,** 100 per transaction (the entry, its name guard, `{kind}.created` with the job's ID): 50 rows naming 3 new names each would pass a row document's 500-write limit. A name taken meanwhile is left alone and the rows use that entry; a kind at 500 entries makes no more, and rows naming those are Not imported (`ROW_REF_LIMIT`).
    - **Each row document, one transaction, all or nothing:** the job still committing in this round; the document not yet `committed`.
      - **A New row:** the item as `createItem` makes it, its ID derived from the company, job and row (never from who commits), its SKU guard, and one `imp_{jobId}_{rowNo}` movement (0 included) instead of `init_`. The plan's room is checked row by row (`ROW_PLAN_LIMIT`), and a SKU taken meanwhile gives `ROW_SKU_TAKEN`.
      - **An Updated row:** re-read; a new `version` (`ROW_CHANGED`), archived (`ROW_ITEM_ARCHIVED`), or with `set` a quantity other than the preview's (`ROW_STOCK_CHANGED`) is **Changed meanwhile, never overwritten**. Only the fields in the write change: blank cells are absent from it, so they keep what's there, and custom values merge. Details bump `version`; a quantity, by the stock rules (precision, negative stock: `ROW_NEGATIVE`), doesn't. One `imp_` movement with usage zeros (D-101). Never `procurement`, the confirm-request fields or the photo.
      - **Quantities follow the job's mode exactly:** a row's write that disagrees with it is a server fault, never applied.
      - **Costs** go through the manager-only cost path, with history.
      - **The document** marks itself `committed` with each row's `result`, and moves the job's `progress` in the same transaction, with usage written once per document.
    - **The last task** ends the job: `completed`, or `completed_with_errors` when anything was changed meanwhile, not imported, or a problem at the preview. It frees the lock, writes `import.completed`, and the one `import.completed` event at `import_completed_{jobId}` with `{ jobId, created, updated, lowCount, outCount }` and up to 20 items it left low or out. The items sit beside the payload, which holds only scalars: a new event field allowed only on this type, as `audience` is. Then the final problem report: the preview's problems and the commit's, with each row's cells read again from the source. No `item.low_stock` events. A new item at 0 counts as out (D-121).
  - **`resumeImport`** (as `commitImport`, the same limit): a paused job, or one with no progress for 15 minutes. The caller becomes the committer, and `commitRound` + 1 starts a new chain from the checkpoint; a task of an older round stops, so two chains never write. Rows not yet applied still compare their base, so anything edited meanwhile becomes Changed meanwhile.
  - **`cancelImport`** now also takes a committing job (answer 1).
  - **Not audited:** a resume, which isn't in the owner's list; the job keeps `resumedBy` and `resumedAt`.
- **A retry writes nothing twice:** the job's `progress` and the document's results commit together, so a repeated task finds the document done. The `committed` flag is a second guard, tested on its own. Item and movement IDs are derived, task names are fixed (`imp-{jobId}-{round}-{n}`), and the end runs once (the job no longer committing).
- **Cost (DATABASE_SCHEMA §7.0):**
  - **Measured** for 5,000 rows (2,500 new, 2,500 updates): about 6,100 reads and 17,757 writes.
  - **Worst case** (every row with a cost change, three new names, a SKU change): about 42,000 reads and 40,000 writes.
- **Tests:**
  - **`commit.test.ts`, 33 tests:**
    - every refusal, and the rate limit failing closed;
    - new items, references first, a SKU taken and the plan full meanwhile;
    - each Changed meanwhile case, and each quantity mode, `ignore` included;
    - a disagreeing write never applied; blank cells and custom merge; procurement untouched; negative stock;
    - the cost path and the full history;
    - a repeated task and a task cut off mid-way; the committed second guard;
    - the end, its event, items and lock, and a repeated end;
    - pause on read-only and on a demoted committer; resume by another manager; an edit during the pause; a stale chain;
    - cancel during a commit;
    - the 5,000-row cost.
  - **Elsewhere:**
    - `import-chunk.test.ts`: task queue only, no invoker, the settings;
    - the shared schema tests;
    - `import-jobs.test.ts`: cancel's statuses;
    - `movement-repo.test.ts`: the new writer;
    - over the wire (`tests/integration/imports.test.ts`): an end-to-end commit **through the Cloud Tasks emulator** (added to the emulator suite), the results read through the rules, and the battery for both callables (two companies, every actor);
    - tenant isolation and the entitlement contract.
- **Mutation checks (§15), 14:**
  - **Caught, 13:**
    - a chunk written twice (the committed guard);
    - the quantity mode defaulting; a disagreeing write applied;
    - a blank cell clearing a field (description; custom replaced);
    - the conflict check removed (version; stock);
    - an archived item updated;
    - the lock not released;
    - `import.completed` missing;
    - an older chain writing;
    - the task function made public (`invoker: 'public'`);
    - cancel during a commit refused.
  - **Survived, 1:** "`import.completed` repeated", with the end's own transaction guard removed. A repeated last task already stops before the end (the job is no longer committing). The guard matters only when two copies of the last task end at the same moment, which Cloud Tasks' at-least-once delivery allows, and which the in-memory Firestore (no optimistic locking) can't reproduce.
- **Cloud check:** `cloud-check-imports.mjs` gains the commit line. It makes two items and previews a file that adds one and updates both. It changes one item's stock after the preview, commits, and checks the items, movements, audit, event, rules read and lock; cleanup as before. 612 lines (480 before).
- **Not done here:** the screens, the Activity sentences for `import.*` and `item.imported`, and the result screen (slice 6). A real 5,000-row run in the cloud is the owner's (§62.11).

### D-154 — Bug batch 5: "Delete item" is "Archive item" (owner, 2026-11-03)

- **Screen only** (D-151's Q6, done before permanent deletion is built, so that "delete" means one thing). No callable, data, audit action or route changes: the action still calls `archiveItem`.
- **Every place it appeared, and what it says now.** One set of words, `ARCHIVE_ITEM_MESSAGES` in `item-row.tsx`, shared by both screens:
  - **The Items row "⋯" menu** (managers, active items): **Archive item** (was Delete item). Off in a read-only company with "Your trial has ended, so archiving items is turned off." (was "deleting items").
  - **Its dialog:**
    - title **Archive “<name>”?** (was Delete “<name>”?);
    - body "Archiving hides the item from your lists and keeps all its history. Its SKU stays reserved. A manager can restore it from Archived.", plus "Its low-stock report will be cancelled." when reported;
    - button **Archive item** (was Delete item), busy "Archiving…" (was "Deleting…").
  - **Done:** "Archived “<name>”. Its history is kept, and a manager can restore it from Archived." (was "Deleted “<name>”. …").
  - **The item page's "⋯" menu:** **Archive item** (was Archive), with the same dialog and done message. Its body was "It leaves the item list and keeps its history. Its SKU stays reserved. You can restore it." Off on an item on order with its reason, as before.
  - **History and Activity** already said "archived" ("archived the item “Primer”", "the item was archived"): unchanged.
- **Unchanged:** the Catalog's "Archive" for categories, suppliers, locations and custom fields (not the item action); Restore; the archived item's notice.
- **Tests:**
  - **Component:** `items-view.test.tsx` covers the menu, the dialog's title, body and button, the done message, no "delet" in the dialog, and the read-only reason. `item-detail-view.test.tsx` covers the menu and the same dialog and done message. `photo-thumb.test.tsx` covers the renamed prop.
  - **E2E:** journeys 3-items, 7, 12 and 18.
  - The changed tests failed before the change.

### D-155 — Activity in the Graphite & tangerine style, with day headings; Home's Recent activity too (owner, 2026-11-03; numbered D-149 in PR #4, renumbered at the merge because our D-149 is staging)

The owner approved the Activity mock-ups (phone and desktop, the Design canvas) and asked for the same day headings on Home's Recent activity. Amends D-069's log layout and D-117's Recent activity rows.

- **Day headings:** entries are grouped by the company's calendar day under "TODAY", "YESTERDAY", then "MON 2 NOV" (History's labels, D-100, now shared in `lib/format/day-groups.ts`); each row shows only the time, as the heading gives the day. Each day's rows sit in one white card.
- **Activity:** a large title with "What your team did, newest first"; Log and Requests as a two-way switch; Refresh as an icon beside the title on a phone and a labelled pill from 640 px. A row: the person's initials (a neutral mark for Pilotbin or no person), the sentence, the time, and a decorative tag for the kind of change: Report (tangerine), +N or Received for a delivery (green), Confirm (honey), Order, Item, Member, Settings, Catalog or Account (grey). The log never holds stock used or counted, so those have no amounts here; they stay on History and Home.
- **Home's Recent activity:** the same day headings above its rows; each row's line ends with the time.
- No reads, writes, permissions or messages change (one new line, the Activity intro).

### D-156 — The new Pilotbin logo, with no tile (owner, 2026-11-03)

The owner supplied a new logo and asked for no orange background behind it. **Replaces D-127's Block P mark and its tangerine tile.**

- **The mark:** five rounded blocks reading as a "P": three graphite squares down the left (#23262B), a grey block (#5E6164) and an orange block (#E27838) to their right. `LogoMark` in `components/ui/logo.tsx`, drawn straight on the chrome, 40 px tall, beside "Pilotbin" and the company (the header and the sign-in screens).
- **Tokens:** `brand-mark`, `brand-mark-soft`, `brand-mark-accent`; in the dark theme the graphite and grey blocks turn light (#E8EAED, #9AA1AC) and the orange brightens (#F5843D), so the mark stays visible. Each passes 3:1 on the chrome in both themes (`theme-contrast.test.ts`). `brand-tile` and `brand-tile-fg` are gone.
- **Favicon** (`app/icon.svg`): the same mark on a transparent background, with light blocks when the browser is in dark mode.
- **Shapes amended by D-165** (2026-11-06): the grey and orange blocks each have one large curved corner.

### D-157 — Catalog in the Graphite & tangerine style (owner, 2026-11-03)

The owner approved the Catalog mock-ups (phone and desktop, the Design canvas). Amends D-073/D-074's list layout and D-109's row actions; keeps D-150's "Stock count request" name.

- **Header:** a large "Catalog" title with "The lists your items pick from"; the open list's Add button (tangerine: "Add category", "Add supplier", "Add custom field") beside it from 640 px, full width under the tabs on a phone. One button, placed through a header slot; a list shown on its own keeps it inline.
- **Tabs:** Categories, Suppliers, Locations, Custom fields as a graphite switch (2 × 2 on a phone, one row from 640 px); still WAI-ARIA tabs with arrow keys, Home and End.
- **Counts:** the open list shows how many active entries it has ("7 categories"). The mock-up's count on every tab was left out: it would need a live listener per list on every visit, where the page now reads only the open one.
- **One white list card:** rows split by lines, each with the list's icon, the name, its detail line (a supplier's contact, notes, a field's type) under the name on a phone and as its own column from 640 px (Supplier / Contact, Category / Notes, Field / Type), then **Edit** and **"⋯"**. **Archive moves into "⋯" for every list** (suppliers and custom fields too); categories and locations keep Stock count request there (D-150), off with why in a read-only company.
- **Archived:** a dashed "Archived suppliers" panel with its count, folded; each row has Restore.
- No reads, writes, permissions or messages change.

### D-158 — Settings in the Graphite & tangerine style: four cards, one Save bar each (owner, 2026-11-03)

The owner approved the Settings mock-ups (phone and desktop, the Design canvas). Amends D-068 §5's one card per section, D-120's Deactivate heading and D-135/D-136's card titles; the saving rules (base version, silent rebase, conflict choice) are unchanged.

- **Header:** a large "Settings" title with "How <company> runs in Pilotbin". Jump links to the cards: a scrolling row of pills on a phone, a column beside the cards from 1024 px that stays in view.
- **Four cards:** **Company** (name and time zone, `updateCompany`; currency, `updateCompanySettings`), **Stock and follow-ups** (the below-zero switch; the three follow-up limits, with "days" or "times" inside each box), **What employees can do** (the switches at each row's end; under them a grey panel with what everyone always can and what only managers can), **Company status** (one heading in both states; Deactivate as an outlined tangerine button; Reactivate unchanged).
- **One bar per card:** "Unsaved changes" with Undo and Save while anything in it is edited; otherwise "All saved" (or "Saved.") and Save off. Save saves each edited part with its own callable and version; each part shows its own error or conflict choice, and its fields are off while it saves or waits for a choice. A part edited back to its saved value says "No changes to save." unless another part saved. No bar in a read-only company.
- Labels: "Wait before allowing a follow-up (days)" is "Wait before the first follow-up", the unit now inside the box.
- No reads, writes, permissions or callables change.
- **Fixed (2026-11-03; CI was red on `ec1d889`):** a card's status line showed an earlier part's "Saved." while another part of the same card was saving, and kept showing it (or "All saved") while a part waited for a conflict choice. Journey 2's silent-rebase step read that stale "Saved." as the end of its save and counted calls too early ("expected 1 to be 2"). Now the line speaks only for the parts the latest Save sent: "Saving…" while they run, their "Saved." or "No changes to save." after, and nothing positive while a conflict waits. Behaviour is otherwise as before: each part's own callable and version, the silent rebase, partial failures (a failed part keeps its edits, shows its error, the line says "Unsaved changes" and Save retries only it), read-only and deactivated companies, employees' notice, and the audit entries. Tests: two in `settings-view.test.tsx` (both failed before the fix); journey 2 unchanged and passing; journey 19's "is deactivated." notice looked up exactly, since the Company status card's new line starts with the same words. Also found by the full run: `imports.test.ts` (D-144's "20 at most, names unique ignoring case") deleted the first saved mapping by ID, which was "Mapping 3" itself one time in twenty; it now deletes one by name that isn't.

### D-159 — Phase 7, Import slice 6: the screens (owner, 2026-11-04)

The owner approved the design note [design/phase-7-import-screens.md](design/phase-7-import-screens.md) as summarised, with five answers: (1) two commits, **6a** Past imports and File → Preview, **6b** the commit onward with the server additions, a review after each; (2) built from the note's wireframes, with screenshots at 390 and 1280 px, light and dark, before each commit; (3) yes to all three server additions (final counts on the import, the report-download fix with a test that reproduces the bug first, an audit entry for a resume), all in 6b; (4) no file name in Activity; (5) the header buttons may wrap on a phone (the owner checks it in staging).

- **6a built (the web, and one shared change: the duplicate problem's key and value, below; no reads, rules, indexes or callables change):**
  - **Items → Import** (`/c/items/import/`), managers only: an **Import** pill in the Items header beside Restock (a read-only company keeps it), **Import items**, and **Past imports** newest first, 25 a page, each with the file name, who, when, a status pill (dot and words) and the counts. An employee gets "Only managers can import." and nothing is read.
  - **One import** (`/c/items/import/job/?job=…`; the note said `?id=`, changed to match `?item=` and `?request=`, D-042): a listener on the job decides the step, so a reload, another tab or another manager lands on the same one. "Step n of 5", and the step's heading takes focus. A visible **Cancel import** before the commit (the owner's review: first built as a "⋯" menu holding only it), confirmed in a sheet; off with the reason under it in a read-only company.
  - **File:** a real file input and a drop zone; the kind and the 5 MB ceiling checked in the browser as hints; then `createImportJob`, the upload to the job's path with its content type, and `startParse`. One set of request IDs per chosen file, kept when the same file is chosen again, so a retry never makes a second job or meets its own lock; an upload a reload lost is cancelled before a new job starts, and never one this tab is sending. `IMPORT_IN_PROGRESS` offers **Open it**.
  - **Sheet, Columns, Options:** the first rows with the heading row marked and "My headings are in row [n]"; one card per target with three samples, "Suggested" marks, a column used once, saved mappings (apply, save, delete); the options with `IMPORT_OPTION_DEFAULTS`, **the quantity mode and the decimal question with nothing selected**. Run preview is off with the reason until a mode is chosen, the question answered, and Name or SKU mapped. The decimal question is asked only about columns the import reads ("Don't change quantities" never reads Quantity). Choices before a preview are kept per job in sessionStorage; once a preview has run, its config is the source.
  - **Preview:** the counts as a pressed-button group, one row document per page of 50 (a read by its fixed ID), each row's diff ("Quantity 12 → 20", "Supplier (empty) → Acme", a new item's values) or its problems in words, the names to be added, **Download problem report** (only with problems), **Change options** and **Back to the preview**. What will keep Import off is said: nothing to import, over the plan's room, over a day old (with **Run it again**). Import and its confirm sheet come with 6b; until then the page says so.
  - **The owner's review of the 1280 light shots (2026-11-04):** an empty value reads "(empty)", not "—"; a duplicate says what is duplicated and what happens, "Same SKU (GL-1) as row 6. Neither row will be imported." ("None of these rows" for three or more; "and 3 more" past the 20 row numbers kept); Past imports and the job pages are as wide as Items (`max-w-5xl`), so their content lines up with it (Past imports was `max-w-3xl`, copied from Restock, not deliberate). The duplicate sentence needs what the copies share, so **the shared classifier now stores it on the problem** (`reason: 'sku' | 'name'` and the row's `value`; both fields already in the schema): a server change, so the cloud shows it after the next functions deploy. A preview stored before it reads "Also in rows 4 and 9. None of these rows will be imported." The problem report's sentence changes with it.
  - The decimal question names the mark ("does the “,” in 1,500 mark decimals or thousands?", answers "Decimals: 1,500 is between 1 and 2" and "Thousands: 1,500 is 1500"): the note's "one and a half" fits only 1,500.
- **Tests (6a):** 136 in `features/imports` (steps, draft, preview lines, the chosen file, the upload flow, the reads pinned, Past imports, and the job page through every step, with axe) and the Items header pill in `items-view.test.tsx`. Mutation checks, 11, all caught: a quantity mode or the decimal answer preselected; no quantity-mode check; Run preview on when read-only; the Import pill for employees; an employee's page reading the job; a stale draft beating the preview's config; the ignored quantity column asking about decimals; the 24-hour expiry ignored; a retry cancelling its own upload; the same file given a new job.
- **6b built, not deployed (owner steps: CLOUD_DEV_RUNBOOK §63):**
  - **Server (the owner's answer 3):**
    - **`result` on the job,** written by the end's own transaction: the counts (created, updated, changed meanwhile, not imported: commit failures plus the preview's problem rows, as `import.completed` says), the items left low or out (≤ 20, the event's list), and the first 20 rows changed meanwhile or not imported, each with its label (the Name cell, else the SKU) and its first problem. `reportRows` follows once the final report is written. No new reads or writes beyond one field and one small update after the report.
    - **The report download after a clean preview:** it was refused whenever the preview had no problems, so a commit's rows changed meanwhile or not imported had a report nobody could download. Now it is refused only when no report exists. The test reproducing it failed first (`ENTRY_NOT_FOUND`); the download's audit entry counts the final report's rows.
    - **`import.resumed`,** audited with the reason (the pause's, or `stalled`) and the counts so far.
  - **The confirm sheet:** Import… on the Preview step, off with why (nothing to import, over the plan's room, over a day old, the decimal question not answered in this visit, read-only); the sheet's plain summary ("45 new items and 120 updates.", "Quantities will be replaced for 120 items." / "added to the stock of" / "won't change.", the names to add, the rows with problems), then `commitImport`. The plan filled since the preview says so; a preview over a day old closes the sheet. The answer to the decimal question is remembered per job when a preview runs with it (the server's `decimalAsk` stays set whatever the answer).
  - **Progress:** "Imported 600 of 1,000 rows", a bar by row documents, "Adding 1 new category and 3 new suppliers…" while names are made first, changed meanwhile and not imported so far; a screen reader hears it at most every 10 seconds and at each quarter. **Stop import** asks first ("The 600 rows already imported stay. The other 400 rows won't be imported."). **Paused** says why in words, with Resume ("You'll be shown as the person importing."); a commit with no progress for 15 minutes offers Resume too. Both off in a read-only company.
  - **The result:** "Import finished", "… with problems" or "Import stopped"; who and when; the counts as tiles; "4 items are now low, 1 is out" with each item linked and Show low items; the rows changed meanwhile or not imported in words, "…and 14 more in the problem report."; the report when it has rows; View items and Past imports. A stopped import shows its progress counts, and an import finished before `result` existed does too. Past imports shows a finished import's result counts.
  - **Activity (§10):** sentences for `import.started`, `.completed`, `.paused` (standalone, by the committer), `.resumed`, `.cancelled` ("stopped an import after 600 rows (what was imported stays)"), `.report_downloaded`, `.template_saved` and `.template_deleted`, and `item.imported` ("added the item “Primer 1 L” by import", "updated the SKU, supplier, unit cost and quantity of “Primer 1 L” by import" (as reworded in the review, point 10)); a new category, supplier or location made by an import says "by import", as items do ("added the supplier “Acme” by import", the second review). Counts, modes, reasons and field names only, never the file name or a value (the owner's answer 4). A grey **Import** tag, and **View import** on an import's own entries.
  - **History:** an import's movement says "replaced the stock of “…” by import" or "added 8 box to “…” by import".
  - **The cloud check's commit line** also checks the result, the final report's row count and its download (its preview has no problems: the old refusal's case).
  - **Tests (6b):** shared (the result's schema and caps), functions (the result, its 20-row cap and labels, the resume audit, the download after a clean preview), over the wire (the result and `reportRows` after a real commit through the Tasks emulator, and the download), web (the progress helpers, the confirm sheet, progress, Stop, Resume, paused and stalled, the result, Past imports' counts, every Activity sentence and tag, the View import link, History's lines). Mutation checks, 13, all caught: the download refused after a clean preview; no `result`; the rows not applied uncapped; `notImported` without the preview's problems; a resume unaudited; Import… on with the decimal question open; Resume before 15 minutes; the live region on every change; the file name in Activity; import entries tagged Catalog; Stop without its sheet; Resume and Stop on in a read-only company; History's two lines swapped.
  - **The owner's review of the 6b screenshots (2026-11-04), ten points:**
    1. **The bar measures what the line says** (rows done of rows to import), not row documents: it sat at half beside "Imported 3 of 3 rows". That shot was a seeded state with impossible numbers; the seeds are now believable.
    2. **History's stock line (amends D-100, for every movement):** the old and new quantity, "4 → 2 each", where it said the change ("−2 → 2 each"). The change stays where it already was, the row's chip ("−2", as on Home). The Correct dialog shows the same line. Journeys 4 and 9 read the new line.
    3. **The result's counts agree with their tiles:** "Changed meanwhile" is counted **apart** from "Not imported", and the page says so. The rows are listed in two parts headed with the tiles' numbers ("Changed meanwhile · 1", "Not imported · 2"). Not imported lists the rows refused at the commit, and says how many had problems in the preview. Each part has its own "…and N more in the problem report".
    4. **The paused message** is in the past tense ("stopped being a manager while it ran": the person may be a manager again), and says **"you"** when the viewer is the person it ran as. The server's check is unchanged: it pauses with `committer` when the role re-check refuses (`PERMISSION_DENIED`), which commit.test.ts covers. The screenshot named the viewer because the seeded document said so.
    5. **"Importing" at 3 of 3, "hasn't moved for 15 minutes":** also a seeded state, not the finish step. The same run's real commit through the Tasks emulator finished ("Import finished with problems"), as `tests/integration/imports.test.ts` checks over the wire.
    6. **Focus rings on headings:** focus still moves to each step's heading, but its ring shows only after keyboard use. Browsers count a script's focus as `:focus-visible` after a page load, so `lib/focus/quiet-focus.ts` remembers the last input and marks a heading focused after a pointer or a load `data-quiet-focus`, which globals.css draws without a ring. Used by the import's steps; other pages that focus headings can adopt it.
    7. **No automatic low-stock report after an import, by design:** "Not reported" is Restock's state, and no stock change ever opens a report on its own (FR-LOW-04): reports come from members. The automatic alert, `item.low_stock`, is replaced during an import by the one `import.completed` summary listing the items left low or out (FR-IMP-11, D-133 §8), so a large import doesn't send an alert per item. The item itself shows Low (the commit recomputes `lowStock`).
    8. **History's filter chips wrap** instead of scrolling out of sight.
    9. **One wording:** Past imports says "Finished" and "Finished with problems", as the headings say "Import finished" and "Import finished with problems".
    10. **Activity:** "updated the supplier and quantity of “Primer 1 L” by import" (the fields, then the quantity when it changed; History says how).
  - **The owner's second review (2026-11-04), approved after four changes:**
    1. **Stalled:** "It keeps going if you leave this page." becomes "It may have stopped. Resume continues it from where it got to." while Resume is offered for a stall.
    2. **Activity:** new categories, suppliers and locations made by an import say "added the supplier “Acme” by import", as items do.
    3. **Not imported says which rows and why:** after the rows refused at the commit, it lists the preview's problem rows with their reasons ("Row 5 · Brush 2": Same SKU (BR-2) as row 6. Neither row will be imported."), up to 20 in all, from the first problem row document (one read). More than 20: "…and N more: download the problem report below to see them all." If that read fails: "Download the problem report below to see which rows and why."
    4. **The confirm sheet** adds "Each change is recorded in the item's History.", which is true as built: a quantity change is an `imp_` stock movement, and a field change an `item.imported` entry in History's Edits.
  - **The owner's staging test (2026-11-04), four wording fixes:**
    1. **History** doesn't list the quantity in an import's "updated the … of “…” by import" sentence, since the import's stock line sits beside it. Activity keeps it, because Activity shows no stock lines (D-155).
    2. **A unit cost written by an import says "by import"** ("added a unit cost to “Primer 1 L” by import"). The cost's audit entry now carries the import's `jobId`; costs set by hand are unchanged.
    3. **A new item's first import movement** reads "set the starting stock of “Gloves” to 30 box by import", with "Started at 30 box" as its line. History knows it by the movement starting from 0 at the item's own `createdAt` (both are written in one transaction), so no field is added.
    4. **The confirm sheet counts the stock that actually changes:** "Stock quantities will change for 5 items: the file's numbers replace them" (or "are added to them"), or "won't change for items you already have"; then "New items start with the file's quantity" (or "at 0" when quantities aren't read). `summary.quantityChanges` now counts existing items whose stock changes, not new items, in the shared classifier, so it applies to previews run after the next functions deploy.
  - **One time per imported row (the owner's review of the staging shots):** History showed "added the item" a minute after its starting stock. Audit entries took the server's time at the commit, while the row's item and movement take the commit step's clock (`ctx.now`, read at the transaction's start, seconds earlier). `writeAudit` now takes an optional time; an import passes its row's time for `item.imported` and for the unit-cost entry it writes, so a row's item, movement and entries share one. Every other audit entry keeps the server time. The test (all four times equal) failed before the change.
  - **For slice 7:** `run-e2e.mjs` starts the emulators without Cloud Tasks, so journey 22's commit would pause; it needs `tasks` added, as the emulator suite has since D-153.

### D-160 — The marketing site, www.pilotbin.com (owner, 2026-11-04)

The owner approved the design note [design/marketing-site.md](design/marketing-site.md) with its §9 answers, and the build after two screenshot reviews. Where the build differs from the note is its §10, every point accepted by the owner's approval of the screenshots. Built, not deployed: the owner's steps are RELEASE_RUNBOOK §7.0.

- **The site (`apps/site`):** the owner's page, its CSS and script moved out so a strict CSP allows no inline script or style (its 35 inline styles became classes); built by esbuild into `apps/site/dist`; self-hosted fonts (OFL, licences beside them), so nothing leaves the visitor's browser until a form is sent; Firebase loads only on a form's first submit. The §6 wording ("coming soon", "planned", "early access", planned pricing), the consent lines by version, the head tags, `robots.txt`, `sitemap.xml`, and a share image rendered from the hero (`apps/site/scripts/render-og-image.mjs`).
- **Hosting:** `firebase.site.json` (`pilotbin-prod-marketing`) and `firebase.site.dev.json` (`pilotbin-dev-marketing`, `noindex`), deployed with `--config`; the app's `firebase.json` is unchanged. `scripts/check-site-build.mjs` refuses an emulator build, another project's build, another key, an inline script or style, or Google Fonts. A cloud build reads its web app from `firebase/site-apps.json` (empty until the owner's entries) and checks the API key's fingerprint, as the app's build does.
- **The forms:** `joinWaitlist` and `sendContactMessage`, the only public callables that write (the manifest test pins the public set). Limited-use App Check tokens (`consumeAppCheckToken`; a token seen before is refused). Strict input; a honeypot answered as a success with nothing written or counted; one success answer, new or repeated; the consent text looked up by version on the server; 5 an hour per address across both forms and 500 a day for the project, each failing closed without its `platformConfig.rateLimits` key; the kill switch `featureFlags.siteForms` (`SITE_FORMS_OFF`, a new error code). The address is the last `X-Forwarded-For` entry, the one Google's front end appends (`rawRequest.ip` under `trust proxy` is the first, which a caller can forge), kept only as an HMAC under `SITE_IP_SALT`. `siteWaitlist/{sha256(email)}` (one entry per address) and `siteContactMessages/{id}` (`deleteAt` 12 months on, a TTL policy), both denied to every client.
- **Owner tools:** `pnpm site-forms --export waitlist|contact --out <file>` (a new file only, owner-readable, every cell neutralised) and `--delete <email> [--apply]` (shows, then removes after a typed confirmation), against `pilotbin-dev` or `pilotbin-prod` by name only; `cloud-check-site-forms` (dev, eleven lines, including a forged `X-Forwarded-For` counting on the caller's own counter and a limited-use token refused the second time).
- **Accessibility:** axe on every view at 390 and 1280 px, light and dark. The page's own palette failed it in 44 places, so five tokens moved, each keeping its hue (§10.3); text on tangerine is #1E2530; the wide tables are focusable regions.
- **The owner's review (2026-11-04):** on phones the spreadsheet comparison stacks into cards and Compare plans keeps its feature column with an edge shadow; the privacy page lists the optional answer, the consent record, the hashed-address count, reCAPTCHA and App Check, and the retention periods (the lawyer-review banner stays); "Join the waitlist" everywhere and "A few emails: early access and launch. No spam."; no paid plan is configured yet, so every item and member limit says "(planned)" and the trial is stated as the one live plan (checked against `plans/trial`); the launch date and Ultra's member limit are one constant each (`apps/site/site.config.mjs`; the owner confirms 5 or 9); the status message sits directly under the submit button, and a sent form's button stays disabled (it comes back after a refusal).
- **Tests:** shared (the inputs, consent texts, the new rate-limit subjects, the registry), functions (the service: every rule, the honeypot, the duplicate, `deleteAt`, the limits and switch failing closed, the IP never stored; the wrapper's limited-use tokens and the address; the export script), rules for both collections and every actor, the forms over the wire, the build checks, the site's page test (every hash link, no inline script, labels, consent under every form, no unqualified claim, no Google Fonts, the tags, the payloads against the server's schemas, the constants, the planned limits, the button and message), and E2E journey 25 (every view under the real CSP with no request off the machine, axe, the tables on a phone, both forms, the honeypot, the switch off, the review states).

### D-161 — The site's web app: `--print-entry` and RELEASE_RUNBOOK §7.0 step 1 (owner, 2026-11-05)

Reading §7.0 step 1 for `pilotbin-dev` found four gaps; the owner approved the fixes.

- **`node apps/site/scripts/build.mjs --project <id> --print-entry [--app <App ID>]`:** as `build-web.mjs --print-entry` does for the app, it looks the site's web app up with the owner's CLI login (`--app` until the project has an entry) and shows Firebase's project ID, project number, app ID, key fingerprint and bucket next to the entry's, plus the entry's App Check site key (not in Firebase's web config); for a project with no entry, a draft of its public values. It never prints the key, builds nothing, needs no commit or push (a cloud build still needs both), and exits 0 only when every row is `same`. It is step 1's proof, in place of a build that could only run after a push.
- **Step 1, rewritten as a–e:** create the Hosting site (no step did); the web app; the reCAPTCHA Enterprise key with exact hosts, since a key takes no `*` (dev lists `pilotbin-dev-marketing.web.app` alone, as its preview channels send no forms; prod lists `www.pilotbin.com`, and §7.4 adds the preview channel's host after its first deploy, kept on later deploys); App Check; and the browser API key's referrers, which App Check's token exchange needs. The design note's two `--preview-*` lines say the same.
- **The entries themselves** stay the owner's: each is its own commit, from the public values the owner gives.
- **Tests:** the rows and the draft (every field, each difference, the key never in the output) and the script's refusals before any lookup.

### D-162 — The site-forms cloud check: counters by document ID, the 401 hint, the token-verifier role (owner, 2026-11-05)

The owner's first full run of `cloud-check-site-forms` on `pilotbin-dev` passed 10 of 11, after granting `roles/firebaseappcheck.tokenVerifier` by hand.

- **The failing check** ("a forged X-Forwarded-For counts on this address's own counter", `exception:forged-forwarded:grpc-9`) was the check's own query, `rateLimits` filtered on `limit`: every `rateLimits` field is exempt from indexing (D-066), so the cloud refuses it as `FAILED_PRECONDITION`; the emulator ignores indexes, so no test saw it. The check now reads the counters by document ID (`siteFormsPerHourPerIp:` up to `siteFormsPerHourPerIp;`); the exemptions stay. The forms never ran that query, in either project. A test refuses any cloud check that filters a collection on a field `firestore.indexes.json` leaves unindexed.
- **The 401 hint:** a FAIL whose detail is `httpStatus=401` or `UNAUTHENTICATED` (in this check, always a valid token refused) prints a fixed `fix:` line naming the role. `failLine` takes a check's own fixes, keyed by the allowlisted detail.
- **RELEASE_RUNBOOK §7.0 step 5:** once per project, grant `roles/firebaseappcheck.tokenVerifier` to the forms' runtime service account (consuming a limited-use token needs it), with its proof; SECURITY names the role.

### D-163 — Journey 18 waits for the read-only state before reading the row menu (2026-11-05)

CI failed on `d8f00b9` in journey 18 (D-119): after "More actions for Glue", the "Archive item" menu item's `aria-disabled` read `null`. The test opened the menu straight after loading Items, but until `getEntitlement` answers, writes stay on (D-068), so the item is briefly enabled; a slower runner read it then. The test now waits for "Your trial has ended." (as journey 12 already does) and polls the attribute for `'true'` (up to 15 s), with no sleep. It still proves the same things: `aria-disabled="true"` and the reason. No product code changes.

- **The other journeys:** of the immediate state reads (`getAttribute`, `isDisabled`, `isChecked`), every other one follows a wait for the state it reads (the read-only notice, a held `getEntitlement`, the element that exists only with its data, such as the bell, which renders only once its counts have arrived) or reads a static attribute. None changed.

### D-164 — TTL policies are declared in `firestore.indexes.json` (owner, 2026-11-06)

The two TTL policies, `rateLimits.expiresAt` (D-066) and `siteContactMessages.deleteAt` (12 months), were set only by hand, and RELEASE_RUNBOOK §7.0 step 4 wrongly said `rateLimits.expiresAt` already had one in prod. The owner's `gcloud firestore fields ttls list` showed only `siteContactMessages/deleteAt` in both projects, though dev's `rateLimits` policy was recorded as Serving on 2026-10-20 (CLOUD_DEV_RUNBOOK §8). What removed it is not known; the installed CLI's code (below) does not.

- **The file:** the `rateLimits` / `expiresAt` override gets `"ttl": true`, and a new `siteContactMessages` / `deleteAt` override has `"ttl": true` and `"indexes": []`. D-066's exemptions stay: every `rateLimits` field, and now `deleteAt`, which nothing queries (the site-forms code and cloud check filter `siteContactMessages` only on `email`).
- **What the CLI does** (firebase-tools 15.34.0, `lib/firestore/api.js`, read 2026-11-06): `validateField` accepts an optional boolean `ttl` on a field override. On deploy, an override that differs from the project is patched with `indexConfig` and, when `ttl` is true, `ttlConfig: {}` (no update mask, so the TTL is turned on); one with no `ttl` is patched with `updateMask=indexConfig` and never changes the TTL; `ttl: false` turns it off. Field overrides in the project but not in the file, including any field with a TTL policy (the listing includes `ttlConfig:*`), are offered for deletion (default No; skipped when non-interactive without `--force`; deleted with `--force`), and a deletion clears the TTL. So before this change, a `--force` indexes deploy, or a Yes at that prompt, would have removed `siteContactMessages.deleteAt`'s policy.
- **The checks:** a test pins both TTL overrides (and the `rateLimits` exemptions). RELEASE_RUNBOOK §7.0 step 4 turns both on in each project and proves them with `gcloud firestore indexes fields describe … ` (`ttlConfig.state: ACTIVE`), again after every `firestore:indexes` deploy; never `--force` on an indexes deploy.

### D-165 — The logo's curved blocks (owner, 2026-11-06)

The owner chose a new version of D-156's mark (option A, "curved bowl"). **Amends D-156's shapes; its tokens, theme handling and favicon approach stay.**

- **The mark:** the same five blocks on the same grid (three graphite squares down the left, the grey block top right, the orange block middle right, nothing bottom right); the grey block's top-right corner and the orange block's bottom-right corner are large curves (radius 11 of the 36 × 48 grid, 458 of the 1500 × 2000 viewBox), so together they read as the bowl of a "P". The other corners keep radius 3 (125).
- **Colours** (sampled from the owner's PNG, transparent background): graphite #23262B, grey #5E6164, orange #E27937. The orange stays D-156's #E27838 everywhere (the site's #E27837 aligned to it): #E27937 is 2.99:1 on the white chrome, just under D-156's 3:1, and the two differ by one step of green. The site favicon's light blocks move to the sampled #23262B and #5E6164 (they were #232629 and #5F6265). The dark-theme colours are unchanged.
- **Source:** `docs/design/pilotbin-logo.svg` (fixed colours; `pilotbin-logo.png` is rendered from it). The site's inline logos and `favicon.svg`, the app's `LogoMark` and `app/icon.svg` draw the same paths. `og-image.png` was re-rendered. The app's change is its own commit touching only `apps/web`, so it can ship to prod on its own (a release branch from the web prod runs), while main's web needs import functions prod doesn't have yet.
- **No new raster icons:** neither app has an `.ico`, an apple-touch icon or a web manifest; none were added (SVG favicons only, as before).

### D-166 — The import commit accepts a new item's starting stock in every quantity mode (bug fix, 2026-11-06)

The owner's staging import (new items only, quantity mode other than `set`) paused after every `importChunk` retry failed with `INTERNAL quantity_mode_mismatch`; nothing was written.

- **Cause:** the preview writes a new item's quantity as its starting stock, `{ mode: 'set', to }`, in every mode (0 under `ignore`; D-159: "New items start with the file's quantity"). The commit's guard (`quantityOf` in `commit.ts`) required every row's mode to equal the job's, so any New row under `add` or `ignore` was refused. Units and unit costs play no part.
- **Fix:** the guard checks what the preview makes for the row's outcome: a New row is `set` (0 under `ignore`); an update follows the job's mode and has no quantity under `ignore`. Anything else is still a server fault, now including an `add` write on a New row, which the old guard accepted.
- **Why the tests missed it:** `commit.test.ts` builds row documents by hand and tested `add`/`ignore` only on updates; the integration test and `cloud-check-imports` commit under `set` only. New: commit tests for New rows under `add` and `ignore`, a classifier test pinning the New-row write in each mode, and an emulator test (real preview, real commit through Cloud Tasks) of the owner's file under `add` and `ignore`; the emulator test reproduced the staging error before the fix.
- **A job paused by this:** Resume after the fixed functions are deployed; it restarts from the first unwritten row document.

### D-167 — Production releases of functions, rules, indexes and the import infrastructure (owner, 2026-11-07)

RELEASE_RUNBOOK covered only the web app for production. Functions, rules and indexes followed CLOUD_DEV_RUNBOOK's slice steps, which are written for `pilotbin-dev`. `07caeb3` (imports, the site-forms functions, D-166) was released to `pilotbin-prod` on 2026-11-07 from a written plan, and that plan is now RELEASE_RUNBOOK §8.

- **The order:** a read-only snapshot, then the prerequisites, rules, indexes (with the TTL check), every function, then the web app. The snapshot covers the functions diff, the rules diff, indexes and TTL, Cloud Tasks, IAM, secrets and the lifecycle, and dry runs of `rateLimits` and `defaultUnits`. The prerequisites are the Cloud Tasks API, Enqueuer and Service Account User by name, `importChunk`'s invoker, `SITE_IP_SALT`, `rateLimits`, and the lifecycle with a saved rollback file. The web app goes last, and its rollback comes before the functions'.
- **`importChunk`'s invoker is granted and checked by hand:** dev's `importchunk` has `roles/run.invoker` for its compute account, and the binding survived full redeploys. Production's first deploy created it with no binding at all (`get-iam-policy` printed `null`), so Cloud Tasks' calls would have been refused. RELEASE_RUNBOOK §4's loop can't see that (it only looks for `allUsers`). §8.6 now checks the binding after every functions deploy.
- **Config is compared with the seed every release:** `pilotbin-dev`'s `defaultUnits` was still the list from before D-070, which the first run of D-166's cloud-check lines exposed. Both `rateLimits` and `defaultUnits` are dry-run before each production release. Changing `defaultUnits` stays the owner's call, and it affects only new companies.
- **Cloud checks use only units every project has** (`box`, `kg`; `pcs` as the unknown one): their companies take the project's list, not the seed's.
- **A production smoke test** is one small import. Its items, movements and audit entries are permanent.
- **Stale items fixed:**
  - Function counts are 54 since D-160 (CLOUD_DEV_RUNBOOK §62, §63).
  - There are 53 composite indexes since D-137 (CLOUD_DEV_RUNBOOK §10, the pre-launch list).
  - Production is `pilotbin-prod`, not the bare project `pilotbin` (CLOUD_DEV_RUNBOOK §10, IMPLEMENTATION_PLAN).
  - Every `--project dev` in CLOUD_DEV_RUNBOOK is now `--project pilotbin-dev`.
  - RELEASE_RUNBOOK §7.0 step 5 says a full functions deploy needs `SITE_IP_SALT` first.

### D-168 — The marketing site: generic wording, `/privacy` and `/terms`, the privacy page and the sender (owner, 2026-11-08)

The owner asked for the site to address any small or medium-sized business that uses supplies, not shops only, and for direct legal URLs and a privacy page that says only what the code does. Details are in [design/marketing-site.md](design/marketing-site.md) §10.12. Built, not deployed.

- **Wording:** "small and medium-sized businesses" wherever the audience is named, in the page, the head tags and the form labels; "Who it's for" adds dental offices and clinics and restaurant kitchens, claiming only built features; make-to-order stays one group of examples. Product descriptions (a note with the job name, the sample dashboard, About's founder story) keep their words. The form field (`shopAnswer`) and the consent texts are unchanged, so nothing the forms send or store changes.
- **URLs:** `/privacy` and `/terms` (with or without a trailing slash) are rewritten to `/index.html` in `firebase.site.json` and `firebase.site.dev.json`, and the script shows the view the path names; a hash still wins. The footer links to both on every view; the menu doesn't.
- **Privacy, matched to the code:** the page covers the website and its forms, not the app; no internet address is stored in the database, and the cloud provider's request logs may record one for a limited time (no period is stated, since none is verified); counters are deleted within a few days (TTL at the window end plus a day, and Firestore's TTL deletion lags up to about a day); a repeated waitlist entry records when it was last sent and how many times; data is stored in Canada; "If we add any service provider that handles this data, we'll update this page." New: "Email from Pilotbin" (what we send, the sender and mailing address in every email, unsubscribe by reply or email within 10 business days at most, the consent record kept as long as we email). The "Template only" banner is removed from both legal pages (owner, 2026-11-08).
- **The sender:** `SENDER` in `apps/site/site.config.mjs` (Pilotbin, hello@pilotbin.com, Ontario, Canada, `mailingAddress: ''`). The privacy and contact pages show the mailing address only once it is set; `fillPage` gains `{{#name}}…{{/name}}` sections and HTML-escapes every value. Public text says "Ontario, Canada" instead of Toronto.
- **Tests:** the site's page test (the paths, the footer and menu links, no "shop" in visible text, the privacy statements, the email section, no Toronto, the sender with and without a mailing address), the build test (both configs' rewrites), and journey 25's label.

### D-169 — The closed beta: a sign-up switch and an allowlist on `createCompany` (owner, 2026-11-08)

Anyone could sign up on app.pilotbin.com and get a company with a 30-day trial; nothing was invite-only. The owner chose option C of the sign-up report: a switch plus an allowlist, so a few chosen customers get in during the private beta. Steps: RELEASE_RUNBOOK §9.

- **The switch:** `featureFlags.companyCreation` on `platformConfig/global`. While it is not exactly `true`, `createCompany` refuses with a new code, `SIGN_UP_CLOSED` (`failed-precondition`), unless the caller's verified email is on the allowlist. Nothing is written when it refuses. The check sits after the retry check (a retry of a company already made still succeeds) and the employee-only refusal (D-106), and before the limits and the trial, so a refused caller learns nothing about either. When the switch is on, behaviour is unchanged. Invites (`acceptInvite`) never create a company, so invited people are unaffected, as are existing companies. An existing manager needs an entry too, to open another company while it is closed.
- **The allowlist:** `betaAllowlist/{sha256 of the email key}`, keyed as `siteWaitlist` is (`siteEmailKey`, then SHA-256), holding `{ email, addedAt, addedBy }`. It is server-only: the rules deny every client read and write, with rules tests. `createCompany` reads the caller's entry in its transaction, one more read in its existing `getAll`. An entry stays after use, and removing it doesn't touch companies already made.
- **The operator command:** `pnpm beta-access --project pilotbin-dev|pilotbin-prod --list | --add <email> [--apply] | --remove <email> [--apply]`, after `pnpm site-forms`:
  - both projects by name, the owner's ADC, no key files;
  - a dry run unless `--apply`;
  - `--remove --apply` needs a terminal and a typed `remove`;
  - `--add` re-checks in a transaction and never overwrites an entry.
- **A flag set wrongly by hand fails closed for `createCompany` only (amends how D-031's config is read):** the strict schema used to reject the whole document for a non-boolean flag or an unknown top-level field, which would have stopped every function that reads the config (the rate limiter runs on every callable). `parsePlatformConfigData` (shared), used by every server reader, now drops unknown top-level fields and non-boolean flags (or a `featureFlags` that isn't a map) before the strict parse. The flag then reads as off. A missing or malformed **required** value still fails closed. `platformConfigDocSchema` itself stays strict, for the seed and the registry's unknown-key test. `featureFlagOn` is true only for exactly `true`. `siteForms` gets the same tolerance for free.
- **The seed:** `featureFlags: { companyCreation: true }`, so the emulator, the tests and `dev:emulators` are unchanged. In the cloud, the flag is set by hand before the functions that read it are deployed: `true` in `pilotbin-dev`, `false` in `pilotbin-prod` (RELEASE_RUNBOOK §9.1). `seed-config --set featureFlags` must never run against a cloud project: it replaces the whole map (§8.2 step 5).
- **The screen:** the onboarding form shows "Pilotbin is in private beta" (a status message) with "Join the waitlist" (`https://www.pilotbin.com/#waitlist`), and "Go to your companies" for someone who has some. It appears in place of the form **after** Create company is pressed, as the limit message does: the page learns about the closed beta only from `createCompany`'s answer, and no new callable was added to ask beforehand.
- **What it doesn't stop:** a stranger can still create a Firebase Auth account (and `ensureProfile` its `users/{uid}`). They get no company, trial or data. Stopping the account itself would need Identity Platform (D-033).
- **Tests:**
  - **Shared:** the tolerant parse (a string flag, a non-map `featureFlags`, a top-level field, required values still failing, the schema still strict), the seed's flag, the registry entry.
  - **Functions:** `createCompany` closed for each kind of wrong flag, listed or not, nothing written and no limit read; the rate limiter with a string flag and a top-level field; the operator command.
  - **Rules:** deny all, even to the listed person.
  - **Emulator integration** (`closed-beta.test.ts`):
    - refused, then let in by `beta-access` (in-process), then removed;
    - an existing manager refused;
    - an invite accepted while closed;
    - a string flag, a top-level field and a non-map `featureFlags`: closed for `createCompany`, while `ensureProfile`, `inviteMember` and `getEntitlement` still work.
  - **Web:** the message, the links and axe.
  - **E2E journey 26:** the message at 360 and 1280 px, then the same screen creating the company once listed, and an invited person joining while it is closed.

### D-170 — After verifying, the app waits for a token that says so (owner, 2026-11-08)

On `pilotbin-prod`, a new account with no company got "Something went wrong" on every page after verifying its email. Its profile still said `emailVerified: false`, and the server logged nothing. Older accounts worked. The cause was in the web app, and it affects every project:

- **What happened:** the check-email page's watch (D-108) calls `user.reload()`. That marks the account verified and fires `onIdTokenChanged`, but it **doesn't fetch a new ID token**. The auth provider took `user.emailVerified` as true, and the page moved to `/onboarding/`, which cancelled the timer that would have refreshed the token. Everything that followed sent the old token, which still said `email_verified: false`:
  - the rules refused the memberships listener (`isSelf` needs the token's claim), so `/onboarding/` showed `LoadErrorScreen`;
  - `ensureProfile` saw nothing to change and wrote nothing.

  The old token is saved in the browser, so reloading didn't help until Firebase refreshed it (up to an hour) or the user signed in again. Dev looked fine because its checks tap "I've verified my email", which fetches a token straight away; a phone that returns from the mail app triggers the watch instead.

- **The fix (web app only; no function, rule or config change):**
  - **Verified means the token says so:** the auth provider sets `emailVerified` from the ID token's `email_verified` claim (`tokenEmailVerified`). If the account says verified but the token doesn't, the provider fetches a fresh token and the user stays unverified, on `/check-email/`, until it arrives. It does this at most **once per account and verification**: the guard resets on sign-out and once a token says verified. A token that still says unverified, or a failed refresh (offline), leaves the user on `/check-email/` with no loop and no error screen. An older event that resolves late never overrides a newer one.
  - **The check-email page:** after it notices the verification, it moves on only if the refresh worked. Otherwise it stays, with the watch and the button back.
  - **The memberships listener:** a listener the rules refused never retries by itself, so `useMemberships` opens it again **once** when a newer ID token arrives: at once if one came while it was being refused, else on the next one. A second refusal with the same token stays an error. A working listener is never reopened.
- **Already stuck accounts** recover on their next page load once the fix is deployed: the saved account says verified, so the provider fetches a fresh token.
- **Tests:**
  - **Web:** the stale token (one refresh, `/check-email/` until it arrives), the loop guard, a failed refresh, the guard resetting on sign-out, a late older event, the page staying when there's no fresh token, and `useMemberships` reopening once per newer token and never looping.
  - **E2E journey 27:** verified in the emulator, then a focus event with no tap. The create form appears, survives a reload and creates the company, at 360 and 1280 px. It failed on the old code with `expected 'Something went wrong' to be 'Create your company'`.

### D-171 — The Terms and Privacy Policy cover the app, and every user agrees to them (owner, 2026-11-09)

The app had no terms, and the site's pages covered only the site. The owner asked for both pages to cover the app, for agreement at sign-up, and for one screen that asks everyone else.

- **The pages:** `/privacy` and `/terms` on www.pilotbin.com now cover the app as well, in plain language (Ontario, PIPEDA). Every statement was checked against the code and config; the session report lists each claim with its source. They promise nothing the product doesn't do: no account or company deletion button (email support@pilotbin.com), no billing, Excel export planned before launch, the beta "as is" with no SLA. The banner stays removed (D-168, owner, 2026-11-09). App matters give support@pilotbin.com; everything else stays hello@pilotbin.com (owner).
- **The version:** `TERMS_VERSION` in `packages/shared` (the effective date, `2026-11-09`), shown as "Last updated" on both pages; a site test checks they match. Changing it asks everyone again.
- **Recording it:** `ensureProfile` takes an optional `acceptTermsVersion`, accepted only as `TERMS_VERSION`, and writes `termsVersion` and `termsAcceptedAt` (server time) on `users/{uid}`. Agreeing again to the same version changes nothing; an older version on record is replaced. No new callable (still 54 functions), and the rules don't change: they already let a client write only `displayName`, `lastCompanyId`, `locale` and `updatedAt`, now with tests for both new fields.
- **Sign-up:** a required "I agree to the Terms and Privacy Policy" box, with both links in a new tab; the account is created only when it is ticked, and sign-up records the agreement. If that call fails, the accept screen asks once instead.
- **The accept screen:** every page behind RequireAuth, and the invite page, waits for the profile to record `TERMS_VERSION` ("Before you continue", the two links, **I agree**, Sign out). It covers Google sign-ins, invitees and existing accounts; an invitee's pending invite waits in the tab and is accepted after. Unverified users (on /check-email, or waiting for a fresh token, D-170) pass through, so the D-170 fix is untouched. The profile listener retries once with a newer token, as the memberships listener does (`useRetryOnNewToken`). It is UX only, like RequireAuth: callables don't check the agreement.
- **Links in the app:** a Terms · Privacy footer under every screen (`PageFrame` and the company shell). The account menu stays "Sign out" only (D-121).
- **Release order:** the site, then functions, then the web app (RELEASE_RUNBOOK §10); new web before new functions would make "I agree" fail.
- **Tests:** shared (the version, the input, the user document, the sign-up box); emulator integration (recorded, kept, replaced on a bump, older versions refused); rules (no client write of either field); web (the box, the links, the gate, the screen, the hook); site (statements and the version); **E2E journey 28** (the box, a Google-style account, a version bump, an invitee), and every journey now ticks the box or agrees through `agreedUser`.

### D-172 — CI: the slow suites nightly and on demand, the fast checks on every push (owner, 2026-11-09)

**Workflow and docs only; no app code, no release script.** GitHub Actions averaged about $1.30 a day (about 162 billed Linux minutes at $0.008), nearly all `ci.yml`: about 3.75 runs a day of about 43 minutes, most of it the emulator suite and E2E (estimated from the steps; the repo's run history wasn't readable from here).

- **Pushes to `main` run only the fast checks** (format, typecheck, lint, unit tests, build). `SLOW_ON_PUSH_TO_MAIN: 'false'` in `ci.yml` is the switch; `'true'` brings the slow job back on every push that changes a path in `SLOW_PATHS`.
- **The slow job** (`emulators-e2e`, unchanged inside) runs:
  - **nightly** (06:37 UTC since 2026-11-16, off the hour so GitHub queues it less; was 07:00), only if `main` gained anything outside `docs/` since the last passing nightly run (the `nightly` job asks `gh` for that run's commit; none found, or a failed night, means it runs);
  - **on demand** (Actions → CI → Run workflow), always, after the fast checks;
  - **on pull requests**, after the fast checks, when a path in `SLOW_PATHS` changed. `SLOW_PATHS` is the code and everything the suites read: `apps/web`, `apps/site` (E2E builds it; journey 25), `functions`, `packages/shared`, `tests`, `firebase/`, `scripts/` (the suites' runners; `build-web.mjs` has an integration test), the workflows, the dependency and Firebase config files, `.nvmrc`, and README.md with the two docs whose ports tables a test reads (D-123). A new branch, a force push or a failed fetch runs it.
- **The slow job waits for the fast checks** (`needs: checks`, amends D-123's "not gated"): a push or pull request that fails them spends no slow minutes. `format:check` moves first, being the quickest.
- **Concurrency:** the group includes the event, so a nightly run or a run on demand never cancels a push's run (superseded runs of the same event still cancel).
- **Before a release:** run CI on demand on `main` and wait for green (RELEASE_RUNBOOK, the top of the page). The release scripts' rule is unchanged: a release commit must be on `origin/main`.
- **Considered, not done:** caching the Next/Turbopack build (6.8 s cold against 2.6 s warm locally; at most about 0.3 billed minutes a run, 72 MB to restore); caching `node_modules` (pnpm's store is already cached); a browser cache (none is downloaded, D-045); merging the two jobs (about 1 minute a run, but one status check instead of two). Every job keeps a timeout (15, 75; the nightly job 5).
- **Amended 2026-11-10: the emulator and E2E job's timeout, 50 → 75 minutes.** The suite now has 10 groups, and the E2E journeys run after it on the same runner. Run #148 (5208623) took 42 minutes; run #151 (c062ffa, on demand) was stopped at the 50-minute limit (the job ran 50m16s) with E2E at journey 19 of 29. 75 leaves room for growth and a slow runner while still ending a hung run.
- **Estimate:** about 33 minutes saved per push, less about 33 a night on days `main` changed: from about 162 to about 65 billed minutes a day. Confirm with a run's Usage page after a week.
- **Safety given up:** a push's emulator and E2E results come up to a day later, and one nightly run covers several pushes, so a failure names a range of commits. The local run of the whole CLAUDE.md list before each commit stays the first gate, and the run on demand before a release the second.
- **No repository setting changes.** A job skipped by its `if:` reports as skipped, which satisfies a required status check.
- **Amended 2026-11-13 (owner): a night skips what the commit already passed.** If the current `main` commit already has a manual (`workflow_dispatch`) or scheduled run whose job "Emulator suite, then E2E journeys" passed, the nightly job says `run=false`, and the night ends in seconds with no emulator suite or E2E. It checks the job, not the run, since a night that skipped the suites also ends "success". If GitHub can't be asked, or the job is renamed, nothing is found and the earlier rule decides (the suites run if anything outside `docs/` changed since the last passing night). Otherwise the nightly is unchanged. Checked locally with a fake `gh`: a commit that passed → skip; one whose only night skipped → the earlier rule.

### D-173 — Excel export: items and stock history, built on request, nothing stored (owner, 2026-11-09)

The marketing site promised "Excel export before launch". The owner chose, from the plan: managers only; `.xlsx` only; the dialog asks for current items only or current items and stock history (a second sheet); build on request and store nothing (option A); a 70,000-change cap with the periods 30 days, 3 months, 12 months (the default) and all time; archived items behind a checkbox, off by default; notes included; no other lists (suppliers, categories, locations, requests, orders) for now; the company's name in the file name, cleaned. **Amends ARCHITECTURE §6.6, DATABASE_SCHEMA §3.18 and SECURITY §6.4 (signed URLs and a stored file, planned before, are not used).**

- **`exportData`** (one callable; 54 → **55** functions; public like every callable, so §4's three `PRIVATE:` lines don't change). Managers only (`export_data`, already never switchable). Class `export`: works in `full`, `read_only` (trial ended, deactivated) and `blocked` (U-006). 1 GiB, 300 s, one request per instance; a 240 s budget for reading and building (`EXPORT_TIMEOUT`).
- **The order:** a history period over 70,000 changes is refused first, from one `count()` (`EXPORT_HISTORY_TOO_LARGE`, with `{ historyRows }`, the only new error detail), before anything is counted or read; then `exportsPerHourPerUser` (10; fails closed without the key); then the reads (items, costs, fields, references, and the period's movements, pages of 1,000, outside transactions); then the build; a file over 10 MB is `EXPORT_TOO_LARGE`; last, one transaction re-checks access (role, status, entitlement `export`) and writes `export.created` (counts only: `history`, `includeArchived`, `itemRows`, `historyRows`, `bytes`), and only then is the file returned. Changes made while the export runs are out of the period (it ends when the export began); one committing late can't pass the cap, which is checked again while reading.
- **The file:** `Pilotbin-<company>-<YYYY-MM-DD>.xlsx` (the name NFKC, tabs and line breaks to spaces, control and format characters removed, `/ \ : * ? " < > |` to spaces, spaces to dashes, at most 60 characters, "Company" if nothing is left). Sheet **Items**: Name, SKU, Quantity, Unit, Decimals, Min quantity, Unit cost (in the company's currency's format), Description, Order link, Category, Supplier, Location, each active custom field by label (option labels, Yes/No, dates), Status (only with archived items), Low stock, Last stock change. Sheet **Stock history** (when asked): Date and time (company zone), Item (name then), SKU (current), Change, Before, After, Unit, Type (Update, Delivery, Import, Starting stock, Correction, Confirmed), Note, By.
- **The writer is ours, no new dependency:** `functions/src/features/exports/xlsx/` (Node's `zlib`, `crc32` since Node 22.2): inline strings, never a formula (`<f>` is never written); text that starts with `= + - @`, a tab or CR gets Excel's quote prefix (`quotePrefix`), so the value itself is unchanged; frozen bold header, autofilter, widths, date and money formats. A 70,000-change history is about 3.6 MB, built in about 0.5 s. The shared formula check (`startsLikeFormula`) also serves the import's problem report (`neutralizeCell`, which still adds a `'` in CSV).
- **Round trip:** the Items sheet of a current-items export goes back through Import with no edits: every row Unchanged (emulator test). Not guaranteed with archived items (Import doesn't update them) or archived select options; a history workbook may pass Import's 5 MB cap.
- **Web:** **Export** in the Items header (managers, read-only included) and **Export to Excel** on the suspended screen (managers); the dialog as decided; the browser saves the server's bytes; "Saved <file>." Activity: "exported 1,240 items and 18,400 stock changes to Excel" (tag Export). The callable is awaited 300 s (`invoke`'s new `timeoutMs`).
- **No Firestore rules, index, Storage rules, lifecycle, IAM, Cloud Tasks or secret change.** Reads use the automatic `createdAt` single-field index. `exportLinkMinutes` and `exportRetentionDays` stay in the config, unused. **Config:** `rateLimits.exportsPerHourPerUser` (seed 10).
- **The response size:** documented 32 MB for a non-streaming response (Cloud Run functions, 2nd gen); the largest answer is about 13.4 MB (10 MB in base64). Measured on `pilotbin-dev` by `cloud-check-exports`' last line (a file of about 9.5 MB).
- **Tests:** shared 47; writer 17 (every file read back by our own import reader); service 14 (fake Firestore); emulator 17 (the battery, every access mode, the 70,001-change cap over the wire, the round trip, B's items never in A's file), the entitlement contract and tenant isolation; web 14 and the Items, suspended-screen and Activity additions; **E2E journey 29** (a manager's download read back, an employee without Export, read-only and suspended still export). **Mutation checks: 16 of 16 caught.**
- **The legal wording** ("planned before launch" on the site, the Terms and the Privacy policy) changes in a separate release after this one (D-174).

### D-174 — The legal release: the operator, paid plans and the processors in the Terms and Privacy policy (owner, 2026-11-10)

The number was reserved by D-173 for this release. Built, not deployed; the text goes to a lawyer before live payments. Details and the **Questions for a lawyer**: [design/legal-release.md](design/legal-release.md).

- **The operator:** Sasan Baho, sole proprietor, Ontario, operating as Pilotbin; privacy@pilotbin.com. **The mailing address is one constant** (`OPERATOR_MAILING_ADDRESS`, "[PO BOX ADDRESS TO BE CONFIRMED]"), which the site now reads too (`site.config.mjs` reads the shared constants' source; a test pins it), so the privacy, terms and contact pages and the emails change together. Never a home address.
- **`TERMS_VERSION` 2026-11-09 → 2026-11-10;** the pages' "Last updated" comes from it. Everyone agrees again (D-171's flow, unchanged).
- **Privacy:** low-stock emails, export, billing data; Stripe, Resend, Twilio (planned) and processing outside Canada; backups (daily 14 days, weekly 98 days, point-in-time 7 days), logs 30 days; the import rows corrected (kept with the company; DATABASE_SCHEMA §10 said 30 days); deletion on request with the operator tools and what it keeps.
- **Terms:** paid plans and billing as D-178 decided (renewal, cancelling at period end, no refunds for partial periods, 7 days after a failed payment, limits, taxes, currency, 30 days' notice of a price change); export available at any time.
- **Site:** "(arrives before launch)" removed from every export mention; the site test no longer requires export to be qualified (SMS and notifications still are). "Pricing is confirmed before launch" stays for billing slice 4.

### D-175 — integrityCheck twice a day, a heartbeat to alert on, and drift lines capped (owner, 2026-11-09)

**Functions only (one function's schedule and its logging); no rules, index, config or other function change; still 55 functions and three private services.** This is option 1 of CLOUD_DEV_RUNBOOK §33.4, chosen 2026-10-27 and deferred to Phase 10: a missed-run alert needs a run every 12 hours, because Cloud Monitoring caps a metric-absence window at 23.5 hours.

- **Schedule:** `15 3,15 * * *` in **America/Toronto** (was `15 3 * * *` UTC, D-092): 03:15 and 15:15 local, 12 hours apart, both clear of the 02:00–03:00 daylight-saving change (so neither is skipped or run twice). Region, 540 s, 256 MiB, one instance, no retries, no invoker (private) unchanged.
- **Rotation:** by 12-hour UTC slot (`rangeForRun`), so the two runs of a day read different sevenths and every item is read within 3½ days (was a week). The two Toronto runs fall in different slots in summer and winter (tested). The 25-hour changed window stays, so one missed run loses no changed item.
- **Heartbeat:** every completed run logs exactly one INFO line, **`integrityCheck completed`** (was `integrityCheck`), with `companies, itemsChecked, mismatchesFound, mismatchesConfirmed, mismatchesNotLogged, rotation, failed`. A run that throws logs none (`runIntegrityJob`). A run where a company couldn't be checked still completes and says `failed` > 0; the missed-run metric counts only `failed` = 0 (owner, 2026-10-23).
- **Drift:** one ERROR line per confirmed mismatch, `integrityCheck mismatch` with `companyId, itemId, drift: 'quantity_vs_movements'` (IDs only, never a name, quantity or note), **at most 50 a run**; past 50, one ERROR line `integrityCheck mismatches over the cap` with `notLogged`. Why 50: real drift is rare and item by item; hundreds at once mean one systemic cause, which 50 examples diagnose; the cap keeps a bad day's log volume and the 1-per-hour alert emails bounded. The count is also in the heartbeat.
- **Alerts (set by hand, RELEASE_RUNBOOK §12):** drift is already caught by the existing "prod error" log alert (`severity>=ERROR` on `cloud_function`/`cloud_run_revision`): the mismatch lines are ERROR on `cloud_run_revision` (service `integritycheck`). Missed run: a log-based counter metric `integrity_check_healthy_runs` on the heartbeat with `failed=0`, and a metric-absence policy of **23.5 hours** (the maximum), summed across revisions so a deploy doesn't fire it. It tolerates a run up to about 11 hours late; one missed or unhealthy run fires it about 23½ hours after the last healthy one.
- **Cost:** reads double (about 370 a day per company of 500 items, 20 changed a day); about 37k a day at 100 companies, 370k a day at 1,000. **Scale risk, not addressed:** the run is sequential; at about 1,000 companies of that size it would pass 540 s, log no heartbeat, and the missed-run alert would say so.
- **Tests:** the schedule pin; the rotation per run (seven runs, seven ranges; both Toronto runs differ, summer and winter); the cap (50 lines and one count line; exactly 50, no count line); the heartbeat (once on a clean run, once on a run with drift and a failed company, none when the run throws); the handler wired to both; the log lines' exact shapes. Mutation checks in the session report.

### D-176 — Home page: minimal, graphic first, the words behind Read more (owner, 2026-11-10)

**Marketing site home view only (`apps/site`); copy and design, no other page, form, consent text, meta, schema or sitemap change.**

- **Hero:** the one headline (h1) is "Inventory management software for small and medium-sized businesses." (the line above the old headline is gone); the old headline and its paragraph are behind Read more, word for word, without the bold "Email alerts are on the roadmap; SMS alerts are planned for Premium." (owner, 2026-11-10; the sentence stays on the other pages, the FAQ and the plans). On desktop both hero columns start on the same line (the grid aligns to the top, not the bottom). In the hero's waitlist form the optional question and its textarea sit inside a collapsed "Add a note (optional)", still in the form and sent as before; email, button, founding offer, consent and "Free trial, no credit card." are unchanged, as is the waitlist band's form. On phones (≤ 720 px) the sample dashboard drops "Needs your attention" and "Material costs used". `<title>`, meta, schema and sitemap unchanged.
- **Order:** hero; Catch it low (Low → Ordered → Received cards); Know what your materials really cost (sample bar chart, Monthly / Yearly, "On the roadmap"); Any business that runs on supplies (the ten types of Who it's for as tiles, with "Is Pilotbin right for you?" opening its two fit panels); Everything a manager needs (six icon tiles); Plans (Monthly / Yearly, **Yearly by default**); Common questions; the waitlist band.
- **Removed from home:** "Point-of-sale systems track what you sell…" (with its three tiles) and "From the shelf to the reorder, in four steps."
- **Words kept word for word,** behind a native `details` "Read more" (no script; "Show less" when open). Sections 4 and 5 carry the Features page's paragraph and list; plan cards show price, items, members and history, the rest (who it's for, the pricing note, the trial limits) behind Read more. The cost chart's toggle is two radios (CSS only).
- **Script:** each view's billing toggle now changes only that view's prices (Home and Pricing both have one).
- **Checks:** the site build, format, lint and the site typecheck; by the owner's decision no test suite, emulator suite, E2E or CI run on demand for this change.

### D-177 — Deleting a company and deleting a user: operator tools first (owner, 2026-11-10)

The design note `docs/design/deletion-tools.md` is approved with every recommendation in its §9 (Q1–Q14). **Q1 (names in history), Q2 (trial claims), Q3 (backups) and Q4 (logs) are pending legal review**; the recommendations stand until then. Q15 (keep tombstones and operator entries indefinitely) was not in the approval; its recommendation is the default.

- **What it is:** two operator commands, `pnpm delete-company` and `pnpm delete-user` (site-forms style): a dry run of counts by default, `--apply` with a typed confirmation (`delete <first 8 characters of the ID>`, plus the project ID on prod), `--verify` that exits 0 only when nothing is left. One project by name; never another tenant; nothing deployed. Company deletion: a fence transaction (`deletion_pending`, idle imports cancelled, the creator's slot returned, the tombstone, the operator entry), then mirrors first, every subcollection, the audit log last, the company document, then its three Storage prefixes; resumable from the tombstone's phase. User deletion: removed and scrubbed in each company, site forms and allowlist deleted, then the Auth user, then the profile; refused for a last manager with other members.
- **The answers:** keep uids and name snapshots in companies' history, always remove the email (Q1); keep trial claims 3 years (Q2); backups disclosed and re-deletion after a restore (Q3); logs age out (Q4); no grace for operator deletions (Q5); requests only from an active manager's email (company) or the account's own email (user), `--requester` prints yes/no (Q6); last manager refused while others are active, `--delete-sole-companies` otherwise (Q7); the creator's slot returned, never the trial (Q8); site forms and the allowlist deleted with the user (Q9); supplier contacts and free text go with the company, stay on a user's deletion (Q10); reason codes only (Q11); the company name never printed (Q12); the owner's own credentials, prod added deliberately in slice 6 (Q13); scans instead of a new index (Q14).
- **Prod backups as they are (checked by the owner, 2026-11-10):** point-in-time recovery on (7 days); daily backup kept 14 days; **weekly backup (Sundays) kept 98 days**; database delete protection **off** (to be turned on). The design assumed 35 days or less: the 98-day weekly retention must either be shortened or disclosed in the privacy policy (pending legal review, with Q3).
- **Slices (one commit each, in order):** 1 shared table, operator actions, tombstone schema and deny-all rule; 2 company dry run and `--verify`, dev only; 3 company `--apply` (fence, purge, Storage, resume, the S-4 fence; emulator tests; `cloud-check-deletion`); 4 user deletion; 5 `ensureProfile` refuses when the Auth user is gone; 6 production (allowlist, runbook, restore step); 7 only if Q1 says anonymise: **stays unbuilt**.
- **Slice 1 (built):** `DELETION_TABLE` in shared, keyed by every registry path (a collection without a decision doesn't compile), with a coverage test: everything under `companies/{cid}` is purged and nothing else; the purge phases are exactly the company's subcollections plus `mirrors`, `company`, `storage`, in the note's order; only the membership mirror is a per-user deletion; everything personal has an explicit user decision. `COMPANY_PURGE_PHASES` and the reason codes in `schemas/deletion.ts`. `deletedCompanies/{companyId}` in the registry (`deletedCompanyDocSchema`, no client access) with a deny-all rule and the rules suite's concrete document. `operator.company_deleted` and `operator.user_deleted` operator entries (no uid or email of the person). The existing `companyStoragePrefixes` (constants/photos) now refuses anything but a company ID, and a test checks it covers every company folder in `storage.rules`.
- **Slice 2 (built, not run on dev yet):** `pnpm delete-company --project pilotbin-dev --company <cid> [--reason <code>] [--requester <email>] [--bucket <name>]` and `--verify`. Read-only (a `DeletionReader` port with no write method); `--apply` refused before any network call; `DELETION_PROJECTS` is `pilotbin-dev` only. The dry run counts members by role and status (a projection, no email or name read), mirrors, members in other companies, open work (committing, other open and paused imports, open restock and stock count requests), documents per purge phase with nested ones, Storage files and bytes per prefix, and answers `--requester` yes or no. `--verify` exits 0 only with no company document, no collection under it, no file under its prefixes, no membership mirror (a scan of every user, Q14) and a `done` tombstone. Unit tests with an in-memory reader: guards, counts, isolation from another company, no personal data printed, the requester check, every not-clean case. Paths come from a new `jobCompanyPath(cid)` in `core/repo.ts` (validated), so D-047's lint rule still holds. What building it corrected: the note's §11. Rollout: CLOUD_DEV_RUNBOOK §65.
- **Slice 3 (built, not run on dev yet):** `pnpm delete-company … --apply --reason <code> [--requester <email>] [--max-writes <n>]`: the dry run again; the requester must be an active manager for `owner_request` and `user_request` (Q6); the typed `delete <first 8>`; one fence transaction (`deletion_pending`, `deletion.requestedBy: 'operator'`, `accessMode: 'blocked'`, unended imports cancelled, refused while one committed within 15 minutes, the creator's slot returned, the `purging` tombstone, the `operator.company_deleted` entry); then the purge (`runPurge`): mirrors, every subcollection by `recursiveDelete` through a throttled BulkWriter, the audit log last, the company document, the three Storage prefixes, a tombstone checkpoint after each phase, nothing deleted unless the tombstone says `purging`. A crash leaves the company blocked; the same command resumes (confirmation again, no second fence or entry). The bucket comes from `firebase/web-apps.json` (owner). SECURITY S-4 and T-4 name the exception; a source scan keeps `recursiveDelete`/`deleteFiles` to the deletion store and the cloud checks' cleanup. Tests: unit (the fake store: confirmation, requester, busy and stalled imports, isolation, crash and resume, already deleted; `planFence`; `runPurge`), emulator (`delete-company.test.ts`: every document and file outside A unchanged byte for byte, crash and resume, refusals; `operator-guards`: both bundles refuse production, a key file and no terminal before any network use). `cloud-check-deletion` written, not run (CLOUD_DEV_RUNBOOK §66). What building it corrected: the note's §11.1.
- **Slice 4 (built, not run on dev yet):** `pnpm delete-user --project pilotbin-dev (--uid | --email) [--reason] [--apply] [--delete-sole-companies]` and `--verify` (`--uid` and `--email` together). The dry run: the account and its sign-in methods, the profile, each membership by company ID and role (a scan of every company's `members/{uid}`, Q14), invites to the email, site entries and the allowlist, as counts. `--apply`: refused for the last manager of a company with other active members (Q7); a company where they are the only member is deleted first through the company tool, only with `--delete-sole-companies`, each confirmed on its own; then per company one transaction (removed, `email`/`displayName` replaced by `deleted-member@deleted.invalid` / `Former member`, mirror deleted, `activeMemberCount` lowered, `member.removed` with uid and role, actor Pilotbin); every invite to the email scrubbed, pending ones revoked; site entries and the allowlist deleted (Q9); the `operator.user_deleted` entry (no uid, no email); the Auth account; the profile. Each step checks first, so the same command resumes. Tests: unit (fake store: guards, counts with no email or name printed, both refusals, sole companies with the flag, the order entry → account → profile, a crash and resume, verify) and emulator (`delete-user.test.ts`: §4.1–§4.3 with real transactions and Auth, isolation of everything else, a crash and resume; `operator-guards`: the bundle refuses production, a key file and no terminal offline). `cloud-check-deletion` gains the user half (14 checks; written, not run). What building it corrected: the note's §11.2. Rollout: CLOUD_DEV_RUNBOOK §67.
- **Slice 5 (built, approved, not deployed):** `ensureProfile` and `createCompany` check the Auth account exists before they **create** a profile (one shared `accountExists` in `core/accounts.ts`), and refuse with the existing `UNAUTHENTICATED` (detail `account_deleted`), writing nothing; with an existing profile neither checks, so existing users see no change and normal responses are the same. In `createCompany` the check sits just before its writes, after every other refusal. Cost: one Auth Admin lookup per profile creation (once per new account), no Firestore read. **The web app's sign-out is deliberately not built (owner):** the Firebase SDK signs a deleted user out within the hour, and a sign-out on every `unauthenticated` error could sign out real users during an App Check failure; if ever added, it reacts only to `account_deleted`. Release: `roles/firebaseauth.viewer` for the functions' runtime account first (approved; CLOUD_DEV_RUNBOOK §68, RELEASE_RUNBOOK §13). Tests: unit (`ensure-profile.test.ts`; `create-company.test.ts`: deleted with no profile → refused, nothing written; live → created after one check; existing profile → no check) and emulator (`ensure-profile.test.ts`, `create-company.test.ts`: a deleted account's token creates no profile and no company).

### D-179 — QR labels and scanning with the phone's camera (owner, 2026-11-10)

The design note `docs/design/qr-scanning.md` is approved with every default in its §13: Avery 5160 sheets plus a single 2 × 1 in label; names outside Latin-1 print as "?" for launch; `lean-qr` the one new dependency; after a scan, the item page with Update in view (nothing opens by itself); archived, unknown and other companies' items the same "not found"; the same on every plan. Slice 4 (a scanner inside the app) was built later (2026-11-12, below).

- **Slice 1 (built):** `/i/?id=<itemId>` (`features/scan`). Signed in, it reads the person's own active companies' membership mirrors, then `companies/{cid}/items/{id}` in each (20 at a time; a refused read counts as not there) and opens the active one on its item page with `from=scan` (focus on the name). Every other case is one not-found screen with the person's email, "Switch account" and "Go to my companies". Signed out or unverified, the ID is kept in this tab's sessionStorage for an hour (`pendingItem`, like the pending invite) and `afterSignIn` returns to it after a pending invite; sign-out clears it except from that screen's "Switch account". No server change, no rule, no index.
- **Slice 2 (built):** Items → Print labels (`/c/items/labels/`, managers; also "Print label" in an item's ⋯ menu when the company has full access). All active items, chosen ones (search, category, "Select all shown"; 200 rows on screen at a time) or the one item; 5160 sheets with "Start at label", or single labels. A PDF writer of our own (Helvetica, not embedded; deflate through `CompressionStream`), `lean-qr` 2.7.4 (level M; version 4 on production), the name in bold on 2 lines (3 on the narrow single label) and the SKU. 2,000 labels make 67 sheets of about 2.4 MB. A sample was rendered and its code read back by macOS's own QR detector.
- **Slice 3:** the owner's print and phone check (CLOUD_DEV_RUNBOOK §69), these docs.
- **Tests:** unit tests for the link, the pending item, the resolver, the page, the redirect walk with a pending item, the fonts, line fitting, the 5160 geometry, the PDF writer (cross-references, compression) and the labels page; E2E journey 30 (CI only: signed-out return to the item, the same not-found three ways, a manager's PDF download).
- **Follow-up (owner, 2026-11-12): the QR on the item page.** Details has a **QR code** row for every member: the same link a label holds, drawn on the page as an inline SVG from the item's ID (nothing is stored; the code module `features/labels/qr-code.ts` is shared with the PDF), dark (#1E2530) on white in both themes, its accessible name "QR code for <name>. Scanning it opens this item in Pilotbin.". Managers get a print button beside it ("Print a label for <name>") for an active item, in every access mode: the labels page with this item chosen, as ⋯ → Print label (single labels and sheets were already there, so no new printing path).
- **Slice 4 built (owner, 2026-11-12): the in-app scanner.** `/c/scan/` for every member (both roles have `view_inventory`; a blocked company gets the suspended screen as on every page). Entries: **Scan** in the navigation for every member (after Items; on phones a manager's **Catalog** moves into More so the bar keeps five; from 1024 px everything stays in the sidebar), and a Scan button on Items. The camera starts only on **Start camera** (`facingMode: environment`) and stops when a code is read, on Stop, when the page is hidden and when it is left. Reader: the browser's `BarcodeDetector` where it reads QR codes, else **`barcode-detector` 3.2.3** (ZXing-C++ as WebAssembly; with `zxing-wasm` 3.1.6, both owner-approved new dependencies), loaded only then; its reader `.wasm` (947 KB, 408 KB gzipped) is copied into the build as `/vendor/zxing_reader-<version>.wasm` by `apps/web/scripts/copy-scanner-wasm.ts` (before `next dev` and `next build`), never fetched from a CDN. Only our label shape on our own origins counts (anything else: "This QR code isn't a Pilotbin item label.", the text never shown); the item is read **in the current company only** (one read; the rules refuse another company's), and archived, missing or another company's item all say "This item was not found in this company." Camera refused, no camera, or a browser without the camera API or WebAssembly each get their own words, and every state offers **Type the item name instead** (Items with that search). `Permissions-Policy` for the app is now `camera=(self)` (`firebase.json`, `firebase.test.json`; the site's configs keep `camera=()`, pinned by `app/hosting-headers.test.ts`). The CSP has no `script-src`, so WebAssembly needs nothing; a later strict CSP must allow `'wasm-unsafe-eval'`. Tests: units for the code check, the camera errors, the reader choice and the `.wasm` path, the page with a fake camera and reader; E2E journey 32 (CI) with Chrome's fake camera playing a Y4M of a label made in the test (on the Linux runner, the WebAssembly reader); by hand on phones, CLOUD_DEV_RUNBOOK §69 step 9.

### D-178 — Paid subscriptions with Stripe, test mode first (owner, 2026-11-10)

The design note `docs/design/stripe-billing.md` is approved with these answers: **USD stays, and Canadian customers pay the same numbers in CAD** (29/49/79 a month, 288/492/792 a year) through each Stripe price's CAD currency option, a deliberately lower effective price, not a conversion; members Starter 3, Ultra 7, Premium 15 (items 200 / 500 / 2,000; history limits stay "planned"); GST/HST collection is one config value, `featureFlags.stripeTax`, off; every other default in the note's §20. Slices 1–3 are built in **test mode only**: a live key is refused (slice 4 lifts that), slices 5 and 6 are not built.

- **Slice 1 (built):** the catalogue is six prices found by **lookup key** (`starter_monthly` … `premium_yearly`), the same in test and live mode, so no price ID is copied anywhere (this replaces the note's `set-plan-stripe` and `plans/*.stripe`). Shared: the plan, interval and currency constants and the pure mapping from a fetched Stripe subscription; new optional subscription fields; `billingEvents` (90-day TTL) and `stripeCustomers`, server-only; five error codes; `billingSessionsPerHourPerUser`. Seed: the three plans offered; `seed-config --doc` replaces one document. Site: Ultra up to 7, Premium up to 15 members.
- **Slice 2 (built):** `stripeWebhook`, public by design (signature on the raw body, POST only, at most 1 MB); each event is a signal, the subscription is fetched fresh and one transaction writes it, the access hint, a `system` audit entry and the event's record; an operator's suspension wins; duplicates, stale fetches, unknown customers, deleted companies and a second subscription are recorded and answered 200; 500 means retry. API version pinned to `2026-09-30.endive` (stripe 23.0.1).
- **Slice 3 (built):** `createCheckoutSession`, `createPortalSession`, `getBillingPlans` (class `billing`, `manage_billing`, a recent sign-in for Checkout and the portal; `featureFlags.billingCheckout` off means `BILLING_UNAVAILABLE`); Checkout passes the chosen currency with Adaptive Pricing off, carries the rest of the trial when at least 2 days are left, holds the company for 30 minutes, and keeps a company that paid before in its currency (one per Stripe customer). Return addresses are each project's own app (pilotbin-dev: staging), never the request's. `/c/billing/` (managers): the plan and where it stands, the plan cards (USD/CAD, monthly/yearly) or Manage billing, "Payment received. Updating your plan…" until the webhook has written it. Settings links to it; the trial banner says "Choose a plan" to managers; deactivating a paid company says billing goes on. The site's pricing page has a USD/CAD toggle (CAD for an `en-CA` or `fr-CA` browser, no IP lookup) and its plan buttons go to sign-up with the plan, period and currency, which the app keeps for the billing page.
- **Follow-up (owner, 2026-11-11): automatic currency.** No customer choice: CAD when the company's saved time zone is Canadian (`CANADIAN_TIME_ZONES`, `billingCurrencyForTimeZone` in `packages/shared`), USD otherwise. `createCheckoutSession` ignores any currency the client sends (the field stays optional for older apps); `getBillingPlans` returns the currency for the page; the billing page's toggle is gone. A company Stripe already bills keeps its customer's currency (our record, else Stripe's customer), so a later time-zone change never touches renewals, plan changes or the portal. The site's pricing page keeps its own USD/CAD display; its `currency` link parameter is ignored by the app.
- **Follow-up: the billing page redesign and the 30-day trial (owner, 2026-11-11).** `TRIAL_DAYS` = 30 in `packages/shared` (the seed and the site's "30-day" pinned to it; stored trial dates untouched; `graceDays` and `trialBannerDays` stay 7). The page: a plan card (plan and period large, a badge Trial / Active / Past due / Canceling / Ended, the price, one sentence such as "Renews Thu 19 Nov" or "Your trial ends Thu 19 Nov, then $492 CAD/year", the trial's days left); compact usage meters ("6 of 7", neutral until 80%, then the warning colour, "Upgrade to add more" at the limit, the pending-invite note kept); for a paying company **Manage billing** and **Change plan** (the portal opened on its plan change, `createPortalSession` `flow: 'change_plan'`); otherwise three plan cards (Ultra "Most popular"), a Monthly / Yearly toggle with the yearly saving as a number, a short checklist, one button each. No currency toggle (automatic).
- **Follow-up: Managed Payments off.** Every Checkout session sends `managed_payments: { enabled: false }` (typed by the pinned SDK 23.0.1), so a Stripe account default can't make Stripe the merchant of record; the portal has no such parameter. Go-live (slice 4): check Managed Payments is off in the **live** account, a separate setting from the sandbox.
- **Slice 5 (built):** delete-company cancels the subscription immediately (no refund) and keeps the Stripe customer and its invoices as tax records, clearing only our company ID from it; Stripe's REST API with the project's key from Secret Manager, after the fence and before any delete, repeated on a resume (no tombstone checkpoint: both calls are safe to repeat); a Stripe failure stops with nothing deleted. `stripeCustomers` is kept. delete-user leaves Stripe alone and names surviving paying companies where the person was a manager (the billing email may be theirs). The "refuses while a subscription is live" step was slice 4's and was never built; it is no longer needed. The deletion cloud check pays for company A in the Stripe sandbox. `deletion-tools.md` §11.4.
- **Slice 6 (built, as redefined by the owner):** a past-due banner for managers while the grace period runs (the date from the subscription document, read only then), and "A payment failed and the grace period is over" in the read-only notice after it; `billing.payment_failed`, written by the webhook once per failed-payment episode (`billing_payment_failed_{failedAtMs}`), record only; usage against the limits on the billing page (items, team members with pending invites, storage); E2E journey 31 with seeded states and no Stripe.
- **Not built (later slices):** live mode (slice 4); a subscription-ended event; the note's original slice 6 (`billing-sync`, the webhook-outage runbook, the reconciliation report).

### D-180 — Email alerts (owner, 2026-11-10)

The design note `docs/design/notifications.md` is approved with its §17 defaults: email only at launch, the two alerts (low or out of stock, reported low) to active managers, immediately, one email per item per person per 12 hours, on by default for managers (pending a lawyer's view on CASL), Resend Pro, SMS (Twilio, toll-free, link-only texts) built last and not in this work. **The footer's mailing address is one constant, `OPERATOR_MAILING_ADDRESS` = "[PO BOX ADDRESS TO BE CONFIRMED]"** (`packages/shared/src/constants/operator.ts`): a one-line edit, never a home address.

- **E1 (built):** `dispatchNotifications`, a scheduled job every 5 minutes (one instance, no retries). Pending events of the last day fan out, in one transaction each, into `companies/{cid}/notificationDeliveries` for active managers who haven't turned alerts off (not the reporter); the delivery ID carries the item and a 12-hour window. Due deliveries are checked again (active manager, the verified address from `users/{uid}`, not bouncing, the dev allowlist, daily caps per person, company and project as `rateLimits.alertEmails…`), claimed, and sent through Resend's API over `fetch` with the delivery ID as the idempotency key; retries 1 m to 6 h, then failed; too late after 12 hours. The email is plain, escaped, dark-mode safe, with no images or tracking, and every footer has the unsubscribe link (an HMAC token under `NOTIFY_LINK_KEY`), Manage notifications and the sender's identification. Off until `platformConfig.notifications.enabled`. Deliveries have a 30-day TTL and are purged with the company.
- **E2 (built):** `unsubscribeEmail` (public, App Check, the token is the proof) turns that person's emails for that company off at once and audits it; `/u/` needs no sign-in and names no account.
- **E3 (built):** `updateNotificationSettings` (class `account`, `manage_settings`) and Settings → My notifications, with the address and whether it bounced.
- **E4 (built):** `resendWebhook`, public by design (the Svix signature on the raw body, our own code): a bounce marks the delivery and the address; a complaint turns the person's emails off in every company. The site says managers get low-stock emails and SMS stays planned. CLOUD_DEV_RUNBOOK §71 has the owner's Resend, Namecheap and Secret Manager steps.
- **SMS S1–S4 (built 2026-11-10, behind `featureFlags.smsAlerts`, off):** owner's approvals: Twilio with a toll-free number, link-only texts (no item names), Premium only (`plans/premium.features.smsAlerts`), explicit per-user consent with its version and time, STOP and HELP handled, the note's caps (10 a day per person, 300 per 30 days per company, 1,000 a day overall; codes 3 an hour per person, 10 a day per number). **S1:** `getSmsStatus`, `startSmsVerification`, `confirmSmsVerification`, `removeSmsPhone`, and texts in `updateNotificationSettings`; the number, consent and pending code in a **server-only** `users/{uid}/private/sms` (the design said person-readable: the code's hash would then be readable). **S2:** a text delivery beside the email in the same dispatcher (`sms_…` IDs, own 12-hour window); Twilio over fetch; a timeout is never retried (Twilio has no idempotency key). **S3:** `twilioInbound` (public; Twilio's signature over `platformConfig.sms.inboundUrl`): STOP and START per number in `smsOptOuts/{phone}` (no phone-to-account lookup, so no new index); HELP answered unless Twilio's Advanced Opt-Out already did. **Twilio's credentials are read from Secret Manager at run time, not bound** (binding would make every deploy fail until they exist). **S4:** CLOUD_DEV_RUNBOOK §72; the site keeps "SMS alerts are planned for Premium" until texts are on in production. No Twilio key used or needed to build; every test fakes Twilio.
- **Not built:** the daily digest (E5), emails to the reporter when ordered or received, RFC 8058 one-click unsubscribe (the link and `List-Unsubscribe` header are there), billing events for alerts.

### D-181 — Required custom fields on edits (owner, 2026-11-12)

Amends D-074 ("required for new items") and D-119 (the asterisk). Shared rule, functions, web and import; **no data, rules or index change, nothing to migrate.**

- **New items** must fill every active required field: the form, `createItem` and import (`ROW_REQUIRED_FIELD`, "<Field> is required for new items.") — unchanged.
- **Edits:** a required field's stored value can't be removed: the form says "This field is required, so it can’t be left empty." by the field, and `updateItem` refuses it (`INVALID_INPUT`, nothing written). An item that never had a value (the field was made required later) is **not** forced to fill it: its other edits still save. Import updates never clear a value (a blank cell is left out), so they are never refused for it.
- **Making an existing field required** writes nothing to items and blocks nothing; items get the value as people fill it in.
- **The Add custom field popup** (Add and Edit item) has a "Required for new items" box for managers only (`manage_catalog`, as Catalog; an employee creating a field under D-135 never sees it and the server refuses `required` from them). Ticking it turns "Add this custom field to all items" on and locks it, saying why; unticking unlocks it. It sends through the same `toNewField` and server rule as Catalog. The new field goes onto the item being added, where it is then required. Catalog's dialog (create and edit) already had the switch; "Use an existing field" lists only fields on some items, which can't be required.
- **The asterisk** shows on Add, and on Edit where the item already has a value. The Catalog switch stays "Required for new items"; its description now says a value once filled in can't be removed.

### D-182 — An Order link in alert emails (owner, 2026-11-12)

Extends D-180 (the alert email) with D-097's order link. Functions and shared only; **no data, rules or index change.** Design: docs/design/alert-recipients.md, Part B.

- **What:** when the item has an order link, the low-stock and reported-low emails show **Order from <domain>** beside **Open <item>**, in the HTML and as a line `Order from <domain>: <link>` in the plain text. No link, nothing extra.
- **Which links:** only a value that is already exactly its stored, normalised `https://` form (`emailOrderLink`, `packages/shared/src/schemas/order-link.ts`); `http:`, other schemes, or anything not normalised is dropped, never repaired. The domain is `orderLinkHost` (no `www.`, punycode for an internationalised name), and it is part of the link text so a reader sees where it goes. The `href` is the stored link exactly, HTML-escaped; `rel="noreferrer"`.
- **Read at send time:** the dispatcher reads the item in the send transaction (one read per email), so the link is the current one; a deleted item just has none. The event payload is unchanged.
- **Click tracking:** Resend has no per-email tracking option; tracking is a domain setting (`open_tracking`, `click_tracking`, active only with a verified `tracking_subdomain`). It stays off (CLOUD_DEV_RUNBOOK, Resend step 7, now with a check); our request sends no tracking field (a test pins the body's keys).
- **SMS: unchanged** (owner). An order link would make a text up to 5 segments, risks carrier filtering on the toll-free number, and SECURITY §10 keeps texts to one link; the text's item link already leads to the order link.

### D-183 — Alert emails to people outside the company: planned, after the prod release (owner, 2026-11-12)

Design: docs/design/alert-recipients.md, Part A. **Not built.** Managers would add up to a few outside email addresses that, once confirmed by a link, get the same low-stock and reported-low emails as managers, each with an unsubscribe link that needs no account.

- **When:** after the prod release, once the member alerts have run cleanly in prod and DMARC is past `p=none`.
- **Cap: 5 per company,** every status counted, the same on every plan.
- **Reported-low emails to outside recipients leave out the reporter's name** ("Tiramisu was reported low at Bakery Co."): an employee's name doesn't go outside the company.
- **Removing an outside recipient is allowed while the company is read-only** (class `account`): stopping emails to outsiders is never blocked by billing. Adding and resending stay `write`.
- **Open (lawyer):** CASL for the confirmation request (third-party referral) and the alerts; keeping a hash of an address that unsubscribed; the privacy policy (design §10).

### D-184 — Items on phones: the Filters sheet, the gear "Item tools", and Tools in the navigation (owner, 2026-11-12)

Web only; **no data, rules, functions or URL change.** Below 1024 px:

- **Header:** the title "Items" with two icon-only buttons beside it: **Scan** (D-179 §9) and a gear, **Item tools**, a menu of Restock, Import, Export and Print labels. Add item stays the round + above the bottom bar (or the read-only button with its reason).
- **Toolbar:** the search with an icon-only **Filters** button in the same row. Show (All / Low stock / Out of stock / Archived), Filter by and Sort by move into a bottom sheet ("Filters", `placement="sheet"`) with **Clear all** and **Done**. A badge on the button counts what is set: Show other than All, a Filter by choice, and a sort other than Name while the sort applies; the search is not counted, and **Clear all** keeps it. Every change applies at once to the page address, as before: the same URLs, the same saved list state (`LIST_QUERY_KEY`).
- **Desktop (from 1024 px): unchanged.** The same buttons and the same one-card toolbar; the code is shared (the controls are one component, `FilterControls`, inline there and in the sheet).
- **The four tools are one list,** `itemTools(role)` (`features/items/item-tools.ts`): Restock for every member; Import, Export and Print labels for managers, in every access mode, as the header always had. The header's buttons, the gear menu and the navigation all read it; the pages and the server still check.
- **Navigation: a "Tools" group** with the same four entries (Export opens the same Export dialog; a saved export is said at the top of the page). From 1024 px a named group in the sidebar, before Members and Settings (at the end for employees, who see Restock only); on phones under a "Tools" heading in More, after Catalog, Members and Settings, so employees now have More too (Restock). On a tool's page its entry is the current one, not Items. `MenuButton` actions take an optional `group` (a named `role="group"`).
- **Accessible names:** "Filters" (or "Filters, N active"), "Item tools", "Scan"; 48 px targets with the standard focus ring.

### D-185 — The scanner on phones starts the camera at once (owner, 2026-11-12)

Amends D-179 §9 (slice 4). Web only.

- **A phone** is a coarse (touch-first) pointer **and** the narrow layout: `(pointer: coarse) and (max-width: 1023.98px)` (`PHONE_SCAN_QUERY`), read once when the Scan page opens. Both, so a touch laptop, or a tablet wide enough for the sidebar, keeps today's page.
- **On a phone:** opening Scan starts the camera (no Start camera). The view fills the width, with **Close** (back to the previous page, or Items without one). While the camera runs there is nothing else on the page. It stops as before: a code read, the page hidden, the page left; shown again after being hidden, it starts again by itself. If it can't start, the same messages as before, with **Try again** where a second try can help (refused: after allowing it in settings; "couldn't start", which is also a camera in use by another app), and a **Type the item name instead** link to Items, in those states only. After a read that opens nothing: **Scan again**.
- **Elsewhere:** unchanged: Start camera, and the search by name below.
- **iPhone Safari:** getUserMedia needs no tap (unlike sound), so the start doesn't fail for want of one; the muted, inline video plays without a tap. While Safari's camera question is up, the page says "Starting the camera…" with Close; Allow starts it, Don't Allow gives the refused message. Safari asks again on later visits unless the site's camera setting is Allow. A page hidden while the question is up drops the camera that comes after.
- **Tests:** unit tests for both modes, Close, each start failure and the hide-during-the-question case; E2E journey 32 runs its first case as a phone (Chrome with touch and a narrow screen: the camera starts by itself) and its second on a desktop (Start camera).

### D-186 — Legal: best-effort text without counsel until a trigger; no PO box; no marketing email yet (owner, 2026-11-13)

Amends D-174 (the mailing address, the lawyer hold) and RELEASE_RUNBOOK §10.4. Answers part of U-005.

- **No lawyer until a trigger:** 20 paying customers, the first enterprise customer (or a DPA, SLA or security-questionnaire request), the first customer in a regulated field, a breach or a privacy complaint, or a decision to target Quebec. Until then the pages are the owner's best-effort, conservative text. Every item for counsel, with the position the pages take, is in [design/legal-revisit-with-counsel.md](design/legal-revisit-with-counsel.md), including the liability cap, the indemnity, Quebec and the trial hashes. **The legal release no longer waits for a lawyer** (RELEASE_RUNBOOK §10.4).
- **No PO box.** `OPERATOR_MAILING_ADDRESS` is gone. The address everywhere (privacy, terms and contact pages, the alert emails' footer) is one constant, `OPERATOR_ADDRESS` = "Ontario, Canada", replaced by a real mailing address when one exists. Never a home address. The site's `senderRegion` and `mailingAddress` values become one `operatorAddress`.
- **No waitlist or launch marketing email** from any tool until a real mailing address replaces "Ontario, Canada" **and** the waitlist keeps its consent evidence: the first consent kept rather than overwritten by a repeat sign-up, and a suppression record on unsubscribe (legal-update-plan.md Part 4, D5).
- **Defaults for the open questions:**
  - Privacy Officer: the founder, at privacy@pilotbin.com;
  - patient or health records, payment card numbers and government ID numbers banned;
  - 18 or over, business use only;
  - Quebec not targeted at launch (no French marketing).
- **The legal operator name is one marked placeholder,** `OPERATOR_LEGAL_NAME` = `[LEGAL OPERATOR NAME]` (shared `constants/operator.ts`; `OPERATOR.operatedBy` is gone). Production can't show it: the site's predeploy check (`distProblems`) and a new functions predeploy step (`scripts/check-operator-final.mjs`, after the build) refuse a `pilotbin-prod` deploy whose built output contains `[LEGAL OPERATOR NAME`. Dev and the emulator may show it. What's needed to fill it: legal-update-plan.md §4.5.
- **Found and removed:** `docs/design/notifications.md` (from `5072dac`, 2026-11-10) held a street address for the operator. It is gone from the docs. **It stays in git history;** removing it from there needs a history rewrite and a force push (owner's call).

### D-187 — The Privacy policy and Terms redrafted (phase 2), not released (owner, 2026-11-13)

From the review PDF (2026-11-13) and [design/legal-update-plan.md](design/legal-update-plan.md) Parts 1–3. Every statement is either verified (Part 1) or backed by a release prerequisite (Part 4, P1–P8). **`TERMS_VERSION` is unchanged;** the release commit sets it.

- **Privacy:**
  - Added:
    - the Privacy Officer and PIPEDA by name;
    - 18+;
    - information a company puts in, and the banned data;
    - who can see data, with founder-only cloud access and no in-app admin;
    - providers with logs and our email provider;
    - accountability for providers;
    - a security section (only safeguards that exist) with breach handling (RROSH, the OPC, the people and the companies affected, a 24-month record);
    - the full browser-storage list;
    - rights (identity, 30 days with the lawful extension, limits, company records, provincial commissioners);
    - changes to the policy.
  - Removed or corrected:
    - the PO box;
    - Stripe and billing ("paid plans aren't open yet");
    - "can't be edited or deleted" (now: the company's history, deleted with the company);
    - "operator tools";
    - the restore promise;
    - Resend's 30 days;
    - the waitlist-email promises (now future and conditional).
- **Terms:**
  - who can use Pilotbin;
  - "a beta" (not "private");
  - paid plans not open (the D-174 billing text held, Part 4.4);
  - company data defined, with a limited licence;
  - banned data;
  - suspension;
  - ending with 30 days' notice where reasonable;
  - IP and feedback;
  - confidentiality;
  - a narrow claims clause;
  - liability capped at the greater of 12 months' fees and CA$100, with fraud and wilful misconduct uncapped.
- **Owner's additions (2026-11-13):** the privacy page says data is stored in **Toronto**, Ontario, Canada (`northamerica-northeast2`; the owner confirmed the database and the bucket are there), which reverses the 2026-11-08 rule "no public text says Toronto" for those two sentences only (the test allows exactly them). **Deleted files can be recovered for 7 days** (the bucket's soft-delete policy, confirmed by the owner), stated for photos, imported files and a deleted company's files. Backups stay as stated (point-in-time 7 days, daily kept 14, weekly kept 98; "at most 98 days later"). **The owner's verified prod facts (2026-11-13):** Firestore and Storage in Toronto; PITR 7 days; daily backups 14 days, weekly 98; soft delete 7 days; Cloud Logging 30 days; Data Access audit logs **off**. So the pages claim no logging of operator access and never that all data stays in Canada: Firebase Authentication, Hosting, App Check, the logs, Resend (US), Stripe (US and elsewhere, when payments open) and Twilio (US, planned) each appear with where they process. **App Check** on Firestore and Storage is in Monitoring mode (not enforced; 100% of recent requests verified): the privacy page says only that the app adds an App Check token so we can tell requests come from our app, never that unverified requests are refused (a site test pins it). Every callable enforces App Check in code (`defineCallable` → `callableOptions`). Enforcing on Firestore and Storage comes after the release's smoke test, before open sign-up (legal-update-plan.md 4.6, item 6b). **Resend** keeps email content, delivery events and logs for 30 days on every plan (owner): the page says so in the providers and retention lists. With that, D4 (the cloud and vendor facts) is complete.
- **Checked against the code (owner's questions, 2026-11-13):**
  - **Export:** `exportData` writes nothing to Storage; the file is returned in the call's answer. The seeded `exportLinkMinutes` and `exportRetentionDays` are unused (D-173), so no lifecycle rule is needed.
  - **Trial:** `platformConfig.trialDays` (30), and read-only exactly at `trialEndsAt`. `graceDays` (7) applies only to a failed payment.
  - **Logs:** every logger call in our code writes IDs, codes, counts or scrubbed error fields. An error that escapes an HTTP or scheduled function is logged by the platform unscrubbed, so the page now says our log lines are "designed to leave out" what you type, emails and passwords.
  - **Billing page:** with `billingCheckout` off it never calls Stripe, and shows a notice with no Subscribe. The notice said "Your company keeps its trial until then", which was untrue; it now says nothing is charged.
  - **The site:** names Firebase Hosting (Google) before "loads nothing from Google or anyone else".
  - **Waitlist email:** no code path sends one.
  - `functions/src/core/privacy-guards.test.ts` pins the export, logging and email statements as source scans.
- **Low-stock emails while prod's allowlist is on (owner, 2026-11-13, option A):** the page says managers _can_ get them, that they're being turned on in stages and none are sent until they're on for the company, then the rest as before. True while `notifications.emailAllowlist` limits prod to `@pilotbin.com` and after it's lifted, so lifting it needs no new version. **Lifted (owner, 2026-12-01):** the owner removed `emailAllowlist` from prod's `platformConfig/global.notifications`, after a test account's low-stock email was suppressed as `not_allowlisted`; every company's managers now get them.
- **Our mailbox provider (owner, 2026-11-13):** hello@, support@ and privacy@ are hosted by Namecheap (Private Email). The privacy page names it in the provider list and where it explains replies to contact messages, and says it may store email outside Canada. Its server locations aren't verified (counsel list L24).
- **The incident-response procedure** is drafted for the owner to adopt ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md), adopted in D-192); adopting it is release prerequisite P4.
- **Tests:** the site's page tests pin the new statements, the removed ones, the address and the placeholder guard (prod refused; dev and the emulator allowed; a real name passes); the alert email's footer test pins the legal name and "Ontario, Canada", with no PO box.

### D-188 — Trial claims expire 3 years after the last trial (owner, 2026-11-13)

Legal update item D1 (design/legal-update-plan.md Part 4); a release prerequisite (P2): the Privacy policy says trial records are deleted 3 years after the last trial, and until now nothing deleted them.

- **`expiresAt`** on `trialClaims` = `lastClaimedAt` + 3 calendar years (UTC; 29 February → 1 March), written by `createCompany` with every claim, so a later trial moves it. `TRIAL_CLAIM_RETENTION_YEARS` and `trialClaimExpiresAtMs` in shared. The schema field is optional, so claims written before stay readable.
- **A TTL policy** on `trialClaims.expiresAt` (the sixth; `firestore.indexes.json`). Firestore deletes expired documents typically within a day or so of `expiresAt`. A claim past its expiry but not yet deleted still counts.
- **The backfill** `scripts/operator/backfill-trial-claims.mjs` (dry run by default, `--apply`): gives older claims `lastClaimedAt` + 3 years. It uses `firstClaimedAt` without a `lastClaimedAt`; with neither, it uses the run's time. It never touches a claim that has `expiresAt`. Each update is conditional on the document being unchanged since it was read. It prints counts only, never a claim ID.
- **After expiry,** the person can get a free trial again: intended, it is the retention the policy states.
- **Release:** RELEASE_RUNBOOK §14 (the TTL policy, the functions, the backfill), dev then production.
- **Tests:**
  - shared: the arithmetic and the leap day;
  - the TTL policy pinned (six fields);
  - emulator, `trial-claims.test.ts`: every claim has `expiresAt` 3 years after its last trial, moved by a second company;
  - emulator, `backfill-trial-claims.test.ts`: the script agrees with shared; a dry run writes nothing and prints no ID; `--apply` sets older claims, leaves one already set, still expires a malformed one; a second run changes nothing; a cloud project is refused while pointed at the emulator.

### D-189 — The deletion tools in production (D-177 slice 6) (owner, 2026-11-13)

Legal update item D2; a release prerequisite (P3): the Privacy policy says we delete on request. Amends D-177 (production refused) and Q13.

- **`DELETION_PROJECTS` = `pilotbin-dev`, `pilotbin-prod`.** Every other project is refused before any network call, as before.
- **A second confirmation in production:** `--apply` (company and user) first asks for the project's name typed out (`CONFIRM_BY_NAME_PROJECTS`, `confirmProject` in `guards.ts`), before the usual `delete <first 8>`. A wrong answer stops before the fence or any write. Dry runs and `--verify` never ask.
- **Stripe:** the company tool calls Stripe only for a company with Stripe IDs; no production company has any (billing isn't open), so production's placeholder Stripe secret can't block a deletion.
- **Procedure:** RELEASE_RUNBOOK §15 covers:
  - first use: dev's cloud check, your roles, a production dry run;
  - a request: check it, record it, dry run, apply, verify (a user twice, an hour apart), tell them;
  - after a backup restore, re-applying every deletion since the backup, from the privacy-request log. The restored database has no record of them. The restore drill (D7) tests it.
- **Tests:** guards (both projects only; `confirmProject` in production, dev and the emulator); company and user tools in production (a dry run asks nothing; a wrong name writes nothing; the right one goes on to the usual confirmation and the purge). A mutation that drops the production prompt fails the company tests.

### D-190 — How each person agreed to the Terms is recorded (owner, 2026-11-13)

Legal update item D10 (the review's §10: record the version, the time and the method). Amends D-171.

- **`ensureProfile`** takes an optional `acceptedVia: 'signup' | 'screen'` (`TERMS_ACCEPTANCE_METHODS`), accepted only together with `acceptTermsVersion`. It writes `termsAcceptedVia` on `users/{uid}` with `termsVersion` and `termsAcceptedAt`.
  - An agreement without a method (an app from before D-190) removes an earlier method, so the method on record always belongs to the version on record.
  - Agreeing again to the same version still changes nothing.
- **The web app** sends `signup` from the sign-up box and `screen` from the accept screen ("I agree"). A Google sign-in or an invitee agrees on the screen.
- **No rules change:** a client still writes only `displayName`, `lastCompanyId`, `locale` and `updatedAt`; a rules test now covers `termsAcceptedVia`. No new function.
- **Release order:** functions before the web app, as §10.2 already requires. The previous `ensureProfile` refuses the new field (strict input), so the new web app against the old functions would fail "I agree". The old web app against the new functions is fine (the field is optional).
- **Tests:**
  - shared: the input, both methods, only with an agreement, nothing else;
  - web: sign-up sends `signup`, the screen sends `screen`;
  - emulator: recorded on a new and an existing profile; dropped when a new version comes without one; refused alone;
  - rules: no client write.

### D-191 — The desktop sidebar: Tools as the last entry, opening to its tools (owner, 2026-11-13)

Amends D-184 (Tools as a headed group before Members). Desktop only (from 1024 px); phones unchanged.

- **Order:** Home, Items, Scan, Catalog, Activity, Members, Settings, then **Tools** last, each by role as before. An employee sees Home, Items, Scan and Tools, with Restock in it.
- **Tools** is an entry like the others (a wrench icon in the same quiet pill, the label, and a chevron that turns when open). It is a `<button>` with `aria-expanded` and `aria-controls`, so Enter and Space toggle it natively. It opens a list under it with Restock, Import, Export (a button that opens its dialog) and Print labels. The "TOOLS" heading is gone.
- **Open state:** closed by default. On a tool's own page it starts open, and is marked like a current entry (bold, tinted, the pill filled), so the current tool (which keeps its edge bar and `aria-current`) is visible. The shell keys it by the page, so every page starts in that state.
- **Phones:** unchanged. Tools stays desktop-only, and More holds the tools under their heading.
- **Tests:**
  - unit: the order, closed by default, the toggle, the links, Export's dialog, open and marked on each tool page, employees, axe closed and open;
  - E2E: the desktop navigation lists without the hidden tool links (journeys 2-activity, 2-invite, 3-items, 6, 16). Journey 16 opens Tools with Enter, checks the four tools, takes the review shots with it open, and closes it with Space.

### D-192 — The incident-response procedure adopted; the privacy-request procedure (owner, 2026-11-14)

Release prerequisites P4 and P6 of the legal release (design/legal-update-plan.md 4.3).

- **Adopted as written:** the incident and breach procedure drafted in D-187, now [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md). It covers severities, containment, the RROSH assessment, reporting to the OPC and telling people and companies, a 24-month breach record, and templates.
- **[PRIVACY_REQUESTS.md](PRIVACY_REQUESTS.md):**
  - **Arrival and the reply:** requests come to privacy@ (or are forwarded there from support@ and hello@) and get a reply within 2 business days.
  - **Verifying:** from the account's own email address; a manager's for a company. Never a password or an ID document.
  - **The clock:** 30 calendar days from arrival; one extension of up to 30 days, told to the person before day 30 with the reason and the OPC.
  - **The log:** private, outside the repo and Firestore, kept at least 24 months.
  - **The manual steps today:** gathering one person's data, correcting a name or an email, deleting (RELEASE_RUNBOOK §15.2, `site-forms --delete`), stopping emails, complaints.
- **Still to do:** a security@ mailbox and `/.well-known/security.txt` (D3), and the access-request export tool (D6b). Until then the incident procedure points reports to privacy@, and access requests are gathered by hand.

### D-193 — The legal release: the operator named, TERMS_VERSION 2026-11-14 (owner, 2026-11-14)

The release commit of the legal update (D-186, D-187). Release prerequisites P1–P6 are now met (design/legal-update-plan.md 4.3). Amends D-174 (operator: "Sasan Baho, sole proprietor") and D-186 (the placeholder).

- **The operator:**
  - **The corporation:** **1000750296 Ontario Incorporated** (Ontario Corporation Number 1000750296).
  - **The business name:** "Pilotbin", registered 2026-11-14 (transaction 3485435).
  - **Where it's set:** `OPERATOR_LEGAL_NAME` in shared `constants/operator.ts`.
  - **What reads it:**
    - both pages: "1000750296 Ontario Incorporated, Ontario, Canada, operating as Pilotbin" in the Terms' parties line, "Pilotbin is operated by 1000750296 Ontario Incorporated, Ontario, Canada" in the Privacy policy, and the operator block "1000750296 Ontario Incorporated, operating as Pilotbin";
    - the alert emails' footer.
  - **The prod guard:** `check-operator-final` and the site's predeploy check now pass for `pilotbin-prod`, and still refuse a build that shows the placeholder (site test).
  - The OCN and the registration number are recorded here only; the pages don't show them.
- **`TERMS_VERSION` 2026-11-10 → 2026-11-14:** both pages' "Last updated". Everyone agrees again on their next visit (D-171). Release order: the site, then functions, then the web app (RELEASE_RUNBOOK §10.2).
- **"How the app uses it"** now matches option A: "…emailing its managers when stock runs low (once those emails are on for the company)…", pinned by a site test.

### D-194 — Prod's weekly backup kept 28 days; the privacy page says so (owner, 2026-11-14)

Amends D-177's recorded prod backup settings (weekly kept 98 days) and the Backups bullet of D-174 and D-187.

- **Prod (`pilotbin-prod`, done and checked by the owner, 2026-11-14):**
  - the weekly schedule `4a2454ae` keeps backups **28 days** (`2419200s`; was 98);
  - the daily schedule `087c5446` is unchanged at 14 days (`1209600s`);
  - point-in-time recovery is unchanged at 7 days;
  - the one older weekly backup (`2c847519`, expiring 2027-02-14) was deleted, so the claim holds from day one. What remains is six daily backups, the last expiring 2026-11-28.
- **Dev differs on purpose:** `pilotbin-dev` keeps one Monday weekly backup for 45 days. It holds test data only, and the privacy page describes prod.
- **The page:** "Backups: the database is backed up every day, and each daily backup is kept for 14 days. It's also backed up every week, and each weekly backup is kept for 28 days. It can be restored to any moment in the last 7 days. Data deleted from the app stays in these backups until they expire, at most 28 days later. We use backups only to recover from a failure." A site test pins the whole bullet and refuses "98 days".
- **What it costs:** recovery points older than 28 days are gone (irreversible). Point-in-time (7 days), daily (14) and weekly (28) remain.
- **Docs updated:** PRIVACY_REQUESTS (what stays after deletion), RELEASE_RUNBOOK §15.2, the deletion-tools note, the legal-release note, the counsel list (L13) and the legal update plan.

### D-195 — Usage analytics v1: the managers' "Material costs" dashboard (owner, 2026-11-14)

Amends D-136 Part B (design/unit-cost-and-analytics.md §10–§17) to a smaller first version, built on branch `analytics-v1`.

- **The dashboard section "Material costs", for active managers only:**
  - the company's material cost per month, as a bar chart of the last 12 months, with a table of the same numbers;
  - a month picker, with "Total material costs" for the chosen month;
  - the top 10 items by cost that month, each with its units, linking to the item page;
  - a partial note when some units had no unit cost;
  - money in the company's currency format;
  - design tokens only, and the empty states in words.
- **Not in v1 (v2):**
  - the item page's "Usage over time" chart;
  - pins (`pinItem`/`unpinItem`): v1 shows the top 10 instead, so **no new function (still 68)**;
  - category and location filters;
  - received cost and shrinkage;
  - analytics in the Excel export;
  - plan-flag enforcement.
- **Data as designed (§11):**
  - `movementCosts/{movementId}` (the unit cost then, and the change's used and received cost);
  - `usageMonths/{itemId}_{YYYY-MM}`, both written in `adjustStock`, `receiveItem` and `correctMovement`;
  - imports and the starting quantity add neither (D-101);
  - a correction counts in its original's month, at its remembered cost;
  - months in the company's zone.
- **Changed from §11:**
  - the month document is **written whole from the one the transaction already reads** (`nextUsageMonth`), not with `FieldValue.increment`, so the backfill and the live path share one function;
  - it stores the item's **unit**, with `mixedUnits` when the unit changed within the month (costs still add; units don't);
  - a correction's cost is the difference of two rounded costs, so a month ends exact.
- **Indexes:** 3 composite, 55 → 58: `usageMonths (month ↑, usedCostMinor ↓)` for the top 10, `(month ↑, usedCostMinor ↑)` for a month's `sum()`, and `(month ↑, usedUnpriced ↑)` for the partial note. The item chart's index waits for v2.
  - **Amended 2026-11-16:** the `sum()` index was missing. The cloud refused each monthly sum with `failed-precondition` on staging (the emulator doesn't check indexes); an aggregation over `usedCostMinor` with `month ==` needs the ascending index, which the descending one doesn't stand in for.
- **No change** to the Privacy policy, the Terms or `TERMS_VERSION`: unit costs and stock changes are already disclosed as company data, and analytics add no personal data.
- **Commits:**
  1. shared schemas and maths;
  2. registry, rules, indexes, deletion table and the three stock writers;
  3. `scripts/operator/backfill-analytics.mjs`;
  4. the dashboard section;
  5. E2E and docs.
- **Commit 1 (built):**
  - `quantityCostMinor`, `usageCost` and `correctionCost` (BigInt, half away from zero, unpriced past a safe integer, never −0);
  - `usageMonthKey`, `usageDayKey`, `usageMonthId`, `lastMonths` and `nextUsageMonth` (the currency rule, mixed units, 3-decimal exact sums);
  - `movementCostDocSchema` and `usageMonthDocSchema`.
- **Commit 2 (built):**
  - **Registry, rules, purge:** `movementCosts/{movementId}` and `usageMonths/{monthId}`, read by active managers only ("See item costs" opens neither), no client writes, no collection-group reads; two purge phases after `itemCosts`, and two deletion-table rows (nothing personal).
  - **Indexes:** the three above (58, the third added 2026-11-16), and `usageMonths.days` exempt from single-field indexing (a map, never queried).
  - **The writers:** `adjustStock`, `receiveItem` and `correctMovement` call `prepareUsageCosts` among their reads (before any write; in `receiveItem` before its rate-limit counter) and write both documents whole with the change.
    - A manual change or a delivery is priced at the item's unit cost now; a correction at the cost its original remembered, in the original's month.
    - Reads per change: the item's cost (or the original's cost document) and the month: +2. `receiveItem` also reads the company document now (zone and currency): +3.
    - Nothing is written when the change adds no usage (a confirming count, the starting quantity, imports, a correction of a movement older than usage).
  - **Analytics never refuse a stock change:** an unreadable cost or month document is logged (`usageCosts`, the outcome and the movement ID only) and the change goes ahead; the backfill (commit 3) rebuilds months whole. A correction of a change made before analytics counts unpriced until the backfill.
  - **Deploy order when released:** rules and indexes (wait for **Enabled**), then functions. The dashboard (commit 4) is what reads them.
- **Commit 3 (built): `pnpm backfill-analytics --project <id> [--company <cid>] [--apply]`** (an operator command in `functions/src/operator`, bundled like `delete-company`; dev and prod by name; prod's `--apply` asks for the project's name).
  - **The plan is shared:** `planItemAnalytics` rebuilds an item's cost and month documents from its movements (in the order they were written) and its cost history (the cost in force at each change), with the stock writers' own functions. A unit test proves the plan equals what the live path wrote.
  - **Writes only what differs, and deletes what the plan doesn't have**, so a second run writes nothing. Cost documents in batches; an item's months in one transaction that first checks the item's `updatedAt` is unchanged since its movements were read ("changed meanwhile": run again).
  - **Prints counts only** per company (items, priced and unpriced changes, writes, deletes, unchanged), never an amount, an item or a name. Exit 2 when something was unreadable or changed meanwhile.
  - **When:** after the release that carries commit 2, a dry run, then `--apply`, then a dry run that shows nothing to write.
- **Commit 4 (built): Home, per the owner's approved board (2026-11-15).**
  - **Layout:** two columns from 1024 px, from the same top edge: the stock box, then (managers) Material costs and Top items by cost, on the left (about two thirds); Recent activity on the right. One column on a phone, in that order. Employees: the stock box and Recent activity only, and no cost read at all.
  - **The owner's answers:** the page opens on the **last full month**; "N of M items" counts the items with a stock change that month (two `count()`s, not a catalog scan); **Add unit costs** opens a list of that month's unpriced items (at most 20), each to its edit page (Items has no "no unit cost" filter: the cost isn't on the item); **See every item for <month>** expands the card in place, 20 more at a time.
  - **The chart:** plain HTML and CSS, no new dependency. The selected month tangerine (`attention`), the others `control-border` (the nearest token to `#7b8696`, 3.6:1 on white), this month a dashed outline with an asterisk; whole-unit totals above the bars (only the selected month's on a phone); a Table view; the chart's `aria-label` lists every month's total.
  - **Animation (owner, 2026-11-15):** on each load, and on going back from Table to Chart, the bars grow from their baseline (500 ms, 30 ms apart) and the totals fade in after; Top items' bars grow from the left. Transform and opacity only. With reduced motion, none.
  - **Removed:** To do and Running low (with its Update, Report low stock and Follow up, and the restock badges). Each stays reachable: Items rows and the item page (Update, the badges, the restock menu), the stock box's links (out and low), the bell (items to confirm, open requests), Restock. The bell now counts the open requests on Home too.
  - **Reads per visit:** an employee 4 queries (3 counts, recent activity); a manager 19 (adds 12 monthly `sum()`s, 2 `count()`s, the top-items list), plus one item read per top item for its name (at most 10).
- **Commit 5 (built):** E2E journey 33 (two months of stock changes priced at the cost then, a correction counted in its original's month, an item without a cost, a live change this month; the default month, the change, the chart's totals, the table, another month, Add unit costs, top items, reduced motion; 390 and 1280 px, light and dark), and CLOUD_DEV_RUNBOOK §73 (rules and indexes, functions, the backfill, the web app, and the checks by hand). v1 is complete; the item page's "Usage over time" and pins wait for v2.
- **After staging (owner, 2026-11-16):**
  - **The first-cost rule:** a change made while the item had no cost (before its first, or while it was removed) is priced at the next cost the item got (`costFor`). When a manager adds a cost to an item that had none, `updateItem` re-plans that item after the save (`replanAfterCostAdded`, the backfill's own per-item step), so it leaves the "no unit cost" list and its earlier use counts. A failure there is logged (`usageCosts`, outcome and item ID only) and never undoes the save. Imports that add costs are left to the backfill.
  - **Periods instead of months:** Last 30 days, This month (the default), This year, Last year, Custom (two dates, at most two years, not after today), remembered per person and company on the device (`localStorage`, a convenience). Up to 62 days the bars are days; beyond, months. The pill compares with the same number of days just before.
  - **Rounded totals above the bars** ("$250", "$1.2K"), the exact amount on hover (`title`), in the chart's accessible name and in the table; "*Amounts above the bars are rounded…" under the chart. With many bars the totals stand on end; zero days have none.
  - **Reads:** a period of up to 3 months reads its months' documents (about one read per item used per month; the days before it the same), so its days, top items and coverage are exact. A longer one reads one `sum()` per whole month and only its two partial edge months' documents; its top items and coverage are its latest month's, and the card says so.
  - **Index:** the missing `sum()` index (58 in all), above.

### D-196 — The Billing page says when a scheduled plan change takes effect (owner, 2026-11-14)

Builds what the billing design §10 planned ("Changes to Starter on 1 Feb"), after the owner saw on staging that a portal downgrade is scheduled in Stripe but the app showed nothing.

- **Where it comes from:** the portal keeps a downgrade or a shorter interval as a **subscription schedule** (seen on staging: a phase from Premium yearly to Starter monthly on 2026-12-14). On each event the webhook already re-fetches the subscription; when it has a `schedule`, it now also fetches the schedule with `phases.items.price` expanded. The next phase after the current one gives the new price's lookup key and its start.
- **Stored:** `billing/subscription.scheduledChange { planId, planInterval, at }`, optional, server-written only.
  - Removed when there's no schedule, when it's completed, released or canceled, when the next price isn't one of ours, when it keeps the same plan and interval, and when the subscription ends.
  - If the schedule can't be read (say the key lacks the permission), the event still applies and the stored value is left as it was; the failure is logged as `retrieveSubscriptionSchedule`.
- **Shown:** on the plan card, under the summary line: "Changes to Starter, billed monthly, on Mon 14 Dec. You keep Premium until then." (same plan, other interval: "You keep yearly billing until then."). Shown only while active or past due, not when canceling, and only before the date.
- **No rule or index change.** The client reads the subscription document as before.
- **The key:** Stripe's "Subscriptions" permission covers `/v1/subscription_schedules` (seen on the sandbox key, 2026-11-15), so "Subscriptions: Read" is enough; no new permission.
- **Schedule events (found on staging, 2026-11-15):** the first downgrade attaches a schedule (a `customer.subscription.updated`), but changing it again, or undoing it, changes only the schedule, so Stripe sends only `subscription_schedule.*` events. The webhook now also handles `subscription_schedule.created`, `.updated`, `.released`, `.canceled` and `.completed`: each names its subscription (a released one in `released_subscription`), which is re-read like any other event.
- **Owner step:** add those five events to the webhook destination in Stripe (sandbox now; live at billing slice 4), CLOUD_DEV_RUNBOOK §70 step 12.

### D-197 — A YouTube video on the home page, under the headline (owner, 2026-11-16)

- **Where:** the home hero, right under the headline, above the badge and Read more (the owner's screenshot). The video is `p5PuothliEQ` on YouTube (`data-video-id` on `.hero-video` in `apps/site/src/index.html`; change the id in the two places there to swap videos; swapped to `p5PuothliEQ`, owner, 2026-12-10). The play circle pulses softly every few seconds (owner, 2026-12-10); not with reduced motion.
- **Click to play:** the page draws the cover itself (the logo, "See how Pilotbin works", a play button), so nothing loads from YouTube and no YouTube cookie is set until the visitor presses play. The click swaps the cover for the privacy-enhanced player (`www.youtube-nocookie.com/embed/…?autoplay=1&rel=0&playsinline=1`, `videos()` in `site.ts`). A "Watch on YouTube" link sits under it (a plain link, no request).
- **Why not YouTube's thumbnail:** it would load from `i.ytimg.com` on every visit, which the site's rule "no request off the site before the visitor acts" (journey 25) refuses. A designed cover image can replace the drawn one later as a file in `apps/site/public` (`img-src 'self'` already allows it).
- **CSP:** `frame-src` adds `https://www.youtube-nocookie.com` in `firebase.site.json` and `firebase.site.dev.json`; nothing else changes. A page test checks both.
- **Privacy page:** unchanged for now. YouTube receives the visitor's request only after they press play; the owner may want a line about it (open).

### D-198 — The webhook: an ending never fails on its price, and an old subscription's ending leaves the current one (owner, 2026-11-16)

Amends D-178 (§8.4, §8.6 of `docs/design/stripe-billing.md`). Found on staging: two `customer.subscription.deleted` deliveries failed with `stripe_unknown_price` (subscriptions on prices whose lookup keys were removed in the plan restructure), so Stripe retried them for days and the subscriptions could never end in Firestore.

- **An ended subscription** (canceled, unpaid, paused) on a price that isn't ours, or in a currency we don't sell, ends **on the plan we stored** (`planId`, `planInterval`, `currency`); `providerPriceId` records Stripe's price. With no paid plan stored, the event is recorded as `ignored` (nothing to end). A subscription that is still billing on a foreign price stays an error, as before, so Stripe retries.
- **An older subscription's ending:** when `providerSubscriptionId` is set to another subscription, and the event's subscription is no longer billing (not active, trialing, past due or incomplete), the event is recorded as the new outcome **`old_subscription`** and nothing else is written. Before, such an ending overwrote the company's current subscription with "canceled" and made it read-only (the duplicate guard only looked at live subscriptions).
- **No rules, index or web change.** Functions deploy only (`stripeWebhook`).

### D-199 — Live billing in production (billing slice 4) (owner, 2026-11-16)

Amends D-178 ("test mode first"). The owner chose to take real payments before opening sign-ups.

- **Keys by project:** `pilotbin-prod` accepts live Stripe keys only and refuses a test key (anyone could "pay" with a test card); every other project, `pilotbin-dev` (staging) and the emulator, accepts test keys only and refuses a live one. One rule, `stripeKeyProblem` (`functions/src/features/billing/stripe-version.ts`), for the functions (`validateStripeKey`, reading `GCLOUD_PROJECT`) and the operator tools (`stripeRest(project, key)`). The project's name must match exactly.
- **Tax (owner):** registered for GST/HST; Stripe Tax on in production (`featureFlags.stripeTax: true`), prices tax-exclusive, so tax is added at Checkout. Staging keeps it off.
- **Refunds (owner):** none. Cancel any time in Manage billing; the plan runs to the end of the paid period and doesn't renew. No refund for part of a period, except where the law requires one. Refunds made by hand in Stripe stay possible as a courtesy.
- **The launch offer (owner):** the site's "first 10 companies get 50% off any plan for 12 months" is one public promotion code (`LAUNCH50`): a coupon of 50%, duration repeating 12 months, and a promotion code limited to 10 redemptions, made in Stripe's live Dashboard. Checkout already shows the code box (`allow_promotion_codes`). No code change.
- **Legal:** the Terms gain a "Paid plans" section and the Privacy policy's "Payments" paragraph says what Stripe receives; `TERMS_VERSION` moves, so everyone agrees again (D-171). The site loses "Pricing is confirmed before launch" (RELEASE_RUNBOOK §16).
- **Order:** RELEASE_RUNBOOK §16. Live Stripe set up; the functions; the webhook; the legal release; one real payment by the owner, refunded; then `billingCheckout: true`. Sign-ups open last (§9.4).

### D-200 — Premium covers up to 3 companies (owner, 2026-11-16)

Design: [design/premium-companies.md](design/premium-companies.md) (approved and built the same day). Amends D-034 and D-057's per-person cap.

- **One company per person** (`maxCompaniesPerUser` 1, seed and both projects by hand) unless the person is an **active manager of a Premium company** that is paid (active, or past due inside its grace), active, not suspended and not itself included elsewhere. That company's subscription then **includes up to 2 more** companies its managers create: 3 in all. The slots belong to the subscription, not to a person.
- **An included company** has no trial and uses no trial claim. Its subscription is a server-kept **copy** of the Premium company's billing fields (`coveredBy`; the Premium one lists them in `covers`), so every access check, plan limit and rule works unchanged: full access and Premium's limits while Premium is paid.
- **When Premium ends** (cancelled, unpaid, or changed to Ultra or Starter), the webhook makes the copies `canceled`: the included companies are read-only, data kept, export working. Premium again restores them. An included company may subscribe on its own once its copy has ended; it then leaves the list (its place is free). Checkout refuses one whose copy is still live (`ALREADY_SUBSCRIBED`).
- **Deletion tools:** deleting an included company frees its place; deleting a Premium company makes the companies it included read-only.
- **Words:** the plan cards and the site say "Up to 3 companies" for Premium and "1 company" otherwise; the Terms' "Paid plans" has "More than one company"; the Billing page says "Included in the Premium plan of …" or "Premium also includes …" (and when they'd become read-only); the past-due banner names the company whose payment failed; Activity has both sides.
- **Where to create one (owner, 2026-11-16, after staging):** with one company the header had no switcher and the account menu has only Sign out (D-121). For a **manager of a Premium company**, the company name in the header now has a down arrow that opens a menu: the person's companies when there's more than one (the open one marked), then **Create a company** while they have fewer than 3 (it opens `/companies/?create=1`). Everyone else keeps the plain name, or the link to the list with two or more (D-105). The server still decides on creation. (A "Create a company" button beside Save in Settings → Company was tried first and removed the same day.)
- **Not in this version:** moving an existing company under Premium, or between Premium companies.
- **Rollout:** functions before the web app (the web parses the subscription strictly, and the new fields appear only once the functions write them). No rules or index change. Then `maxCompaniesPerUser: 1` in each project (RELEASE_RUNBOOK §16.4).

### D-202 — Low-stock texts: the company's switch, chosen people, the item's name (owner, 2026-11-22)

Builds on D-180 §12 (texts S1–S4, still behind `featureFlags.smsAlerts`, off). Design: [design/notifications.md](design/notifications.md) §24. **Reverses D-180 §12's "link-only texts" and SECURITY §10's "a link only, never an item's name"** (owner's decision: the name is readable on a locked phone).

- **The text** names the item and what's left now, with no link: "Pilotbin: Red tape is low at Bakery Co. (2 rolls left). Reply STOP to stop."; "… is out of stock at …"; "… was reported low at … (2 rolls left)." (never who reported it). Names as typed (accents and other alphabets kept; such a text costs 2–3 segments), on one line without control or direction characters, the item's cut at 40 characters and the company's at 30 with "..."; a name that looks like a link (a scheme, "www.", or "word.tld") is "An item" (the company's, "your company"). The quantity and name are the item's when the text is sent; an archived or deleted item is not texted (`item_gone`).
- **One text per item per person per day**, the company's calendar day (`sms_<uid>_item_<itemId>_<YYYY-MM-DD>`); emails keep their 12 hours. The caps stay (10 a day per person, 300 per 30 days per company, 1,000 a day overall).
- **The company's switch** (`companies/{cid}.settings.smsAlerts`: `enabled`, `mode`, `recipients`, `updatedAt`, `updatedBy`; missing means off, for every company, existing ones included): Settings → Notifications → My notifications → Low-stock texts, managers (owner, 2026-11-22: one section; the company's switch first, turning it off saved at once, turning it on shows the manager's own mobile number, then who gets them, with Save; the field is "Mobile number", the hint says Canadian). **All managers** (each who added a number) or **Chosen people**: 1 or 2 active members of any role; only they are texted, other managers aren't. Uids only on the company document (every member reads it), never a name or number. `getSmsAlertSettings` (the team with a status each: getting texts, hasn't set up texts yet, turned texts off; never a number) and `updateSmsAlertSettings` (the whole choice at once; every chosen uid an active member of the company, else MEMBER_NOT_FOUND; audited `notifications.sms_company_updated` with the chosen names). Both class `account`, `manage_settings`: turning texts off or taking someone off works read-only; turning on, changing the mode while on or adding someone re-checks `write`, the switch and the plan. Removing a chosen member takes them off the list (their number stays with their account).
- **Consent stays each person's:** a manager never enters anyone's number. A chosen person sees "Get low-stock texts?" on Home (Add my number, No thanks; No thanks stores Off, so it's remembered on every device) and **Text alerts** in the account menu (`/c/text-alerts/`). The personal callables (`getSmsStatus`, `startSmsVerification`, `confirmSmsVerification`, `removeSmsPhone`, `updateNotificationSettings`) move from `manage_settings` to `view_own_notifications` (any member): an employee may add a number or turn texts on only while chosen (`SMS_NOT_CHOSEN`); seeing the status, Off and removing the number always work; the low-stock emails stay managers' (`PERMISSION_DENIED` for an employee). STOP still wins over everything.
- **Plans:** Ultra and Premium (`plans/ultra.features.smsAlerts` too); never the trial. The site says SMS alerts "come with Ultra and Premium" (owner, 2026-11-22: no "planned" on the site).
- **Checked again at send:** the company's switch (`sms_company_off`), still a recipient (`not_recipient`: not chosen any more, or not an active manager under All managers), texts on themselves, the plan, the number, STOP, the item.
- **Rollout:** functions, then hosting (the web parses the company document's new field only when it exists; it appears only after a manager saves). No rules or index change. On each project, `plans/ultra` gets `features.smsAlerts: true` (the operator's seed command). Nothing is texted until CLOUD_DEV_RUNBOOK §72 is done.
- **Consent for toll-free verification (owner, 2026-11-22):** consent version `sms-2026-11-22`: "Text me Pilotbin low-stock alerts (item name and quantity left) at {phone}. Up to 10 texts a day. Message and data rates may apply. Reply HELP for help, STOP to stop. Consent is not required to use Pilotbin.", agreed with an **unticked checkbox** (Agree and turn on texts stays off until it's ticked), with Terms of Service and Privacy Policy links beside it; `sms-2026-11-10` stays readable for records made with it. The privacy policy's SMS paragraph now says what Twilio receives, how a person opts in, what's kept, STOP and HELP, and that mobile numbers and consent are never sold or shared for marketing (still "planned, not available yet"). Shipped without running tests (owner's instruction); format, lint and typecheck were run.
- **Open (lawyer):** employees getting texts at a manager's request; item names on lock screens; the privacy policy's wording when texts go live.

### D-203 — The Book page: a free call or visit, asked for on the site (owner, 2026-11-22)

Design: [design/marketing-site.md](design/marketing-site.md) §14. A request, not a calendar: no third-party scheduler, nothing loaded before a form is sent.

- **The page:** `pilotbin.com/#book`, "Book a call · Pilotbin". Linked from the home hero ("Book a free call", beside the waitlist form), Pricing (under the plans), Contact and the footer; not in the top menu. Free, for anyone.
- **The form:** what it's about (Learn more about Pilotbin, or Help importing my inventory: then Manually or From a spreadsheet, and about how many items: under 100, 100–500, 500–2,000, over 2,000; a spreadsheet is never attached, "We'll ask for it by email."); how to meet (a 30-minute Zoom call, or in person, about an hour, GTA only: then the city from a list of 18, the address asked by email later); two or three preferred times, each a day and a part of the day (9–12, 12–3, 3–6), Monday to Saturday, tomorrow to 30 days on, Toronto time; name, email, business name, phone (optional), industry (9 choices), number of locations (1, 2–3, 4–10, more than 10), people who'll use the app, an estimate (1–5, 6–15, 16–50, more than 50), and a note (optional, 1,000 characters). The owner added industry, locations and team size, 2026-11-22.
- **`requestBooking`:** public, class `account`, App Check limited-use, the same honeypot, switch (`featureFlags.siteForms`) and IP and project limits as the other two forms (shared counts). Strict input (`requestBookingInputSchema`), the day range checked again with the server clock (`bookingDateAllowed`, INVALID_INPUT). Stored at `siteBookingRequests/{auto ID}` with the consent text of `booking-2026-11-1`, `status: 'new'`, `deleteAt` 12 months on (TTL), server-only in the rules.
- **The email to hello@:** after the transaction, through Resend (`RESEND_API_KEY`, now also bound to `requestBooking`), from `alerts@pilotbin.com`, Reply-To the person, every answer escaped, idempotency key `booking-<id>`. Its outcome is `emailStatus` (`pending`, `sent`, `failed`); a failure still answers the same success (the request is kept; the export shows which weren't emailed). The person gets no automatic email: the page says "Thanks. We'll email you within 1 business day to confirm a time."
- **Deletion:** `site-forms --export booking`, and `--delete <email>` and `delete-user` remove a person's booking requests with their other site entries.
- **Cancelling (owner, 2026-11-23):** by email only, no cancel link: the thank-you says "Need to change or cancel? Reply to our email, or write to hello@pilotbin.com." The owner runs `site-forms --cancel <request ID>` (the ID ends the email to hello@), which, after `--apply` and a typed `cancel`, sets `status: 'cancelled'` and `cancelledAt` in a transaction. The request is kept until its `deleteAt`, like the others; the export's Status and Cancelled columns show it. No privacy wording changes: what's kept and for how long are the same.
- **One question at a time (owner, 2026-11-23):** the form is a set of steps, one on screen, with a step count, a step list (phones: the count and the step's name) and a progress bar: 1 what it's about; 2 the inventory (import help only); 3 how to meet; 4 the times, after the city for a visit; 5 about you; 6 the note, the consent line and Send request. Nothing is chosen at the start; Next turns on once the step's required answers are in, and a wrong day or email is named under the step once the field is left. Enter before the last step means Next. The page asks for **two** times (the server still accepts two or three). While sending, the button shows a spinner and "Sending…"; once sent, the form gives way to a thank-you panel (a check, "Request sent. Thank you!", the email we'll answer, the meeting, the city and the two times, links home and to Pricing). "What to expect" moved under the form, as tiles; the form is the page's full width.
- **Privacy (draft, for the owner's approval):** the page lists the Book form's fields, its 12 months, and that each request is emailed to us through Resend (US, 30 days). The privacy page's "Last updated" is `TERMS_VERSION`, unchanged here.

### D-204 — Settings and Members under the avatar; Tools on the phone bar (owner, 2026-11-23)

Amends D-105, D-117, D-184 and D-191.

- **The account menu:** the initials (and, from 640 px, the name) at the top right open a menu headed by the person's name and email (not items), then a manager's **Settings** and **Members**, **Catalog** on phones (below 1024 px), **Text alerts** when the company chose them (D-202), and **Sign out**, set apart by a line. A mouse resting on it opens it without moving focus, and leaving closes it after a moment (200 ms, so crossing to the menu doesn't); a click keeps it open; touch and the keyboard work as before (Enter, Space, the arrows, Escape). An employee's holds Sign out (and Text alerts). The company list's and onboarding's account menu is unchanged (no company pages).
- **The navigation:** Members and Settings leave it at every width. Desktop: Home, Items, Scan, Catalog, Activity, then Tools (D-191), unchanged otherwise. Phones: "More" is gone; the bar's last entry is **Tools** (wrench icon), a menu above the bar with the item tools (Restock, Import, Export, Print labels; an employee's Restock only), named "Tools, Restock open" and marked like a current entry on a tool's page. A manager's bar: Home, Items, Scan, Activity, Tools.
- **Catalog on phones (owner's choice of three: the account menu, the Tools menu, a link on Items):** the account menu, with Settings and Members, as set-up visited now and then. Which menu shows it follows the window's width (`useMinWidth(1024)`), so a resized window moves it.
- **The menu's look (owner, 2026-11-23):** from 640 px the name is already beside the initials, so the menu's header says "Signed in as" and the email; on phones (initials only) it shows the name and the email. No row or header colour (owner, the same day): each item has its icon in a small tile (Settings, Members, Catalog: the sections' icons; Text alerts; Sign out), and only the tile changes, tangerine on hover, focus and the current page (which is bold too), red on Sign out; the keyboard's focus also gets an outline; the phone Tools menu shows the tools' icons the same way.
- **Unchanged:** the pages and the server decide who may open them (D-096); a blocked company's manager still reaches Members.

### D-205 — Launch: the home page redesign and Start free trial everywhere (owner, 2026-11-24)
- **Launch:** every "Get early access" / "Join the waitlist" button and the waitlist band at the bottom of each page is now "Start free trial", linking to `https://app.pilotbin.com/signup/` (pricing buttons keep `data-plan`, so `planLinks()` adds plan, period and currency). The header adds Log in (`https://app.pilotbin.com/`). The `#waitlist` view stays for old links but nothing links to it.
- **Home (owner's design canvas "Pilotbin Home Redesign"):** phone first. Hero with one main action (Start free trial), the LAUNCH50 note, "30-day free trial" and "No credit card needed", a phone mock with an SMS alert and a Watch the demo button that opens the video in a dialog (privacy-enhanced player, loaded on click, `demos()` in `site.ts`). Then who it's for, the problem, features (no Read more), how it works, the 50% offer band, pricing (Monthly by default), Book a free call, FAQ, final Start free trial band, and a sticky Start free trial bar under 760 px.
- **SEO:** title "Pilotbin · Inventory management software with low-stock alerts"; the description names inventory management software, email or SMS alerts and the 30-day trial.
- **Tests:** the site's page tests now describe the new home (hero, plan buttons, menu with Log in, the demo dialog, three logos); the wording rules still hold (no "shops", no Toronto outside the privacy and Book pages, the email-alert sentence twice, a description of 153 characters). E2E journey 25 (2026-11-24, after the scheduled CI run failed): the waitlist form test uses the `#waitlist` view, since the home has none; the home's chip strip, which scrolls sideways on a phone, takes keyboard focus and is named by its heading (axe `scrollable-region-focusable`), as the plans table does.
- **App sign-up:** `createCompany` is still the closed beta (D-169) until the owner sets `featureFlags.companyCreation` to `true` on prod's `platformConfig/global`; until then the trial buttons reach the app's invite-only message.

### D-206 — A tab switch stays in the running app: no page load, no full-screen "Loading…" (owner, 2026-11-24)

Amends D-117 (the bar's plain links and `fullLoad`), D-118 (the bell's links) and D-204 (the account menu's company pages). **Reported (owner, staging and production):** moving between tabs (Items → Home) sometimes showed "Loading…" for 10 to 20 seconds; a reload then showed the page at once. Web only: no functions, rules, index or data change.

- **The cause:** every entry of the navigation (the bar and the sidebar, the Tools menu and group, the account menu's Settings, Members and Catalog, the bell) was a plain link, so each tab switch loaded the whole app again. A page load waits, one step after another, for: the document; Firebase Auth's start-up check of the account (`accounts:lookup`, which waits for an App Check token, on every load); a new Firestore connection; the Terms and member listeners behind the full-screen "Loading…" (`RequireAuth`, `TermsGate`, `CompanyGate`). It also called `ensureProfile` and `getEntitlement` and read the bell's counts again. In the emulators a switch made about 64 requests (Home ↔ Items, 2026-11-24). On a real network one of those requests held up (a stalled connection, a slow token) holds the whole screen, and the 2026-11-17 watchdog covers only the pages' own reads, not this start-up. Reproduced in the emulators with the sign-in check held 15 seconds: a switch took 15.5 seconds.
- **The decision:** those entries are `next/link` links. The page opens inside the running app, as DATABASE_SCHEMA §7.2 already described the shell ("kept while moving between pages in the app"). The sign-in, App Check, the Firestore connection, the gates and the shell stay; a tab switch shows at most the new page's own loading text, never the full-screen one. With the sign-in check held 15 seconds, every switch takes well under 5. In the emulators a switch takes about 50 ms (was about 135) and 10 to 14 requests: the page's own reads and `getEntitlement`, with no document, sign-in check, `ensureProfile` or new connection.
- **Kept from a page load:** a page opened from the frame (a plain click on a link in the header or the navigation: the bar, the sidebar, Tools, the account menu, the bell) makes the shell read the entitlement (`getEntitlement`) and the bell's counts again, in the background: what's on show stays until the answer arrives, and a failed re-read keeps the last known entitlement (an `ENTITLEMENT_BLOCKED` answer still replaces it). A new tab (a modifier key), Back, and links inside pages read nothing, as before: those were never page loads, and `getEntitlement` shares the per-person budget of 60 calls a minute with stock changes (D-066), so re-reading on every page change would spend it during a quick run of item pages (Scan → item → Update). A tab switch now makes one call (`getEntitlement`) where its page load made two (with `ensureProfile`), and no listener reads or sign-in check.
- **Still a page load:** opening the app, a reload, links from emails, texts and labels, another company from the Premium menu, and Create a company (`fullLoad`, kept for those).
- **Unchanged behaviour:** Settings' unsaved-changes question (2026-11-16) still asks before a tab switch (its click listener runs before the link's); Cancel stays with the edit. The Export note in the frame shows only on the page it was saved from, as when a page load cleared it.
- **Tests:** E2E journey 36 (390 and 1280 px): with the sign-in check held 15 seconds, Home → Items → Home → Activity → Settings (account menu) → Restock (Tools) → Catalog (desktop) and Back each show their page within 5 seconds in the same document, with no full-screen "Loading…", one entitlement read each from the frame and none for Back; the reload afterwards does make the sign-in check (the control); Settings with an unsaved edit asks, Cancel stays, OK opens Home. Before the change it failed at the first switch (15.5 s). Journey 2 (settings) now checks both sides of the entitlement read in a read-only company: Members opened from the account menu stays read-only while its re-read is held (D-206), and a page load still offers writes until its first read answers (D-068). Web: a page opened from the navigation or the account menu reads the entitlement again (what's on show stays; a failed re-read keeps it; blocked replaces it), opening the menu itself, a link inside a page and a modifier-key click read nothing; the bell's queries once again per page opened from the frame and none for a link inside a page; the Export note; the links checked as built (`trailingSlash`). Mutation-checked, 10 of 10 caught (each of the two click listeners, the modifier keys, the link test, the bell's and the entitlement's re-read trigger, keeping the last answer, the card's re-read, the Export note).
- **Not covered here:** the cloud. The check on staging and production is CLOUD_DEV_RUNBOOK §74.

### D-207 — Industry pages on their own URLs: the hub and print & sign shops (owner, 2026-11-24)
- **Why:** the site is one page whose views are hashes, which search engines index as a single page. Industry pages must rank on their own, so each is its own HTML file with its own title, description, canonical URL and one `h1`.
- **How:** a page is `apps/site/src/pages/<path>.html`: a `<!--page {path, title, description, crumb}-->` header and one `<main>`. The build (`parsePageSource`, `separatePage` in `scripts/lib/site-build.mjs`) wraps it in the built home page's head, header and footer, points their hash links at the home page (`/#pricing`), marks the menu's section current, and writes `dist/<path>.html` (Hosting's `cleanUrls`), or `<path>index.html` for a path ending in `/`. No inline scripts, so no JSON-LD; the FAQ is plain text.
- **Pages:** `/industries/` (the hub) and `/industries/print-shops`. The menu's "Who it's for" becomes Industries (`/industries/`); the footer lists Industries and "Print & sign inventory"; the home page's Print & sign chip links to the page; both are in `sitemap.xml`. The `#use-cases` view stays, linked from the footer and the hub.
- **Wording:** the industry pages may say "shop" (it is what people search for); the main page keeps its no-"shop" rule.
- **Added (2026-11-24):** `/industries/screen-printing-embroidery` (blanks by size and colour, ink by the gallon, thread by the cone), linked from the hub, the footer, the home page's chips and the sitemap.
- **Added (2026-11-24):** `/industries/dental-offices` (gloves, composite, anesthetic, impression and sterilization supplies). Its FAQ says Pilotbin stores no patient information, and that expiry dates and lot numbers go in custom fields with no expiry reminders yet. The home chip "Dental clinics" became "Dental offices".
- **Pictures (owner, 2026-11-24):** each industry page has two drawn illustrations (SVG files in `apps/site/public/images/industries/`, 1200×800), one in its "Why…" section and one in "How it works"; the hub's cards show the first. They stand in for photos the owner will supply: a photo replaces one by its file name and the `src` extension. The image hosts are blocked in the build workspace, so AI-generated or stock photos have to come in as uploaded files. The owner's photos (2026-11-24) now replace the first picture on each page and the hub cards, cropped to 3:2 as WebP: `print-shops-colour-check`, `screen-printing-embroidery-hoop`, `dental-offices-operatory-photo`. The remaining drawings were removed at the owner's request (2026-11-24), so each page has one photo.
- **Planned next (owner, 2026-11-24):** dental labs, salons & spas, cleaning companies, bakeries; later woodworking, auto detailing, vet clinics, cafés, small manufacturers, and small labs once expiry-date alerts exist.
- **Added (2026-11-25):** `/industries/dental-labs`, `/industries/salons-spas`, `/industries/cleaning-companies` and `/industries/bakeries`, on the dental page's layout, each with one owner photo (`<slug>-photo.webp`, cropped to 3:2, 1500×1000 WebP; the bakery and cleaning photos cropped so no business name shows). Each is linked from the hub (a card), the footer, the home page's chips and the sitemap. The hub's "Also used by" band now names the later industries. What the pages say that the product doesn't do: no patient or client information (dental labs, salons), no connection to lab, booking or point-of-sale software, no recipe deductions (bakeries), no client invoicing (cleaning); one location per item, so stock in two places is two items (cleaning); expiry and lot in custom fields with no reminders. A page test fails while any page's image is missing from `public/`.
- **Menu (owner, 2026-11-25):** Industries is in the footer only, no longer in the header's menu. The build marks a page's section current only inside the header's menu, so no menu link is current on the industry pages.

### D-208 — Incoming items: a fourth count on the dashboard's Stock card (owner, 2026-11-25)

Amends D-116 and D-127 (three counts in the Stock card) and D-126 ("the dashboard has no restock counts"). Web only: no functions, rules, index or data change.

- **What:** after Active, Low-stock and Out-of-stock items, "N Incoming items" (one: "1 Incoming item"): the items a manager has ordered and not yet received in full. It is Restock's On order count (`count()` on `purchaseRequests` `status=='ordered'`, the automatic `status` index; one open request per item, so one per item, including any order that is overdue), and it opens Restock's On order tab. Every member sees it, as every member has Restock (D-128). No dot beside it. It loads, fails, retries, re-reads and is announced like the other three.
- **Layout:** two by two on a phone (under 640 px), four in a row from 640 px. A line between neighbours in a row, none at the start of a row.
- **Cost:** one more `count()` per dashboard load, about 1 read: `DASHBOARD_QUERIES` 5 (employee) and 7 (manager), was 4 and 6.
- **Tests:** web: the link and its address, the four counts and their grid, the read budget (one restock count, the On order one, for both roles). E2E journey 16: the card's text with Incoming items, two rows on a phone and one on desktop, two rows with a wide font at 390 and 320 px; journey 20: with a seeded order, an employee's card says "1 Incoming item" and opens the On order tab listing it.

### D-209 — Google Analytics on the site and in the app, on unless the person turns it off (owner, 2026-11-25)

Amends D-053 (`measurementId` was refused: "no Analytics"), marketing-site.md §2 ("no third-party request until a form is sent") and the Privacy policy ("uses no analytics", "the app has no analytics"). The owner chose browser events only for now, and (same day) **no question**: analytics is on for everyone unless the person turns it off. **The Privacy policy wording is a draft awaiting the owner's approval.** `TERMS_VERSION` (the policy's "Last updated") is unchanged here, as with D-203's draft; bumping it would ask every signed-in user to accept again (D-187), the owner's call.

- **No question (owner, 2026-11-25):** Google Analytics loads on every visit; an opt-in bar was built first and removed the same day. **To turn it off:** the site's footer, **Analytics choices**; the app's account menu, **Analytics**. Both open the choice (**Keep on**, **Turn off**, and the Privacy policy link). Turn off is kept in the browser's storage (`pilotbin.analytics`), never a cookie, and stops sending at once (the site reloads the page without gtag.js; the app turns collection off); the next visit loads nothing from Google.
- **Which builds:** only those with a measurement ID: `firebase/site-apps.json` → `pilotbin-prod.measurementId` (`G-0HJ6FFRBJX`, the site's GA4 stream) and `firebase/web-apps.json` → `pilotbin-prod.measurementId` (`G-NGFKG6J8MY`, the app's Firebase web app). Dev, staging and the emulators have none: no bar, no menu item, nothing sent. Prod's production preview channel (RELEASE_RUNBOOK §7.4) is where the site's is tried.
  - **Checks:** the site's `entryProblems` refuses an ID not shaped `G-…`; `check-site-build` refuses a build lacking the target's ID or holding another project's. The app's `build-web` refuses an entry ID that isn't Firebase's own for the web app (`apps:sdkconfig`), and the Hosting predeploy check reads `measurementId` like the other config values (another project's, or a missing one, is refused). `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` is a declared public variable; the emulator setup never uses it.
- **The site** (`apps/site/src/analytics.ts`): Google's snippet as module code (the CSP refuses inline scripts), `gtag.js` added on load unless turned off. Events: `click_start_trial` with `location` (`header`, `hero`, `pricing`, `footer`, `<industry>_page`, `industries_page`, else the view) on every link to the app's sign-up; `generate_lead` with `form` (`waitlist`, `contact`, `booking`) when a form was sent. CSP (both site configs): `script-src` adds `https://www.googletagmanager.com`; `connect-src` adds `https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com`; `img-src` adds `https://*.google-analytics.com https://*.googletagmanager.com`.
- **The app** (`apps/web/lib/analytics`): Google Analytics for Firebase (`firebase/analytics`, part of the `firebase` package already pinned: no new dependency), loaded by a dynamic import unless turned off. No automatic page views: each page view, and every event's `page_location` and `page_referrer`, is the origin and path only, so an invite's fragment or an unsubscribe token never reaches Google.
  - **Who:** `identify` after the company shell has the entitlement: `setUserId` with the Firebase uid, and user properties `role` (manager/employee), `plan` (the planId) and `team_size` (active members). Never a name, email or company name; forgotten on sign-out.
  - **Events** (lowercase, underscores, at most 40 characters; parameters are fixed words and counts only): `sign_up` and `login` (`method`: password/google); `company_created` and `trial_started` (a new company, which always starts on the trial plan); `item_created`; `import_completed` (`row_count`, `status`, when the commit call returns finished); `member_invited` (`role`); `stock_updated` (`direction`: used/added/set); `delivery_received`; `low_stock_reported`; `follow_up_sent`; `qr_scanned` (the in-app scanner, or a label scanned with the phone's camera); `labels_printed` (`label_count`); `item_ordered` (`item_count`); `export_excel`; `analytics_viewed` (the Material costs cards); `checkout_started` (`plan`, `interval`); `page_view`. Callable events come from one place, `invoke()`, after the result validates (`callableEvent` in `lib/analytics/events.ts`), so only calls that worked count.
  - **Not yet:** `setup_help_requested` and `thanks_sent` (no such feature yet); `purchase`, `plan_changed` and `subscription_cancelled` from the Stripe webhook through the GA4 Measurement Protocol, a later change that needs an API secret set at the CLI prompt.
- **Owner's setup in GA4** (RELEASE_RUNBOOK §7.9): turn off Enhanced measurement's "Page changes based on browser history events" on the app's stream (the app sends its own path-only page views); register the custom dimensions; mark the key events.
- **Tests:** web: the event map (each callable, none for a running import or other calls, an invite carries the role and never the email), path-only locations, the setup (Analytics only in cloud mode with an ID), the choice (no question; on by default; the menu opens it; Keep on starts and Turn off stops, both remembered; accessible; nothing without an ID). Site: the choice and the footer button, nothing without an ID, gtag.js with the ID on the first visit, Turn off remembered and nothing loaded after, `click_start_trial`'s locations, `generate_lead` without the form's contents, the privacy text, the CSP. Integration: both builds' ID checks and the CSP hosts.

### D-210 — Deleting an unused custom field; no launch discount on the site; no Log in in the site's menu (owner, 2026-11-27)

- **Custom fields can be deleted** (owner: "Real delete, unused only"; amends D-072 item 3, "there is no hard delete"): `deleteCustomField` removes a field for good, only while no item, archived items included, has a value for it. Otherwise it's `FIELD_IN_USE` (a new code, `failed-precondition`), and the manager archives it instead.
  - **Callable:** class `write`, company-scoped with `manage_catalog` (managers only), in the operation manifest; input `{ companyId, id }`, result `{ changed: true }`; an unknown ID is `ENTRY_NOT_FOUND`.
  - **How:** in one transaction, the field is read, then one query (`items` where `custom.<fieldId> != null`, limit 1); the field document is deleted. Item writes read the company's fields in their own transactions, so an item can't gain a value for the field while it's being deleted. The label is free again afterwards; a new field always gets a new ID.
  - **Audit:** `custom_field.deleted` with the label and type; the activity log says "deleted the custom field “Colour”".
  - **Screen:** Catalog → Custom fields: Delete (red) in an active field's "⋯" menu, and a Delete button beside Restore on an archived one. Both ask first ("It's removed for good and can't be restored…"). A field in use gets "Some items have a value for “X”, so it can't be deleted. Archive it instead to hide it."
  - **Known edge:** an import preview made before the delete still maps its column to the field; committing it writes values under the deleted field's ID. Nothing shows or exports them (only known fields are shown), and an item edit drops them.
- **The site offers no launch discount** (owner): the 50% off / `LAUNCH50` wording is gone from every page: the hero badge and code line, the "pay half price" band, the end-of-page lines, the sticky bar (now "30-day free trial · No credit card needed"), the waitlist page's offer box and list item, and the industry pages. The first 10 companies' free help loading their list stays. The Stripe promotion code `LAUNCH50` is unchanged (owner's call in the Stripe Dashboard).
- **The site's menu has no Log in** (owner): Home, Features, Pricing, FAQ, Contact and Start free trial.
- **Tests:** functions: delete refused while an item (active or archived) has a value, deleted when none does, audited, label freed, unknown ID; the in-memory Firestore now knows `!=`, map paths and `empty`. Emulator: delete over the wire (in use, archived, then deleted; an employee refused), and `deleteCustomField` in the tenant-isolation and entitlement batteries. Web: Delete asks first and deletes; an archived field's Delete; the in-use message; none read-only; the activity sentence. Site: no discount wording on any page; the menu without Log in.

### D-211 — The launch home page from the design canvas (owner, 2026-11-28)

- **What:** the owner reviewed a redesign on a Design canvas (ideas from agendrix.com in Pilotbin's colours) and asked for it on the site "as it is": the home view's sections, the header and the footer are replaced; every other view and the industry pages keep their content and take the new header and footer.
- **Home, in order:** dark hero (headline with a yellow highlighter, four uses, Start free trial, Watch the demo, a tilted phone with an SMS alert); the industry chips; three feature sections (alerts with a real app screenshot, ordering, costs with a chart); How it works; Why Pilotbin; Industries (four photo cards); a final band with Start free trial and Book a free call. The home has no plan cards; Pricing keeps them.
- **Menu (amends D-210):** Features, Industries, Pricing, FAQ, Book a call, with Log in and Try it free beside it; Industries is current on the industry pages. Below 760px the menu links are hidden and only Log in and Try it free show, as on the canvas.
- **Footer:** Product (Features, Pricing, Industries), Company (About, Contact us, Book a call, Start free trial, FAQ), Legal (Privacy, Terms, Analytics choices — kept for D-209).
- **CSP:** the canvas used inline styles; each became a generated class (`s-…`, `!important` so it still wins as inline did), the canvas's classes took a `pb-` prefix, and everything is scoped to `.pb` (light only) in site.css. Motion (the SMS alert after load, sections fading up, the chart growing) is `homeMotion()` in site.ts with CSS transitions; reduced motion shows everything at once.
- **Not taken from the canvas:** "Code LAUNCH50 for 50% off" (D-210: no discount on the site).
- **Pictures:** `/images/home/`: the app screenshot and the dental patient are the owner's; the print rolls, stock room and stock-check photos are watermarked Unsplash+ previews the owner chose to use for now and will replace.

### D-212 — Every page in the launch home's look (owner, 2026-11-28)

- **What** (owner: "same look, same content"): every view and the separate pages take the D-211 home's style; their text and sections are unchanged. All of it is one block at the end of site.css, scoped to `#main main:not(.pb)`.
- **The top of each page** (`.page-head`, the waitlist `.hero`, the industry pages' `.hx-hero`): the home hero's dark band with the orange glow and curved bottom; white headings, light text, yellow links; phone mocks keep their own colours.
- **Headings:** `<em>` in an `h1`/`h2` is the yellow highlighter. Section heads are centred, and `.tag` in a section is the home's orange label.
- **Bands:** `.band` is the grey-to-white wash; `.band-dark` is the home's rounded dark "Start today" card.
- **Buttons and cards:** pill buttons (ghost: grey with a dark-grey outline); cards, plans, FAQ items and forms are rounder, white, with a soft shadow.
- **Light only:** the dark-mode colours are off on every page, like the home.
- **Motion:** each section after a page's top fades up the first time it shows (`homeMotion()` adds `.pb-reveal`).
- **Privacy and Terms keep their earlier design, with no motion** (owner, same day): their `<main class="legal">` is left out of the block and of the fade-ups; they take the new header and footer only.
- **"Analytics choices" leaves the footer** (owner, same day): the button now sits on the privacy page, under the paragraph about Google Analytics ("turn it off at any time with Analytics choices just below"), so the D-209 off switch is still one click away.
- **Fix found on the way:** the analytics bar's `.consent` rule also matched the forms' privacy notes (`p.consent`), which then sat fixed at the bottom of the screen on Contact and the waitlist; the bar's rules now name `section.consent`.

### D-213 — Pilotbin vs Sortly, a comparison page (owner, 2026-11-29)

- **What:** `/pilotbin-vs-sortly` (`src/pages/pilotbin-vs-sortly.html`), modelled on Sortly's own comparison pages: dark hero with the owner's warehouse photo (Unsplash, Centre for Ageing Better) and a "$79/mo, 2,000 items, up to 15 people" card; an at-a-glance table and a feature table, each with a Verdict column; prices at 500 and 2,000 items, monthly and yearly; a photo section on what Pilotbin does for the team; "When Sortly may be the better fit"; questions about switching; the dark call-to-action band. In the sitemap and the footer's Product column.
- **Facts:** Sortly's from sortly.com/pricing and its help centre (quantity alerts on Advanced and up, 14-day trial, 20% yearly discount after the first year), checked 2026-11-29, dated on the page with a not-affiliated note; Pilotbin's from the plans (`scripts/seed/config.json`: 3/7/15 members, 25 custom fields, SMS on Ultra and Premium) and the site. Where Sortly is ahead (more items, offline, QuickBooks and Amazon Business, several photos per item, 3 years of history, a free plan) the page says so. Re-check Sortly's prices before relying on the page for long.

### D-214 — Search finds the start of any word of an item's name; the search field keeps fast typing (owner, 2026-11-30)

- **Why:** the owner found the Items search flaky: "Blue ink" wasn't found by "ink" (D-013 matched only the start of the whole name), and typing fast lost letters.
- **Typing:** the field reports a search 300 ms after typing pauses (D-079) and the page's address follows a moment later; the field took that address back as its text, dropping what was typed in between. It now ignores the address catching up to the text it sent, and still takes any other change (Back, a cleared filter). `item-search.tsx`, with a regression test.
- **Search (owner's choice of three: the start of any word; not anywhere in the text, which costs many more keys per item; not start-only):** each item stores **`nameWords`**: every prefix, up to **20 characters** (`NAME_WORD_KEY_MAX`), of the name key (`nameLower`) read from each word start. A word starts at the name's start and at every letter or digit after anything else, so "Blue-ink (10 pk)" is found by "ink", "10 pk" and "pk", never by "nk". "Blue ink" → b, bl, blu, blue, blue i, blue in, blue ink, i, in, ink. No key ends with a space; keys are counted in characters, so an emoji is never split.
- **The query:** the name branch is `nameWords array-contains <search key>` with the list's equalities, in `nameLower` order (D-076's merge with the SKU branch is unchanged: name matches first, then SKU matches not yet shown; the SKU stays a prefix range on `skuLower`). A search longer than 20 characters looks up its first 20 (trailing space trimmed) and the page keeps only names that hold the whole search at a word start (`nameMatchesSearch`), so a page can show fewer than 25. Reads per page are unchanged (≤ 50 for a search).
- **Indexes:** 8 new composite indexes (`nameWords` CONTAINS, `status`, [one facet], [`lowStock`], `nameLower`): 32 → 40 for items, 58 → 66 in all; still derived from the shapes by `item-list.test.ts`. `nameWords` has **no single-field indexes** (a field override): no query uses them, and a long name has hundreds of keys.
- **Size:** a 120-character name has at most 61 word starts × 20 keys; a typical name (5 words) about 40 keys. The schema allows up to 2,400 (`ITEM_NAME_MAX × NAME_WORD_KEY_MAX`).
- **Writers:** `createItem`, `updateItem` (on a rename, with `nameLower`) and the import's create and update write it. It is derived like `nameLower`: never shown, never audited, and it never changes `updatedAt` or `version` on its own. The item schema accepts it absent (an item stored before D-214) and doesn't check it against the name when read, so a stale value never drops an item from a list.
- **Backfill:** `pnpm backfill-search --project <id> [--company <cid>] [--apply]` (operator command, bundled like `backfill-analytics`, dev and prod by name, prod's `--apply` asks for the project's name). It writes only `nameWords`, only where it is missing or differs, each write conditional on the item's update time (a rename meanwhile counts as "changed meanwhile"; it already wrote its own keys). Counts only, never a name. Until it runs, an older item is found by its SKU but not by its name, so it runs before the web app is deployed.
- **A test fix it exposed:** the new test file moved `exports` into `delete-company`'s emulator group, and `delete-company` counted the export test's leftover import upload. `RulesTestEnvironment.clearStorage()` had never cleared anything here (it lists the client SDK's default bucket, `<project>` without `.appspot.com`, and only its top level); `tests/support/storage.ts`'s `clearAllStorage` empties the real bucket, every folder included, and the four tests that clear Storage use it.

## 2. Stack review: where the required stack needs care (not rejected)

The required stack is **adopted as specified**. The following are caveats, not changes:

| Topic                               | Caveat                                                                                                                   | Handling                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Next.js App Router + Capacitor      | Server features are incompatible with static packaging                                                                   | D-010; Phase 0 spike                                                  |
| Firestore + reporting               | No joins/aggregations beyond count/sum/avg; no full-text                                                                 | D-013; `count()` aggregations (no hot counters); exports for analysis |
| Firestore location                  | Immutable                                                                                                                | D-011 / U-001                                                         |
| Rules + multi-doc consistency       | Rules can't enforce cross-document invariants well                                                                       | D-002 (server write path)                                             |
| Cloud Functions in a pnpm workspace | Deploy friction                                                                                                          | D-001 bundling                                                        |
| Web host ↔ Firebase region latency  | The host serves static UI (Firebase Hosting's CDN since D-141, Vercel before); data calls go browser → Firebase directly | Not on the critical path                                              |

---

## 3. Questions that need the owner's answer (material to security, data, cost, or behavior)

| ID        | Question                                                                                                                                                                                                                                                                  | Default used until answered                                                                                                                                                                                                                  | Why it matters                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| ~~U-001~~ | Firestore region                                                                                                                                                                                                                                                          | **Resolved: Toronto (`northamerica-northeast2`)** — owner, 2026-10-18                                                                                                                                                                        | Irreversible once created.             |
| ~~U-002~~ | Launch sequence                                                                                                                                                                                                                                                           | **Resolved:** private beta with manual trial extensions; public launch only after Stripe is built. No credit card for the trial; after expiry users keep read-only access and can export to Excel but cannot update data and must subscribe. | —                                      |
| ~~U-003~~ | Mobile packaging                                                                                                                                                                                                                                                          | **Resolved:** Capacitor with a static-export build (D-010 stands).                                                                                                                                                                           | —                                      |
| ~~U-004~~ | Retention                                                                                                                                                                                                                                                                 | **Resolved:** data is kept indefinitely; the manager can delete all data and the account (FR-LIFE-03). Legal erasure procedure remains under U-005.                                                                                          | —                                      |
| **U-005** | Privacy/legal review (PIPEDA, Quebec Law 25, terms/privacy policy, DPA) and where customer data may be processed (Stripe, email/SMS providers, AI). Includes trial claims (D-057): keyed email hashes kept after account deletion for abuse prevention, 3-year retention. | **D-186:** no lawyer until a trigger (design/legal-revisit-with-counsel.md); the owner's best-effort text meanwhile (D-187)                                                                                                                  | Required before public launch.         |
| **U-006** | Behavior for `suspended` companies (operator-set; full block vs read-only+export).                                                                                                                                                                                        | Blocked, but managers may still request export                                                                                                                                                                                               | Fairness vs abuse handling.            |
| ~~U-007~~ | Explicit company owner role                                                                                                                                                                                                                                               | **Resolved (owner, 2026-10-18):** no separate owner; any manager can delete the company's data and account (re-auth + typed confirmation + cancellable grace).                                                                               | —                                      |
| **U-008** | Offline stock adjustments in the shop floor (poor Wi-Fi)?                                                                                                                                                                                                                 | Online-only MVP                                                                                                                                                                                                                              | Large complexity jump if required.     |
| ~~U-009~~ | Is prefix-only search acceptable for MVP?                                                                                                                                                                                                                                 | **Resolved (owner, 2026-10-22, D-071):** yes, prefix-only search for the MVP. Since D-214 (2026-11-30), the start of any word of the name.                                                                                                   | —                                      |
| ~~U-010~~ | Employee export / history visibility                                                                                                                                                                                                                                      | **Resolved:** employees cannot export; employees can see all stock history.                                                                                                                                                                  | —                                      |
| **U-011** | Email provider (Resend/Postmark/SendGrid/Firebase Extension) and SMS provider (Twilio etc.) for later phases; plan pricing and currency (CAD?).                                                                                                                           | Deferred                                                                                                                                                                                                                                     | Cost, templates, deliverability.       |
| **U-012** | Pricing model shape (per company flat tiers by item/member limits?).                                                                                                                                                                                                      | Configurable; seed `trial` + placeholder tiers                                                                                                                                                                                               | Drives plan limit data model.          |
| **U-013** | Arrival estimate granularity: date only, or date + time?                                                                                                                                                                                                                  | Date required, time optional (shown in company timezone)                                                                                                                                                                                     | UI and "overdue" semantics.            |
| **U-014** | Follow-up timing defaults and recipients.                                                                                                                                                                                                                                 | ≥1 day after report, ≥1 day between follow-ups, max 5 (whole days since D-070), goes to all managers                                                                                                                                         | Spam vs responsiveness.                |
| **U-015** | Company deletion grace period (or immediate deletion after confirmation).                                                                                                                                                                                                 | 7 days, cancellable                                                                                                                                                                                                                          | Irreversible data loss vs convenience. |
| **U-016** | Should receipts by employees need manager confirmation? Is partial receiving wanted?                                                                                                                                                                                      | No confirmation; partial receiving allowed                                                                                                                                                                                                   | Stock accuracy vs speed.               |
| **U-017** | Who is notified when a manager changes an arrival estimate?                                                                                                                                                                                                               | The reporter(s) of that request                                                                                                                                                                                                              | Notification volume.                   |

---

## 4. Risks accepted for now

- Single-region Firestore availability.
- No offline support.
- Rules `get()` cost: measured on the emulator, one dependent read per request (D-060); billed counts on `pilotbin-dev` still to confirm.
- Import is not fully transactional across an entire file.
- No real rate limiting until Phase 2 (D-037); private beta only.

---

## 5. Change log

- **2026-12-01 — Prod's alert-email allowlist lifted (owner):** low-stock and "reported low" emails go to every company's managers in production.
- **2026-11-30 — D-214 added; D-013 amended:** search finds the start of any word of an item's name (`nameWords`, 8 indexes, `pnpm backfill-search`); the search field no longer drops letters typed fast.
- **2026-11-29 — D-213 added:** the Pilotbin vs Sortly comparison page.
- **2026-11-28 — D-212 added:** every other page in the launch home's look (same content).
- **2026-11-28 — D-211 added; D-210 amended:** the launch home page from the design canvas, a new header (Industries, Book a call, Log in) and footer.
- **2026-11-27 — D-210 added; D-072 item 3 amended:** a custom field no item has a value for can be deleted (`deleteCustomField`, `FIELD_IN_USE`); the site drops the 50% launch offer and the menu's Log in.
- **2026-11-25 — D-209 added; D-053 amended:** Google Analytics on the site and in the app (production only), on unless the person turns it off (no question); browser events; the Privacy policy draft awaits the owner's approval.
- **2026-11-24 — D-207 added:** industry pages on their own URLs, starting with the hub and print & sign shops.
- **2026-11-25 — D-207 extended:** dental labs, salons & spas, cleaning companies and bakeries pages; Industries in the footer only.
- **2026-11-25 — D-208 added:** Incoming items, a fourth count on the dashboard's Stock card (the items on order), opening Restock's On order tab.
- **2026-11-24 — D-206 added:** a tab switch opens its page inside the running app (no page load, so no sign-in check, new connection or full-screen "Loading…"); the shell reads the entitlement and the bell again for each page opened from the navigation, its menus or the bell.
- **2026-11-24 — D-205 added:** launch; the home page redesign and Start free trial (app sign-up) in place of every waitlist button.
- **2026-11-22 — D-203 added:** the site's Book page asks for a free Zoom call or a GTA visit (learn more, or help importing), with two or three preferred times; `requestBooking` stores it 12 months and emails hello@.
- **2026-11-23 — D-203 amended (home):** under the home video, help choosing a plan and Book a call; the Book page's radio rings are darker and thicker.
- **2026-11-23 — D-114 exception:** no focus ring on the Items search field; a white fill and a darker edge instead.
- **2026-11-23 — D-204 added:** Settings and Members move to the account menu (name and email on top; opens on hover); phones get Tools instead of More, and Catalog moves to the account menu there.
- **2026-11-23 — D-203 amended (cancelling):** cancelling is by email; `site-forms --cancel <request ID>` marks a booking request `cancelled`.
- **2026-11-23 — D-203 amended:** the Book page asks one question at a time, two times instead of two or three, a spinner while sending and a thank-you panel; "What to expect" under the form.
- **2026-11-22 — Plans and the Settings menu (owner):** the Billing page's plan checklist says "Low-stock email and SMS notifications" for Ultra and Premium and "Low-stock email notifications" for Starter (D-202); the Monthly / Yearly toggle says "Save about 2 months" (the amount differs per plan) and each card says its own yearly saving ("Save $96 CAD a year"); on phones the Settings section pills wrap onto more rows instead of scrolling sideways; the site's home plan cards list "Low-stock SMS notifications" for Ultra and Premium. **The site says "planned" nowhere** (owner, same day; replaces D-174 §6's rule that SMS and notifications, and D-178's that every plan limit, say "planned"): plan limits, priority and Zoom support, scanner support, SMS and the privacy page's SMS paragraph are stated plainly. Nor does any feature say "on the roadmap" or "(early access)": the Material costs dashboard (D-195), monthly cost totals and inventory import (D-159) are stated as included, and "Pin key materials to the dashboard" (not built, D-195 v2) is gone. The waitlist's "Get early access" and the Terms' beta section stay (open decisions).
- **2026-11-22 — D-202 added; D-180 §12 and SECURITY §10 amended:** low-stock texts get a company switch (All managers or one or two chosen people, any role), name the item and what's left with no link, one per item per person per company day; Ultra and Premium.
- **2026-11-19 — Next.js 16.4.2 → 16.4.6 (owner; security advisory):** a patch release in the same minor; only `next`, `@next/env` and the SWC binaries change in the lockfile, no code or config change. The build no longer stops on `SecurityFatalError` (which a rerun used to get past). The older `next-16.4.6-upgrade` branch is not used: it also added an undocumented `experimental.agentUpgrade` option. The same day, E2E journeys 2 and 16 follow the 2026-11-18 trial banner (its wording, and that an employee's dashboard now shows it).
- **2026-11-18 — The trial banner for the whole trial (owner; amends D-065's 7 days):** `trialBannerDays` is 30 (the trial's length, the schema's maximum), so the banner under the header shows from the first day of the free trial, to every member, on every company page. It reads "Free trial · Your trial ends Friday 18 Dec · 24 days left." ("Free trial" in the theme's orange, `attention-tint-fg` as on the Billing page's Trial badge: the logo's own orange is 2.6:1 on the banner's grey, too faint for text; the full weekday, the company's time zone; "1 day left" on the last day); managers still get "Choose a plan", but no longer "Contact us to extend: …" while the trial runs (owner, same day; the read-only notice after the trial keeps it for managers). Nothing changes for a company that chose a plan during its trial (no banner; the Billing page says when it starts) or for the read-only notice. The value is live config in `platformConfig/global`: set by the owner in each project, no deploy.
- **2026-11-17 — Stuck "Loading…" on phones (owner; seen on staging and production):** on iOS Safari, Firestore's connection can stay open but dead after the phone locks or the network changes, so reads never answer until a reload. The app now restarts the connection (`disableNetwork` then `enableNetwork`, `apps/web/lib/firebase/connection.ts`) when the page comes back after 30 seconds away and when the browser goes online; a read with no answer after 8 seconds (the item list, every dashboard card, Settings) gets a fresh connection, and after 20 seconds shows its error instead of loading forever. Material costs reads the range and the previous period at once. No forced long polling (still experimental in the SDK).
- **2026-11-17 — Billing page, yearly prices (owner):** as on the pricing site: the month's share big ("$41 CAD/month") and "$492 CAD billed yearly" under it, in green, instead of "/year" and "Save … a year". The saving stays on the Yearly toggle.
- **2026-11-17 — Pricing page (owner; amends D-178's site toggle):** no USD / CAD switch and no "Prices in USD, per company…" note over the plans (the note under the plans keeps prices, CAD and taxes); the plan buttons still send the browser's currency to sign-up (CAD for a Canadian browser language). "Save about 2 months with yearly" sits to the right of the Monthly / Yearly toggle on Home and Pricing, green text and dashed border, no fill, 2px smaller.
- **2026-11-16 — Settings layout (owner):** the "How … runs in Pilotbin" line is gone; the Settings title sits above the side menu, so the sections start level with it.
- **2026-11-16 — Settings, one section at a time (owner; amends D-158's jump links):** the side menu (pills on a phone) shows one section at a time, kept in the address (`#company`, `#stock`, `#employees`, `#notifications`, `#billing`, `#status`; the old `#settings-…` still works); the open one is underlined in orange and marked `aria-current`. Sections stay in memory, so edits survive moving between them; a section with unsaved edits has an orange dot ("…, unsaved changes" for screen readers). Leaving Settings with unsaved edits asks first: the browser's own question on close or reload, "You have unsaved changes in Settings. Leave without saving them?" on a link inside the app. Billing and plan loads only once it's first opened.
- **2026-11-16 — Settings: Billing and plan as a card (owner):** under My notifications, in the side menu and on the page, instead of a button to `/c/billing/` (which stays for Stripe's return addresses and the banners' links). Settings now also loads the plans (`getBillingPlans`) and the subscription.
- **2026-11-16 — D-200 added:** Premium covers up to 3 companies; one company per person otherwise (`maxCompaniesPerUser` 1).
- **2026-11-16 — D-199 added; D-178 amended:** live billing in production: live keys in `pilotbin-prod` only, test keys elsewhere; Stripe Tax on; no refunds; the launch code; the order in RELEASE_RUNBOOK §16.
- **2026-11-16 — D-198 added; D-178 amended:** an ended subscription on a price without our lookup key ends on the stored plan instead of failing; an older subscription's ending is recorded as `old_subscription` and leaves the current one alone.
- **2026-11-16 — D-197 added:** a YouTube video under the home page headline, click to play (privacy-enhanced player; `frame-src` allows `www.youtube-nocookie.com`).
- **2026-11-16 — D-172 amended:** the nightly CI run at 06:37 UTC instead of 07:00 (runs on the hour started 2–3 hours late).
- **2026-11-16 — D-195 amended:** the `sum()` index (58); the first-cost rule; periods (Last 30 days, This month, This year, Last year, Custom) with daily bars and rounded totals.
- **2026-11-15 — D-196 amended:** the webhook also handles the five `subscription_schedule.*` events (a change to an existing schedule sends only those); "Subscriptions: Read" already covers schedules.
- **2026-11-14 — D-196 added:** the Billing page says when a plan change scheduled in the Stripe portal takes effect (`scheduledChange`, read from the subscription schedule).
- **2026-11-14 — D-195 added; D-136 Part B amended:** analytics v1 (the managers' Material costs dashboard; no pins, no item chart, no filters yet); commit 1, the shared schemas and cost maths.
- **2026-11-14 — D-194 added; D-177's prod backup settings amended:** prod's weekly backup kept 28 days (the old weekly deleted); the privacy page says deleted data leaves backups within 28 days; dev differs on purpose.
- **2026-11-14 — D-193 added; D-174 and D-186 amended:** the legal release: the operator is 1000750296 Ontario Incorporated, operating as Pilotbin; `TERMS_VERSION` 2026-11-14.
- **2026-11-14 — D-192 added:** the incident-response procedure adopted (docs/INCIDENT_RESPONSE.md); docs/PRIVACY_REQUESTS.md.
- **2026-11-13 — D-191 added; D-184 amended:** on desktop, Tools is the sidebar's last entry and opens to show the four tools; phones unchanged.
- **2026-11-13 — D-172 amended:** the nightly skips the emulator suite and E2E when the current `main` commit already passed them in a manual or scheduled run.
- **2026-11-13 — D-190 added; D-171 amended:** `ensureProfile` records how each person agreed (`termsAcceptedVia`: sign-up or the accept screen).
- **2026-11-13 — D-189 added; D-177 amended:** the deletion tools run in production for verified requests, `--apply` asking for the project's name first; RELEASE_RUNBOOK §15 (requests, and re-applying deletions after a restore).
- **2026-11-13 — D-188 added:** trial claims get `expiresAt` (3 years after the last trial) and a TTL policy; a backfill for older claims; RELEASE_RUNBOOK §14.
- **2026-11-13 — D-187 added:** the Privacy policy and Terms redrafted from the legal review (phase 2), not released; release prerequisites and the D items in design/legal-update-plan.md Part 4; the incident-response procedure drafted.
- **2026-11-13 — D-186 added; D-174 and RELEASE_RUNBOOK §10.4 amended:** no lawyer until a trigger (design/legal-revisit-with-counsel.md); no PO box, `OPERATOR_ADDRESS` "Ontario, Canada"; the legal name a marked placeholder that production deploys refuse; no marketing email until a real address and consent evidence exist; a street address removed from the docs (still in git history).
- **2026-11-12 — D-185 added:** on a phone (coarse pointer and narrow layout) the scanner starts the camera at once, full width with Close; desktop unchanged.
- **2026-11-12 — D-184 added:** Items on phones: the Filters sheet with a badge and Clear all, the gear "Item tools", Scan beside it; a "Tools" group in the navigation; desktop unchanged.
- **2026-11-12 — D-179 slice 4 built:** the in-app scanner (`/c/scan/`, Scan in the navigation and on Items; Catalog into More on phones), `barcode-detector` with a self-hosted reader, `camera=(self)`.
- **2026-11-12 — D-179 follow-up:** the item page shows the item's QR code; managers print its label from beside it.
- **2026-11-12 — D-183 added:** alert emails to outside recipients planned for after the prod release (cap 5, no reporter name, removal allowed when read-only); not built.
- **2026-11-12 — D-182 added:** alert emails show the item's order link as "Order from <domain>" (https only; no SMS change).
- **2026-11-12 — D-088 follow-up:** tenant isolation runs in 3 parts (memory); CI prints the runner’s memory.
- **2026-11-12 — D-181 added:** required custom fields on edits: a value can’t be removed; items without one aren’t blocked.
- **2026-11-10 — D-177 slice 5 approved and extended:** `createCompany` gets the same account check; the web sign-out is recorded as deliberately not built; RELEASE_RUNBOOK §13 (the Auth viewer grant for production).
- **2026-11-10 — D-177 fix (CI red since slice 3):** `cloud-check-deletion` seeds its movements through `createMovement` instead of writing `stockMovements` directly; D-008's guard unchanged (the note's §11.3, item 29).
- **2026-11-10 — D-177 slice 5 built:** `ensureProfile` won't recreate the profile of a deleted account (one Auth lookup, only when creating); CLOUD_DEV_RUNBOOK §68 (the Auth viewer grant first).
- **2026-11-10 — D-177 slice 4 built; DATABASE_SCHEMA §3.4 amended:** `delete-user` (dry run, `--apply`, `--verify`; `pilotbin-dev` only), the deleted-member placeholders, `cloud-check-deletion`'s user half, CLOUD_DEV_RUNBOOK §67.
- **2026-11-10 — D-177 slice 3 built; SECURITY S-4 and T-4 amended:** `delete-company --apply` (fence, purge, Storage, resume; `pilotbin-dev` only), `cloud-check-deletion` (not run), CLOUD_DEV_RUNBOOK §66.
- **2026-11-10 — D-177 slice 2 built:** `pnpm delete-company` dry run and `--verify` (read-only, `pilotbin-dev` only); CLOUD_DEV_RUNBOOK §65.
- **2026-11-10 — D-177 added; DATABASE_SCHEMA §3.26 amended:** deletion tools approved (operator commands first; Q1–Q4 pending legal review); prod backup settings recorded; slice 1 built: the deletion table, purge phases, tombstone schema and deny-all rule, the two operator audit actions.
- **2026-11-10 — D-176 added:** the marketing site's home page, rebuilt: minimal and graphic first, the words behind Read more, two sections removed, plans yearly by default; the hero's headline says what the product is, the old one behind Read more, and the optional question behind "Add a note (optional)".
- **2026-11-10 — D-172 and D-123 amended:** the `emulators-e2e` job's timeout goes from 50 to 75 minutes; run #151 hit the 50-minute limit at E2E journey 19 of 29.
- **2026-11-09 — D-175 added; D-092's schedule and rotation amended:** integrityCheck runs at 03:15 and 15:15 Toronto time, rotating per run; a fixed heartbeat line (`integrityCheck completed`) for a missed-run alert; drift lines capped at 50 a run; the alerts' setup in RELEASE_RUNBOOK §12.
- **2026-11-09 — D-173 added; ARCHITECTURE §6.6, DATABASE_SCHEMA §3.18 and SECURITY §6.4 amended:** Excel export of items and stock history, managers only, built on request and returned in `exportData`'s answer (nothing stored); 55 functions.
- **2026-11-09 — D-172 added; D-123 amended:** CI runs the fast checks on every push; the emulator suite and E2E run nightly (when `main` changed), on demand, and on pull requests that touch what they test, always after the fast checks pass. Run CI on demand before a release.
- **2026-11-09 — D-171 added:** the Terms and Privacy Policy cover the app; `TERMS_VERSION` in shared; `ensureProfile` records the agreement; a required box at sign-up and a one-time accept screen for everyone else, again after each version change.
- **2026-11-08 — D-170 added:** after the email is verified, the web app waits for an ID token that says so (one forced refresh per account and verification, no loop) before reading anything, and the memberships listener retries once with a newer token. This fixes new accounts on `pilotbin-prod` stuck on "Something went wrong".
- **2026-11-08 — D-169 added; how D-031's config is read amended:** the closed beta: `featureFlags.companyCreation` and the `betaAllowlist` on `createCompany` (`SIGN_UP_CLOSED`), `pnpm beta-access`, the private beta message at onboarding, and a config read that drops unknown fields and non-boolean flags instead of failing every function.
- **2026-11-08 — D-168 added:** the marketing site's generic wording, `/privacy` and `/terms` with their Hosting rewrites, the privacy page matched to the code with "Email from Pilotbin", and the sender block in `site.config.mjs`.
- **2026-11-07 — D-167 added:** RELEASE_RUNBOOK §8, the production release of functions, rules, indexes and the import infrastructure (snapshot, prerequisites, `importChunk`'s invoker, smoke test, rollback); stale counts, the bare `pilotbin` project and the `--project dev` alias fixed in the runbooks.
- **2026-11-06 — D-166 added:** the import commit accepts a New row's starting stock (`set`) under `add` and `ignore`; the job paused by it resumes after the deploy.
- **2026-11-06 — D-165 added; D-156's shapes amended:** the logo's grey and orange blocks get one large curved corner each.
- **2026-11-06 — D-164 added:** both TTL policies (`rateLimits.expiresAt`, `siteContactMessages.deleteAt`) are declared in `firestore.indexes.json`; RELEASE_RUNBOOK §7.0 step 4 corrected, with a TTL check after every indexes deploy.
- **2026-11-05 — D-163 added:** journey 18 waits for the read-only state, then polls the Archive item menu item's `aria-disabled`, instead of reading it once (a CI timing failure on `d8f00b9`).
- **2026-11-05 — D-162 added:** the site-forms cloud check reads rate-limit counters by document ID (no query on an index-exempt field), prints a fix for a refused valid token, and RELEASE_RUNBOOK §7.0 step 5 grants the token-verifier role.
- **2026-11-05 — D-161 added:** `apps/site/scripts/build.mjs --print-entry`; RELEASE_RUNBOOK §7.0 step 1 rewritten (the Hosting site, exact reCAPTCHA hosts, the API key's referrers).
- **2026-11-04 — D-160 added:** the marketing site (`apps/site`, its own Hosting configs), the `joinWaitlist` and `sendContactMessage` callables, the site-forms export script and cloud check; built, not deployed.
- **2026-11-04 — D-159:** an imported row's audit entries take the row's own time, so History shows an item's "added" and its starting stock at the same time.
- **2026-11-04 — D-159 6b review fixes; D-100 amended:** History's stock line shows the old and new quantity (the change stays the row's chip); the import's result counts, wording, pause message, focus rings and Activity line as the owner asked.
- **2026-11-04 — D-159 6b built:** the commit's screens (confirm, progress, Stop, Resume, the result), Activity and History sentences for imports, and the server's `result`, report-download fix and `import.resumed`.
- **2026-11-04 — D-128 amended (layout only):** Items → Restock is as wide as Items (`max-w-5xl`, was `max-w-3xl`), so its content lines up with its parent page, as Import's does (D-159). No reads, writes or words change.
- **2026-11-04 — D-159 added (6a built):** Import slice 6's design approved; Past imports and File → Preview on the web.
- **2026-11-03 — D-153 added; D-133 §7 amended (a running commit can be cancelled):** Import slice 5, the commit through Cloud Tasks on the server.
- **2026-11-03 — D-154 added; D-119 amended:** "Delete item" (an archive) is "Archive item" with archiving's words.
- **2026-11-03 — D-158 fixed:** the Settings card's status line speaks only for the latest save ("Saving…" while it runs; no stale "Saved." while saving or in a conflict); journey 19 looks up the deactivated notice exactly.
- **2026-11-03 — D-158 added; D-068 §5, D-120, D-135 and D-136 amended:** Settings as four cards with a Save bar each, jump links, switches at the row end.
- **2026-11-03 — D-157 added; D-109 amended:** Catalog in the Graphite & tangerine style (header Add button, graphite tabs, one list card, Archive in "⋯" everywhere).
- **2026-11-03 — D-156 added; D-127's logo replaced:** the new five-block logo, with no tile.
- **2026-11-03 — D-155 added (D-149 in PR #4, renumbered at the merge); D-069 and D-117 amended:** Activity in the Graphite & tangerine style with day headings; Home's Recent activity gets them too.
- **2026-11-03 — D-151 approved:** the permanent-deletion design is approved with the owner's eight answers (the note's §15), to be built after Phase 7 slice 5 (D-153).
- **2026-11-03 — D-152 added:** "New supplier…" and "New location…" in the item form for managers, through the Catalog's dialog.
- **2026-11-03 — D-151 proposed:** the design note for permanently deleting an archived item (`docs/design/item-deletion.md`); not approved, nothing built.
- **2026-11-03 — D-150 added:** "Ask to confirm" is "Stock count request" (the button, its sheet and result lines); menus fit their longest label.
- **2026-11-03 — D-149 added; D-019, D-095, D-141 and D-147 amended; the `.firebaserc` alias `staging` removed:** staging is `pilotbin-dev`'s site at `staging.pilotbin.com`; every web change goes there first (RELEASE_RUNBOOK §1); the predeploy check also checks the auth domain, bucket, appEnv, appUrl and support email, and `--live` only compares with the target's own site.
- **2026-11-03 — D-148 added; D-127 amended:** the dashboard's overview card loses its "N things need you" line and its loading text; the counts and To do stay.
- **2026-11-03 — D-147 added; D-141 amended:** production web builds come from `firebase/web-apps.json` through `scripts/build-web.mjs`; the predeploy check also checks the web app ID, API key (by fingerprint) and App Check site key, and can compare with the live site; RELEASE_RUNBOOK added.
- **2026-11-02 — D-146 added:** bug batch 1, screens only: no Decimals on the item forms (the unit decides; a copy takes its unit's precision) and no "No SKU" in the item list.
- **2026-11-02 — D-145 added:** functions deploys ship `functions/.npmrc` (`legacy-peer-deps`), fixing Cloud Build's npm `edgesOut` crash on the first `pilotbin-prod` deploy.
- **2026-11-01 — D-141 added; D-003, D-019 and D-042 amended:** the web app moves from Vercel to Firebase Hosting (hosting config and headers, predeploy build check, `deploy-web.yml` off until the cloud setup).
- **2026-10-30 — D-128 added:** Restock slice 4, the manager and receiving screens (web only).
- **2026-10-29 — D-122 and D-124 committed:** the item page's top card; teal add buttons and Items header icon; the Stock counts as one compact row.
- **2026-10-29 — D-126 added:** Restock slice 3, the report screens (web only).
- **2026-11-02 — D-144 added:** Phase 7 slice 4, the preview and saved mappings on the server (`runPreview`, `downloadImportReport`, `saveImportTemplate`, `deleteImportTemplate`; no rules or index change).
- **2026-11-02 — D-143 added:** Phase 7 slice 3, upload and parse on the server (`createImportJob`, `startParse`, `cancelImport`, the import lock, the Storage and Firestore rules, four rate-limit keys, `cloud-check-imports`).
- **2026-11-02 — journey 9 seeds calendar days; D-142's last mutation survivor closed:** journey 9 seeded "yesterday" as now minus 24 hours and failed on the 25-hour day the clocks went back; it now seeds wall-clock times on the company's calendar days. The XML parser's own DOCTYPE refusal has its own test.
- **2026-11-02 — D-142 added (numbered D-141 in commit bbdcc70, renumbered after merging the hosting D-141):** Phase 7 slice 2, the import readers on yauzl 3.4.0, sax 1.6.1 (not saxes) and papaparse 5.7.0, bundled into `lib/`.
- **2026-11-01 — D-140 added:** Phase 7 slice 1, the import's shared foundations (`packages/shared` only).
- **2026-11-01 — D-139 added:** the item page on a phone puts Details under Restock and Usage last; no line under Unit cost; one focus ring on boxed fields.
- **2026-11-01 — D-136 slice A3 built:** currency and "See item costs" saved by `updateCompanySettings`; the Unit cost field, Duplicate, the Details row, Settings, Activity; journey 24; `cloud-check-items` 30 lines.
- **2026-11-01 — D-136 slice A2 built:** money helpers; `currency` and `seeItemCosts` read, not written; `itemCosts` and `costHistory` with the first switch-reading rule; `unitCost` in createItem/updateItem; `reorderTarget` refused; `cloud-check-items` 29 lines.
- **2026-11-01 — D-138 added:** employees' switchable actions wait for the company's switches; nothing flashes (a D-135 follow-up).
- **2026-11-01 — D-137 added:** the arrival date only; "Reorder up to" off the screens (D-136 A1); restock steps in History, with one new index (53).
- **2026-11-01 — D-136 added; D-131 and D-135's switch 3 wording amended, D-133's import mapping amended:** unit cost, currency and usage analytics approved (Part A before Phase 7 slice 1, Part B after Phase 8).
- **2026-11-01 — D-135 slice 3 built:** the employee screens follow the switches live; FR-INV-07, FR-PUR-04 and PRODUCT_SPEC §2 updated; web only.
- **2026-10-31 — D-135 slice 2 built:** the switches' writer (`updateCompanySettings`, audited), Settings → "What employees can do", Activity; `cloud-check-items` line 25; no rules, indexes or config change.
- **2026-10-31 — D-135 slice 1 built:** employee switches on the server and the shared reader; D-134's server check; no rules, indexes or config change.
- **2026-10-31 — D-134 and D-135 added; D-131 to be replaced by switches with the same defaults:** required custom fields stay manager-only on the server; company-wide employee permission switches (Option B) approved.
- **2026-10-31 — D-133 added; D-009's parser choice amended:** the Phase 7 import design approved, with the owner's answers; the parser dependencies wait for their report and the owner's yes.
- **2026-10-30 — D-132 added; D-079 amended:** the Items page in the Graphite & tangerine style (one toolbar, the sort as a select, one list card with a stock bar).
- **2026-10-30 — D-131 added; D-077 and D-115 amended:** every member sets a new item's stock levels and adds custom fields from the item form.
- **2026-10-30 — D-130 added; D-119's layout amended:** Add item and Edit in the Graphite & tangerine style; the name in a dark card, SKU and Order link in More details, Cancel and Add item pinned at the bottom.
- **2026-10-30 — D-129 added; D-099, D-122 and D-097 amended:** the item page in the Graphite & tangerine style; no order button on the item card, the SKU in Details.
- **2026-10-30 — D-127 added; D-078, D-118 and D-124's colours replaced, D-116 and D-121 amended:** the Graphite & tangerine look, the Block P logo, the phone-first dashboard (merged with the local Restock slice 3 and D-122/D-124 work).
- **2026-10-29 — D-125 added; D-028 amended:** Phase 6 Restock design approved with the owner's answers; slice 1 (server foundations) built.
- **2026-10-18 — D-006 revised (owner-approved):** operation classes changed from `read-only-safe`, `export`, `billing`, `write` to the canonical ARCHITECTURE §7.3 set `read`, `export`, `billing`, `write`, `account`. `read-only-safe` had no definition elsewhere; `account` was used by the operations catalog (§12) but missing here.
- **2026-10-18 — D-030 … D-041 added** from the owner's answers to the Phase 1 planning questions.
- **2026-10-18 — D-042, D-043 added:** company routing in the query string (owner chose Spike B Variant B; FR-AUTH-05 updated); App Check provider.
- **2026-10-19 — D-044, D-045 added:** emulator token-verification gap and runtime guard; Phase 1 task 2 design (wrapper pulled forward, `ensureProfile`, auth routes, dependency release-age rule).
- **2026-10-19 — D-046 added:** Phase 1 task 3 (permission matrix, strict document schemas, collection registry).
- **2026-10-24 — D-095 added:** a development-only App Check debug token for the cloud-dev server on a phone (never in builds; pilotbin-dev only).
- **2026-10-24 — D-094 added:** item photos (every member; JPEG re-encoded in the browser, checked and stripped on the server; tokened URLs on the item; race guard; 7a built).
- **2026-10-23 — D-093 added:** the "please confirm quantity" spec with the owner's answers (not built).
- **2026-10-23 — D-092 added:** the daily integrity check (quantity vs the sum of movements; report-only).
- **2026-10-23 — D-091 added:** correcting a stock change (managers, note required), with History's Correct action.
- **2026-10-23 — D-090 added:** contended item and catalog creates try 10 times.
- **2026-10-23 — D-089 added:** the members demotion race runs 5 rounds (mutation-checked).
- **2026-10-23 — D-088 added:** the emulator suite runs in groups with fresh emulators, after GitHub's runner ran out of memory.
- **2026-10-23 — D-086 and D-087 added; D-025 superseded, D-084 partly replaced:** a note on stock movements (stored on the movement only), and one "Update" button with a single Quantity field.
- **2026-10-23 — D-085 added:** Phase 4c, an item's History (merged audit entries and movements, paging, sentences).
- **2026-10-22 — D-084 added:** Phase 4b, the item page's stock buttons (Used, Add stock, Set counted quantity), their dialogs and messages; the adjustStock attempts pinned by a unit test.
- **2026-10-22 — D-083 added:** Phase 4 design (owner's nine answers and four additions); 4a built: `adjustStock`, the low-stock event in the transaction, the History indexes, the stocktake rate-limit check, the cloud-check stock race, "No category".
- **2026-10-22 — D-082 added:** Catalog changes update the item screens' names copy at once; the copy refreshes when two minutes old; archived entries leave Filter by (bug fix).
- **2026-10-22 — D-081 added:** the Phase 3 cloud rollout order (indexes until all 36 are READY, then rules, functions, the local web app) and the items cloud check.
- **2026-10-22 — D-080 added:** items UI part 6b (add and edit forms, New category, Other units, unit-change confirmation, dialogs in a portal, no-black gap closed).
- **2026-10-22 — D-079 added:** items UI part 6a (Items as the landing page and first nav entry, the list with search, show, filter and sort, one-tap lowest stock, the item page, names once per session, Load more announced, the phone add button clear of the list).
- **2026-10-22 — D-077 added:** employees create items (without stock levels, `STOCK_LEVELS_MANAGERS_ONLY`) and categories; editing, archiving and restoring stay with managers; `unit.added` audit entries.
- **2026-10-22 — D-078 added; D-077 reserved:** the Dusk UI foundation (tokens, shell, icons via lucide-react 1.57.0, contrast and no-black tests); D-077 is kept for the permission change.
- **2026-10-22 — D-076 added:** Phase 3 slice 5 (item list query shapes in one module, 32 derived indexes with a guard test, prefix search and escaping, paging, read-cost budget, no total count).
- **2026-10-22 — D-075 added:** Phase 3 slice 4 (item callables, initial movement and rules for `stockMovements`, active-only `itemCount`, SKU and unit rules, unit-change confirmation, owner's additions).
- **2026-10-22 — D-074 added:** Phase 3 slice 3 (custom-field callables, fixed type, options archived never removed, labels unique, 25 active and 100 in all, the Custom fields tab).
- **2026-10-22 — D-073 added:** Phase 3 slice 2 (reference-data callables, the 500-entry cap, idempotent create, audit metadata by field name only, the Catalog page); the slice 1 name-claim probe removed.
- **2026-10-22 — D-072 added:** Phase 3 decisions (uniqueness reserved by archived entries, active-only `maxItems`, custom-field semantics, photos last without a new dependency, supplier details never in audit metadata); slice 1 built.
- **2026-10-22 — D-071 added:** Phase 2 closeout decisions ("Other" unit matching and the cap, prefix-only search, placeholder plan limits, "employee policy" dropped); D-048, D-049, D-065 and U-009 resolved.
- **2026-10-22 — D-070 updated:** rolled out on `pilotbin-dev` (11 companies migrated); the tolerant read and the migration command removed.
- **2026-10-22 — D-070 added; D-049, D-058, D-067, D-068 amended:** settings simplification (no phone or address, units off the settings page, eight default units, follow-up in days), with the tolerant read and the settings migration.
- **2026-10-21 — D-069 updated:** task 6 built (the Activity page).
- **2026-10-21 — D-069 added:** design for Phase 2 tasks 7 and 6 with the owner's answers; task 7 built (`sweepTrials`, operator scripts, trials cloud check).
- **2026-10-21 — D-068 updated:** slice 4b built (settings page, versions and silent rebase, journey 2 settings part).
- **2026-10-21 — D-068 added:** task 5 UI design with the owner's answers; slice 4a (`/c` shell, members page, invite page, journey 2 invite part) built.
- **2026-10-20 — D-067 added:** members, invites and company settings (Phase 2 slice 3), with the owner's answers and amendments (a)–(e); `revokeInvite` and `removeMember` are `account` class.
- **2026-10-20 — D-066 added; D-037 superseded:** rate limiting (Phase 2 slice 2a): counters, keys, failure handling with the owner's contention amendment, shared per-user budget.
- **2026-10-20 — D-061 to D-065 added:** Phase 2 decisions (plan tiers and member counting, rate limits, invitations, recent sign-in, trial banner and `sweepTrials`; "employee policy" proposed for removal).
- **2026-10-20 — D-045 amended:** `playwright-core` 1.64.0 added for the E2E journeys (supply-chain check recorded).
- **2026-10-20 — D-060 added:** rules `get()` cost measured (Phase 1 task 9, R-06): one dependent read per request; acceptable.
- **2026-10-20 — D-057, D-058, D-059 added; D-037 amended:** one trial per person (keyed claims, `repeatTrialDays`, Phase 8 slot rules), `updateCompany` (company profile), access-mode resolver pulled forward.
- **2026-10-20 — D-056 added:** Phase 1 task 8 (onboarding, `/companies/` switcher, design system option A).
- **2026-10-20 — D-055 added:** fix for `app/no-app` in the cloud (default Admin app initialized by name).
- **2026-10-19 — D-054 added:** unexpected-error logging records allowlisted, scrubbed error fields.
- **2026-10-19 — D-053 added:** cloud-dev web mode, functions region as a shared constant, cloud deploy runbook.
- **2026-10-19 — D-052 added:** rules-coverage CI artifact and gate; Storage deny-all confirmed (task 7).
- **2026-10-19 — D-051 added; D-029 revised:** separate dev and test emulators (ports, project, isolation guards).
- **2026-10-19 — D-050 added:** Firestore rules v1 (task 6); `plans` no longer client-readable (supersedes DATABASE_SCHEMA §3.26/§8); verified email required for every client read.
- **2026-10-19 — D-049 added; D-046 amended:** units become `{ label, precision }`, list cap 50 → 100, owner's 52-unit default list, "Other" unit requirement for Phase 3.
- **2026-10-19 — D-048 added:** Phase 1 task 5 (`createCompany`, config seed script and fixture).
- **2026-10-19 — D-047 added:** Phase 1 task 4 (`withCompanyContext`, audit writer, repository helpers, deploy-proof test probe, tenant-isolation suite).
