# Pilotbin — System Architecture

Status: **Draft v0.1 (2026-10-18) — design only. Nothing here is implemented or tested.**
Related: [PRODUCT_SPEC](PRODUCT_SPEC.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [SECURITY](SECURITY.md) · [DECISIONS](DECISIONS.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md)

Decision references look like `D-00x`; open questions `U-0xx`; risks `R-xx` (see §11).

---

## 1. Goals and constraints

- Multi-tenant SaaS; **company isolation is the top invariant**.
- Stack (required): Next.js App Router · TypeScript strict · Tailwind · Firebase Auth · Firestore · Cloud Functions · Firebase Storage · Firebase Hosting (D-141; replaced Vercel) · GitHub · (later) Capacitor, Stripe Billing, notification providers.
- Small team + AI-assisted development → **few moving parts**, strong conventions, shared validation, test-first for business rules.
- Launch as responsive web; keep a clean path to Capacitor (D-010).

## 2. Architecture principles

1. **One write path.** Business data is written only by trusted Cloud Functions (D-002). Clients read with Firestore under rules.
2. **Rules are the second lock, not the first.** Functions authorize explicitly; rules independently deny cross-tenant and write access.
3. **Server decides entitlement.** No client flag is trusted (D-006).
4. **Pure rules in `packages/shared`.** Entitlement, low-stock, quantity math, role permissions, import row validation are pure, side-effect-free, heavily unit-tested.
5. **Idempotent, atomic, auditable** stock changes (D-007, D-008).
6. **No secrets in the browser or on the web host** beyond public Firebase web config (D-003). The web host serves static files only (D-141).
7. **Boring technology.** No microservices; no extra frameworks without a recorded decision.

## 3. System context

```mermaid
flowchart LR
  subgraph Client["Browser / future Capacitor shell"]
    UI["Next.js UI (client-rendered app area)"]
    FBSDK["Firebase JS SDK<br/>Auth + Firestore reads + Storage upload"]
  end

  subgraph GCP["Firebase / Google Cloud (northamerica-northeast2)"]
    WEB["Firebase Hosting<br/>(static export: app + marketing pages)"]
    AUTH["Firebase Authentication"]
    FS[("Cloud Firestore<br/>+ Security Rules")]
    ST[("Cloud Storage<br/>+ Storage Rules")]
    CF["Cloud Functions 2nd gen<br/>callables • triggers • scheduler • tasks • webhooks"]
    SM["Secret Manager"]
    CT["Cloud Tasks"]
  end

  subgraph Ext["External (later phases)"]
    STRIPE["Stripe Billing"]
    EMAIL["Email provider"]
    PUSH["FCM / APNs"]
    SMS["SMS provider"]
  end

  UI --> WEB
  UI --> FBSDK
  FBSDK -- "sign-in / ID token" --> AUTH
  FBSDK -- "reads (rules-checked)" --> FS
  FBSDK -- "uploads to staging paths (rules-checked)" --> ST
  FBSDK -- "HTTPS callables (ID token + App Check)" --> CF
  CF -- "Admin SDK writes / transactions" --> FS
  CF --> ST
  CF --> SM
  CF --> CT
  CT --> CF
  STRIPE -- "signed webhooks" --> CF
  CF --> EMAIL
  CF --> PUSH
  CF --> SMS
```

## 4. Components

| Component | Responsibility | Notes |
|---|---|---|
| **`apps/web` (Next.js)** | UI, routing, forms, client-side validation (shared Zod), Firestore read hooks, callable client wrappers. | Authenticated area is client-rendered and static-export compatible (D-010). Marketing/pricing may be SSG. No Admin SDK. |
| **Firebase Auth** | Identities (email/password, Google), ID tokens, email verification, password reset. | No custom claims for roles or admin (D-004, D-024); tenant roles live in membership docs. |
| **Firestore** | System of record. Company-scoped subcollections (D-005). | Rules deny business writes. |
| **Cloud Functions (`functions/`)** | Trusted operations (callables; the low-stock event is written in the stock transaction, D-083), Firestore triggers (notification fan-out), scheduler (trial expiry sweeps, reminders, export cleanup; integrity checks at 03:15 and 15:15 Toronto time with a heartbeat line and capped drift lines, D-175), Cloud Tasks handlers (import commit, export build), HTTPS webhooks (Stripe, later). | Node 22 runtime; TypeScript bundled with shared package (D-001). Single codebase, grouped by feature. |
| **Cloud Storage** | Item photos, import source files, error reports, exports. | All private; signed URLs / authorized reads only. Lifecycle rules delete staging/expired files. |
| **Secret Manager** | Stripe keys, webhook secrets, email/SMS provider keys. | Bound to specific functions only. |
| **Cloud Tasks** | Reliable, rate-limited, retryable chunk processing (import commit, exports). | Avoids the 9-minute event-function limit and enables checkpointed retries. |
| **`packages/shared`** | Zod schemas, TypeScript types, permission matrix, entitlement resolver, quantity math, low-stock logic, import row rules, error codes. | No Firebase imports (pure) so web, functions, and tests share it. |
| **Firebase Emulator Suite** | Local Auth/Firestore/Functions/Storage for dev + integration tests. | Requires Java (21 detected in the dev sandbox). |

## 5. Trust boundaries

```mermaid
flowchart TB
  A["Untrusted: browser, mobile shell, any client code, any uploaded file"] -->|"ID token + validated input"| B["Boundary 1: Cloud Functions callable gate<br/>authn → membership/role → entitlement → schema validation → rate limit"]
  A -->|"Firestore read"| R["Boundary 2: Security Rules<br/>membership-scoped reads only; writes denied"]
  A -->|"Storage upload"| SR["Boundary 3: Storage Rules<br/>member + size + type + path; staging only"]
  B --> C["Trusted: Admin SDK access to Firestore/Storage (bypasses rules)"]
  D["Semi-trusted: Stripe/email/SMS webhooks"] -->|"signature verification + idempotency"| C
  E["Operator (owner): IAM-authenticated admin scripts"] -->|"Admin SDK, audited; no inventory reads"| C
```

Key consequences:
- **Cloud Functions bypass Security Rules**, so every function must independently enforce company scoping. A shared `withCompanyContext` wrapper (Phase 1) is mandatory for any operation that touches tenant data; code review forbids raw `companies/{id}` access from untrusted input outside it.
- Client-supplied `companyId` is just a *claim* to be verified against `members/{uid}`.
- Uploaded files are untrusted until validated server-side.

## 6. Key flows

### 6.1 Sign-up, onboarding, company creation
1. Client signs up with Firebase Auth; verifies email (Firebase default action page, D-041); calls `ensureProfile` after each sign-in (D-033).
2. Client calls `createCompany({name, timezone, requestId})`; the user types only the name, the timezone comes from the browser (D-035).
3. Function (transaction): company ID = hash of `uid|requestId` (existing ⇒ return it, D-034); the caller's active memberships (a query on their mirrors): all employee ⇒ `PERMISSION_DENIED`, nothing written (D-106); ensure `users/{uid}`; check `companiesCreatedCount < platformConfig.maxCompaniesPerUser`; read and record the caller's trial claims (keyed hashes of the normalized email and the uid; a repeat trial gets `repeatTrialDays`, D-057); create `companies/{cid}`, `members/{uid}` (role `manager`), `users/{uid}/memberships/{cid}`, `billing/subscription` (`trialing`, `trialStartedAt=now`, `trialEndsAt=now+trialDays×24 h`, D-036), default units from `platformConfig`, audit entry.
4. Client navigates to `/c/dashboard/?company=<cid>` (the company is in the query string, built only by `companyHref`, D-042). The client keeps the same `requestId` for retries, also across a reload, so a retry returns the existing company instead of creating a second one (D-056).

### 6.2 Stock adjustment (the core flow)

```mermaid
sequenceDiagram
  participant U as User (browser)
  participant F as adjustStock callable
  participant E as Entitlement resolver
  participant D as Firestore (transaction)
  U->>F: {companyId, itemId, mode, value, requestId}
  F->>F: verify ID token, App Check, rate limit, Zod validate
  F->>D: read members/{uid}
  F->>E: resolve(company, subscription, plan, now)
  E-->>F: accessMode (needs "full")
  F->>D: begin transaction
  D-->>F: item (qty, precision, min, version)
  F->>F: compute newQty, negative-stock check, lowStock
  F->>D: read stockMovements/{(uid, requestId)-derived id}: exists → return it, write nothing
  F->>D: write item(quantity, lowStock, updatedAt; version unchanged, D-083)
  F->>D: create the movement
  F->>D: if lowStock flipped false→true: create events/lowstock_{itemId}_{movementId}
  D-->>F: commit
  F-->>U: {movementId, applied, newQuantity, quantity, lowStock}
```

Concurrency: Firestore transactions re-run on contention; item and movement commit atomically; `requestId` makes retries safe; `set` mode computes the delta *inside* the transaction and optionally compares `expectedQuantity` for stale-screen warnings.

### 6.3 Excel/CSV import

States of `importJobs/{id}.status`: `uploaded → parsing → needs_mapping → validating → preview_ready → committing → completed | completed_with_errors | failed | cancelled | expired`, and `paused` (a commit stopped cleanly: read-only, the committer's role, or retries used up; any manager resumes it, D-133). One active import per company (`meta/importLock`); an open job with no activity for 24 hours expires and frees it. Design: `docs/design/phase-7-import.md`; built so far: slices 1–5 (D-140, D-142, D-143, D-144, D-153).

1. **Upload (built, D-143):** a manager calls `createImportJob({companyId, requestId, fileName, sizeBytes, kind})` → the function checks role, entitlement, the hourly limit and the lock, and in one transaction creates the job, a pre-authorized **upload intent** (SECURITY §6.2) and the lock, returning the Storage path; the client uploads (Storage rules verify the intent: a manager, the same user, unused, unexpired, path `importFiles/{cid}/{jobId}/source`, the kind's content type, ≤ the plan's cap, never above 5 MB).
2. **Parse (server, built, D-143):** `startParse` runs **in a callable, not a task** (1 GiB, 120 s; within the caps it finishes in seconds and the manager is waiting on that screen). It uses up the intent, then verifies the file by its bytes, inspects the ZIP container before inflating (entries, total, ratio, macros, external links, `.xls` OLE), and reads it with our own xlsx reader and papaparse (D-142) using **cached cell values only (formulas are never evaluated)**, within row and column caps and a 60 s budget. It stores the sheet list on the job and each of the first 10 sheets' first 20 rows in `rows/sheet_{nnnn}`, with the detected header row; or marks the job `failed` with the refusal's code.
3. **Mapping:** client displays worksheet selector, header row, suggested mapping (heuristics over header text/synonyms, learned from saved templates); manager corrects; optional "save as template". Options: match key (SKU → normalized name), quantity mode (`set` default / `add` / `ignore`), locale for decimals, behavior for unknown categories/suppliers/locations (create / leave empty / error).
4. **Validate/preview (server, built, D-144):** `runPreview` (a callable, 1 GiB, 120 s) reads the chosen sheet again, normalizes each row with the shared row reader and classifies it (New, Updated, No change, Problem): duplicates within the file make every copy a Problem; matches by SKU, then by name; blank cells keep what's there; units never change. Per-field diffs and what each row would write go into `rows` documents grouped by outcome (≤ 50 rows and < 700 KB each, ≤ 5,000 rows), with each matched item's `version` and `quantity` captured (`baseVersion`, `baseQuantity`). Nothing is written to items. The problem report CSV (neutralized, ≤ 2 MB) is stored privately and returned by `downloadImportReport`. Saved mappings (`importTemplates`, ≤ 20) are saved and deleted by callables and listed through the rules. Preview paged in the UI by outcome.
5. **Commit (server, built, D-153):** manager confirms (with a plain-language summary, e.g. "Quantities will be **replaced** for 120 items"; no quantity mode is preselected, D-133). `commitImport` (the preview under 24 hours old, room in the plan now) takes the job to `committing`, writes `import.started`, and enqueues the first **`importChunk`** task: a Cloud Tasks function, private (only its queue invokes it), 5 attempts with backoff, at most 10 at once and 5 a second, 300 s, 1 GiB. Tasks run one after another (each enqueues the next under a fixed name `imp-{jobId}-{round}-{n}`). First the preview's **new references**, 100 per transaction; then up to 4 row documents a task, **each row document of 50 rows one transaction** (the access re-check, then per row: a new item, its ID from the job and row; or an update, re-reading the item: a new `version`, archived, or with `set` a changed quantity → "Changed meanwhile", never overwritten; only the fields in the write change, so blank cells keep what's there; the quantity by the stock rules as one movement `imp_{jobId}_{rowNo}`, usage zeros; a cost through the cost path, or left as it was when its history is full; `item.imported` per item). Each document marks itself `committed` with its rows' results and moves the job's `progress` in the same transaction, so a retried task writes nothing twice. A refused re-check (read-only, the committer removed or demoted) or a last failed attempt **pauses** the job; any manager resumes it (`resumeImport`) from the checkpoint, as a new round. A running commit can be **cancelled** (owner, D-153): the next document stops, what is written stays.
6. **Complete (built, D-153):** usage updated once per document; the last task ends the job (`completed`, or `completed_with_errors` when anything was changed meanwhile, not imported or a problem at the preview), frees the lock, writes `import.completed` (audit) and **one** `import.completed` event listing up to 20 items it left low or out (no per-item low-stock events), then the final problem report with the commit's own outcomes. The source ages out by the bucket lifecycle (30 days; history keeps the job).
7. **No rollback in MVP** (partial state is visible and reported). Post-MVP: "undo import" via compensating movements.

External AI is never required; the later AI mode only *proposes* a mapping that the user must confirm.

### 6.4 Low-stock reports, ordering, and receiving

A user's **report** is a `purchaseRequests` document (D-026). Statuses and transitions:

```mermaid
stateDiagram-v2
  [*] --> pending: reportLowStock (any member)
  pending --> pending: sendFollowUp (reporter, throttled)
  pending --> ordered: markOrdered (manager, arrival estimate required)
  pending --> rejected: rejectPurchaseRequest (manager, note)
  pending --> cancelled: cancelPurchaseRequest (reporter or manager)
  ordered --> ordered: updateExpectedArrival (manager)
  ordered --> ordered: receiveItem partial (any member)
  ordered --> received: receiveItem complete (any member)
  ordered --> cancelled: cancelPurchaseRequest (manager)
  received --> [*]
  rejected --> [*]
  cancelled --> [*]
```

Item visibility: each transition runs in a transaction that also updates the item's denormalized `procurement` field (`none` / `reported` / `ordered` + `expectedArrivalAt`), so **every member sees "Ordered" and the arrival estimate** on the item list, item detail, and dashboard without extra reads. A server guard (`uniq/openreq_{itemId}`) allows one open request per item; a second report is refused with a pointer to the existing one. "Overdue" is derived (`ordered` and estimate in the past) and a scheduled job emits one `order.overdue` event.

- **`reportLowStock`:** creates the request (`pending`), sets `procurement.state='reported'`, emits `request.created` (notifies managers).
- **`sendFollowUp`:** any active member (D-125; the limits are shared by the report), while `pending`; the server checks `now ≥ createdAt + minDaysBeforeFirst days` and `now ≥ lastFollowUpAt + minDaysBetween days` and `followUpCount < maxPerRequest` (whole days, D-070); increments the counter, appends history, emits `request.follow_up` with a deterministic ID (`followup_{requestId}_{n}`) → fixed-text in-app notification to **all managers**.
- **`markOrdered`:** manager selects one or more pending requests, supplies the **arrival estimate** (required), optional supplier/ordered quantity; creates an order grouping when several are selected; sets requests `ordered` and item `procurement.state='ordered'` with the estimate; emits `request.ordered` (reporters notified).
- **`updateExpectedArrival`:** manager edits the estimate; history entry; reporters notified (`request.eta_changed`).
- **`receiveItem`:** **any member**; one transaction increases the item quantity (movement `source: delivery`, `refId: requestId`, idempotent `requestId`), adds to `receivedQuantity`, and, when the user marks the order complete, sets `received` and clears `procurement`; otherwise the request stays `ordered` and the item shows quantity received so far. Normal `adjustStock` remains available; when a member increases the quantity of an Ordered item the UI offers "Mark order as received".
- **Reject/cancel:** keep request and history, clear item `procurement`.

All steps require entitlement class `write`; read-only companies cannot report, order, follow up, or receive.


### 6.5 Entitlement and trial lifecycle (see §7)
Scheduler `sweepTrials` (hourly, :05 UTC): trials with `trialEndsAt <= now` → `trial_expired`, update display hint, one `system` audit entry, emit a `trial.expired` event (D-069). Daily reminders at T-7/T-3/T-1 days are deferred to the notifications phase (D-069); the in-app banner covers them until then.

### 6.6 Export
**Built as D-173 (amends the plan below it):** `exportData({ companyId, requestId, history: 'none'|'30d'|'3m'|'12m'|'all', includeArchived })` → the wrapper checks the role (manager, `export_data`) and the class `export` (full, read-only and blocked) → a period over 70,000 stock changes is refused from one `count()` → `exportsPerHourPerUser` → items, costs, fields, references and the period's movements are read in pages → our own xlsx writer builds the workbook in memory (formula-safe: inline strings, quote prefix) → over 10 MB is refused → access is re-checked and `export.created` audited in one transaction → the file returns in the answer (base64) and the browser saves it. **Nothing is stored**: no Storage path, signed URL, lifecycle rule or cleanup. CSV and the other lists are not built.

*Superseded plan:* `requestExport({scope, format})` → enqueue → CSV/XLSX to private Storage → a short-lived signed URL per request; files auto-expire (7 days).

### 6.7 Membership
`inviteMember` creates `invites/{inviteId}` with a random token (only a **hash** stored) and sends email later (MVP can show a copyable link). `acceptInvite({companyId, inviteId, token})` verifies the signed-in, email-verified user matches the invited email, creates `members/{uid}` + `users/{uid}/memberships/{cid}` atomically, marks invite used. `updateMemberRole`/`removeMember` enforce last-manager protection. Built as D-067: the token is in the link's fragment, every unusable invite gets the same `INVITE_INVALID`, and `meta/usage` counts pending invites against `maxMembers`.

## 7. Subscription & entitlement architecture

### 7.1 Data
- `companies/{cid}`: `accessMode` display hint, `planId`.
- `companies/{cid}/billing/subscription` (server-write only): `status`, `trialStartedAt`, `trialEndsAt`, `currentPeriodStart/End`, `cancelAtPeriodEnd`, `canceledAt`, `graceEndsAt`, `provider`, `providerCustomerId`, `providerSubscriptionId`, `lastPaymentFailureAt`, `limitOverrides`.
- `plans/{planId}`, `platformConfig/global` (D-016).
- `billingEvents/{eventId}` (later) for webhook idempotency.

### 7.2 Resolver (pure function in `packages/shared`)

Implemented as `resolveAccessMode` and enforced by the callable wrapper for every company-scoped operation since D-059 (pulled forward from Phase 2); write services re-check it inside their transaction.

| Stored status | Condition | Access mode |
|---|---|---|
| `trialing` | `now < trialEndsAt` | `full` |
| `trialing` | `now ≥ trialEndsAt` (scheduler lag) | `read_only` |
| `trial_expired` | — | `read_only` |
| `active` | `now < currentPeriodEnd + webhookTolerance` (default 72 h) | `full` |
| `active` | beyond tolerance with no renewal event | `read_only` (and flagged for ops) |
| `past_due` | `now < graceEndsAt` | `full` (+ banner) |
| `past_due` | `now ≥ graceEndsAt` | `read_only` |
| `canceled` | `now < currentPeriodEnd` | `full` |
| `canceled` | otherwise | `read_only` |
| `suspended` | — | `blocked` |

**The company's own status (D-120)**, applied by `resolveCompanyAccess`, which every check uses: an operator suspension still wins (`blocked`); a company `deletion_pending` is `blocked` (Phase 8 may refine); a `deactivated` company is `read_only` whatever the table above says. A read-only result also says why (`readOnlyReason`: `deactivated`, `trial` or `billing`), so the UI names the cause.

### 7.3 Operation classes and enforcement

| Class | Examples | `full` | `read_only` | `blocked` |
|---|---|:--:|:--:|:--:|
| `read` | (Firestore reads under rules) | ✅ | ✅ | ❌ (UI shows blocked screen; rules may also check hint — optional) |
| `export` | `requestExport`, download | ✅ | ✅ | ✅ manager only (U-006) |
| `billing` | create checkout/portal session, get entitlement | ✅ | ✅ | ❌ |
| `write` | adjust stock, items, imports, requests, orders, invites, settings | ✅ | ❌ | ❌ |
| `account` | leave company (managers, D-102), profile, delete own account | ✅ | ✅ | ✅ |
| `lifecycle` | deactivate and reactivate the company (D-120) | ✅ | ✅ | ❌ |

**Employee switches (D-135):** five capabilities (`create_items`, `edit_item_details`, `configure_stock_levels`, `create_custom_fields`, `receive_items`) are an employee's only while the company's switch (`settings.employees`, defaults in `EMPLOYEE_SWITCH_DEFAULTS`) is on; managers always hold them. The membership check passes an employee provisionally; the entitlement step, which already reads the company document, decides the switch (`resolveCapability`) before the access mode, so a switch that is off is the same `PERMISSION_DENIED` as any role denial, at no extra read. Write services re-check membership, switch and access mode together in their transaction (`reverifyAccessInTransaction`). `account` operations never hold a switchable capability. **Screens** reflect the same answer with `canDo` (`apps/web/features/company/employee-access.ts`) over the live switches on the company-document listener: until they load (or if the company can't be read), an employee gets no switchable action and no "off" line, and a manager never waits (D-138); an action a switch turns off is hidden from employees (shown off with the reason in a read-only company), and a save refused because the switch went off meanwhile says so. **The sixth switch, "See item costs" (D-136), is a view switch:** no capability, no callable check; the `itemCosts` rule reads it (SECURITY §3.3), and screens follow it with `canSeeCosts` (a manager always; an employee only once the switches have loaded and it is on). The item page's cost listener (`useItemCost`) runs only then, stops when it goes off, and treats a refused read as nothing to show.

Every trusted function declares its class; the wrapper resolves entitlement from Firestore (never from request data) and returns `failed-precondition` with a machine-readable code (`ENTITLEMENT_READ_ONLY`, `PLAN_LIMIT_EXCEEDED`, …). Plan limits (`maxItems`, `maxMembers`, `maxImportRows`, `maxStorageMb`) are checked in the same operation using transactional usage counters.

### 7.4 Future Stripe flow (not built now)
`createCheckoutSession` / `createPortalSession` callables (billing class, manager role) → Stripe-hosted pages → Stripe sends webhooks to `stripeWebhook` HTTPS function → verify signature with the signing secret from Secret Manager → write `billingEvents/{event.id}` (create-if-absent = idempotency) → map event → update `billing/subscription` (+ `graceEndsAt` on payment failure) → update `accessMode` hint → audit. Clients can never write billing fields (rules + no callable accepts them).

## 8. Notification architecture (post-MVP delivery, MVP data model)

```mermaid
flowchart LR
  S["Domain action (stock change, request decided, trial ending…)"] --> EV["events/{eventId}<br/>deterministic ID, dedupe key"]
  EV --> DISP["dispatcher function"]
  PREF["notificationPreferences<br/>(user × company × alert type × channel)"] --> DISP
  DISP --> N["notifications/{id} (in-app, per recipient)"]
  DISP --> DEL["deliveries/{id} per channel<br/>status • attempts • nextRetryAt • error"]
  DEL --> CH["channel adapters (server only)<br/>email • FCM/APNs • SMS"]
  TOK["users/{uid}/devices<br/>push tokens"] --> CH
```

- **Event IDs** like `lowstock:{itemId}:{movementId}` make triggers safe to retry; `dedupeKey` + `dedupeWindow` stops repeated low-stock alerts while an item stays low.
- **Retry policy:** exponential backoff (e.g. 1 m, 5 m, 30 m, 2 h; max 5) then `failed`; permanent errors (invalid token) disable the device token.
- **Bulk operations** (imports) suppress per-item events and emit a summary event.
- **Preferences:** managers set company defaults; each user may refine. Schema exists in MVP; only `in_app` is delivered.
- Provider credentials live in Secret Manager; browser code can only read its own notifications and mark them read.

## 9. Deployment model

| Layer | Target | Notes |
|---|---|---|
| Web UI | **Firebase Hosting** in each environment's project, serving the static export `apps/web/out` (D-141): staging is `pilotbin-dev`'s site at `staging.pilotbin.com`, production `pilotbin-prod`'s at `app.pilotbin.com` (D-149) | Built only by `scripts/build-web.mjs` and released staging first ([RELEASE_RUNBOOK](RELEASE_RUNBOOK.md), D-147, D-149). `.github/workflows/deploy-web.yml` (off): a preview channel per PR on **staging**, `main` to staging, production by a reviewed manual run from `main`. Headers and caching in `firebase.json`; a predeploy check refuses a build made for another project. |
| Functions, Firestore rules/indexes, Storage rules | **Firebase** via `firebase deploy` from CI | Only CI with Workload Identity Federation deploys prod (no long-lived keys). |
| Environments | local emulators → `dev` → `staging` → `prod` (D-019) | Separate Firebase projects, except that staging is `pilotbin-dev`'s Hosting site with dev's data (D-149); Stripe test/live (later); public web config in `firebase/web-apps.json` (D-147). |
| Region | `northamerica-northeast2` for Firestore, Storage, Functions (D-011, U-001) | Verify per-product availability at project creation. |
| CI (GitHub Actions) | lint, typecheck, unit tests, rules tests (emulator), functions integration tests, build, Playwright smoke (staging) | Gates merge to `main`. |
| Observability | Cloud Logging/Error Reporting, structured logs, uptime check on a health callable, Firebase budget alerts | No PII or secrets in logs. |
| Abuse controls | Firebase **App Check** on callables/Firestore/Storage (reCAPTCHA Enterprise/Turnstile for web), per-uid/per-company rate limiting in the callable wrapper | Phase 1 introduces wrapper; App Check enforced before beta. |

Release strategy: trunk-based, feature flags in `platformConfig/global` for risky features (imports, billing), rules/indexes deployed **before** functions/UI that need them; indexes are additive.

## 10. Capacitor readiness constraints (D-010)

Rules for the authenticated app area from day one:
1. No Server Actions, route handlers, or middleware for auth in app routes.
2. Auth state via Firebase client SDK; deep links use `/c/<page>/?company={companyId}`, built only by `companyHref()` (D-042). Every build is a static export.
3. No reliance on cookies for sessions; use persistent Firebase Auth (IndexedDB) — check behavior in WKWebView during the Capacitor phase.
4. Images through plain `<img>`/signed URLs, not the Next image optimizer.
5. Feature-detect native plugins behind a small `platform` adapter (`isNative()`), never import Capacitor plugins unconditionally.
6. CSP and Firebase auth domains/redirects must work in a custom scheme (`capacitor://localhost`); Google sign-in on native needs the native plugin flow (post-MVP).

Phase 0 verifies `next build` with `output: 'export'` for the app subtree.

## 11. Risk register

| ID | Risk | Severity | Mitigation |
|---|---|---|---|
| R-01 | Cross-tenant data exposure through a rules or function bug | **Critical** | Path-scoped tenancy (D-005); `withCompanyContext`; deny-by-default rules; mandatory rules unit tests incl. negative cross-tenant cases; code-review checklist; periodic automated tenant-isolation test suite |
| R-02 | Lost updates / quantity–movement drift | High | Transactions, idempotency keys, deterministic movement IDs, integrity-check job, concurrency tests |
| R-03 | Next.js App Router vs Capacitor packaging conflict | High | D-010 constraints + Phase 0 spike; decision U-003 |
| R-04 | Functions deployment from a pnpm monorepo breaks | Medium | Bundle with tsup; spike in Phase 0; CI deploy dry-run |
| R-05 | Malicious/oversized spreadsheets; zip bombs; formula injection; long-running parse | High | Size/row/column caps, ZIP pre-inspection, no formula evaluation, timeouts, Cloud Tasks chunks, export sanitization, private storage |
| R-06 | Rules `get()` read cost/latency on every request | Medium → Low | Measured on the emulator (D-060): one dependent read per request, once per query regardless of results; guarded by `rules-get-cost.test.ts`. Since D-111, a confirm request's items also read their request: one more per query, measured by the same test. Billed counts and latency to confirm on `pilotbin-dev`; a membership claim cache stays possible later |
| R-07 | Entitlement bypass or stale state (scheduler/webhook lag) | High | Resolver uses timestamps; wrapper on all writes; contract tests per operation class; display hint never authoritative |
| R-08 | Firestore limits/hot spots (500-write batches, 1 write/sec/doc, 1 MiB docs, index fan-out) | Medium | No counters on hot docs (dashboard uses `count()` aggregation); usage counters updated per chunk; bounded arrays; index review |
| R-09 | Notification spam/duplicates | Medium | Event IDs, dedupe keys, import summary event, per-channel rate limits |
| R-10 | Cold start latency on write callables | Medium | Same-region deployment, small bundles, optional `minInstances` for hot paths when justified by metrics |
| R-11 | Vendor lock-in to Firebase | Low–Med | Accept; keep domain logic in `shared`, data-access behind repository modules, export always available |
| R-12 | Legal/privacy: residency, DSR/erasure requests, manager-initiated deletion | Medium | U-005 before public launch; retention resolved (kept indefinitely, manager can delete); snapshots keep history without PII dependence |
| R-13 | Search limitations (the start of a word only, D-214; nothing inside a word) | Low | D-013, D-214; revisit with real feedback |
| R-14 | Read-cost blowups from broad realtime listeners | Medium | Paginate, listener discipline, limit listener scope, query budgets in test strategy |
| R-15 | Owner/operator account compromise | High | MFA on Google accounts, least-privilege IAM, short-lived credentials/WIF, operator scripts dry-run by default and audited; no in-product admin path |
| R-16 | Public launch without billing (customers stranded at expiry) | High (business) | U-002; manual trial extension; billing phase gate |

## 12. Trusted operations catalog (initial)

Class = entitlement class (§7.3). Role = minimum company role.

| Operation (callable) | Class | Role | Notes |
|---|---|---|---|
| `ensureProfile` | account | any signed-in user | idempotent; creates/refreshes `users/{uid}` (D-033) |
| `createCompany` | account | verified user with no active membership, or a manager somewhere (D-106) | creates trial; deterministic ID; per-user cap (D-034); employee-only callers `PERMISSION_DENIED` |
| `inviteMember` / `revokeInvite` | write / account (D-067) | manager | plan limit `maxMembers` (pending invites count); revoking only reduces access, so it works in every mode |
| `acceptInvite` | account | invited user | email must match; refused unless the company is active |
| `deactivateCompany` / `reactivateCompany` | lifecycle (D-120) | manager (`deactivate_company`) | idempotent by state; mirrors, audit and event in one transaction; refused while suspended |
| `updateMemberRole` / `removeMember` / `leaveCompany` | write / account (D-067) / account | manager / manager / manager, self (D-102) | last-manager rule; recent sign-in for role changes and removal (D-064) |
| `updateCompanySettings` | write | manager | audited; includes what employees can do (`employees`, D-135: all six switches stored on every save that changes one, a missing `seeItemCosts` from an older web keeping what is in force, D-136; one flat audit key per changed switch, `employees_<key>`) and the currency (`currency`, D-136: a relabel, never a conversion; audited `currencyFrom`/`currencyTo`, codes only) |
| `createItem` / `updateItem` / `archiveItem` / `restoreItem` | write | managers; employees create while "Add items" is on and set stock levels while "Set low-stock levels" is on (both on by default), and edit details (never the unit or decimals) while "Edit item details" is on (off by default) (D-077, D-131, D-135); archive and restore: managers only; `unitCost` on create and update: managers only, whatever the switches (`PERMISSION_DENIED`, D-136) | SKU uniqueness, plan limits (`itemCount`, active only); initial movement; "Other" units; unit change confirmed after recorded stock (D-075); `unitCost` (minor units; `null` clears on update) writes `itemCosts/{id}` and a `costHistory` entry in the item's transaction, audited `item.cost_changed` without the amount, ≤ 500 changes (`COST_HISTORY_FULL`); `reorderTarget` refused (`INVALID_INPUT`, D-136) |
| `createUploadIntent` | write | any member, item photos (D-094); manager, imports (later) | pre-authorizes one bounded upload of two files, photo and thumbnail (SECURITY §6.2); per-user hourly limit |
| `attachItemPhoto` | write | any member, their own upload (D-094) | checks and strips the staged JPEGs, stores them with download tokens, sets the item's photo (no `version` bump); deletes replaced files after the commit |
| `removeItemPhoto` | write | any member (D-094) | clears the item's photo and deletes both files |
| `createReferenceEntry` / `updateReferenceEntry` / `archiveReferenceEntry` / `restoreReferenceEntry` | write | any member for a new category (D-077); manager otherwise | one set for categories, suppliers and locations (`kind`); name uniqueness via guards; idempotent create; at most 500 per kind (D-072, D-073) |
| `createCustomField` / `updateCustomField` / `archiveCustomField` / `restoreCustomField` / `deleteCustomField` | write | create: managers, and employees while "Add custom fields" is on (on by default), never a required field (D-131, D-134, D-135); update, archive, restore, delete: managers | type fixed; options archived, never removed; 25 active, 100 in all; never writes items (D-072, D-074); delete only while no item has a value (`FIELD_IN_USE`, D-210) |
| `adjustStock` | write | any member | delta or set; optional note on the movement only (D-086) |
| `correctMovement` | write | manager | creates compensating movement |
| `sendConfirmRequest` / `cancelConfirmRequest` | write / write | manager (`request_confirmations`) | "please confirm quantity" (D-093, D-109): at most 200 items and 20 open requests; one open request per item; never touch an item's `updatedAt` or `version`. Answers come through `adjustStock`; archiving takes an item out |
| `reportLowStock` | write | any member | creates request; item `procurement=reported`; one open request per item |
| `sendFollowUp` | write | reporter | pending only; throttled (FR-LOW-03); notifies all managers |
| `cancelPurchaseRequest` | write | reporter (pending) / manager | clears item procurement |
| `rejectPurchaseRequest` | write | manager | note required |
| `markOrdered` | write | manager | one or many requests; **arrival estimate required**; item `procurement=ordered` |
| `updateExpectedArrival` | write | manager | notifies reporters |
| `receiveItem` | write | any member | movement `source: delivery`; complete or partial (FR-PUR-04) |
| `createImportJob` / `startParse` / `saveMapping` / `runPreview` / `commitImport` / `resumeImport` / `cancelImport` | write | manager | the commit's work runs in `importChunk` tasks (private, D-153) |
| `saveImportTemplate` / `deleteImportTemplate` | write | manager | |
| `requestExport` | export | manager | |
| `markNotificationsRead` (or rule-limited direct update) | account | self | |
| `updateNotificationPreferences` | write | self / manager (company defaults) | |
| `getEntitlement` | billing | member | display + diagnostics |
| `requestCompanyDeletion` / `cancelCompanyDeletion` | account | manager (re-auth + typed confirmation) | deletes all company data and the account after a cancellable grace (default 7 days) |
| `createCheckoutSession` / `createPortalSession` *(later)* | billing | manager | Stripe |
| **Operator tasks (scripts, not callables):** `extend-trial`, `suspend-company` / `unsuspend-company`, `update-plan`, `seed-config` | — | owner via Google Cloud IAM | dry-run by default on prod; writes `operatorAuditLog` + company `auditLog`; no inventory reads (SECURITY §11) |
| **Triggers/jobs:** `onEventCreated` (dispatcher), `sweepTrials`, `trialReminders`, `notifyOverdueOrders`, `cleanupStaging`, `cleanupExports`, `integrityCheck`, `processImportChunk` (task), `buildExport` (task) | — | system | |

## 13. Proposed directory tree

```
pilotbin/
├─ apps/
│  └─ web/                               # Next.js (App Router) — static export to apps/web/out, served by Firebase Hosting
│     ├─ app/
│     │  ├─ (marketing)/                 # SSG pages: /, /pricing, /terms, /privacy
│     │  ├─ login/ signup/ check-email/ reset-password/   # auth screens (D-045); no route group needed
│     │  ├─ onboarding/                  # create company / accept invite
│     │  ├─ c/                           # authenticated, client-rendered; company via ?company= (D-042), gated by CompanyGate
│     │  │  ├─ dashboard/
│     │  │  ├─ inventory/ (list, [itemId], new)
│     │  │  ├─ stock/ (history)
│     │  │  ├─ requests/ (low-stock reports, queue, ordering with arrival estimate, receiving)
│     │  │  ├─ import/ (upload, mapping, preview, history, templates)
│     │  │  ├─ notifications/
│     │  │  ├─ settings/ (company, members, categories, suppliers, locations, custom-fields, notifications, billing, audit, export)
│     │  │  └─ layout.tsx                # company context + entitlement banner
│     │  ├─ layout.tsx  globals.css  not-found.tsx  error.tsx
│     ├─ components/
│     │  ├─ ui/                          # Radix-based primitives (Button, Dialog, Combobox, DataTable…)
│     │  ├─ layout/                      # AppShell, Nav, CompanySwitcher, Banners
│     │  └─ feature-shared/              # QuantityInput, UnitLabel, EmptyState, ErrorBoundary
│     ├─ features/                       # feature modules (UI + hooks + view logic; no business rules)
│     │  ├─ auth/  company/  members/  inventory/  stock/  reference-data/
│     │  ├─ requests/  import/  notifications/  settings/  billing/  export/
│     │  │   └─ each: components/ hooks/ queries/ api/ (callable wrappers) index.ts
│     ├─ lib/
│     │  ├─ firebase/                    # client.ts (init), auth.ts, firestore.ts, storage.ts, appCheck.ts, emulators.ts
│     │  ├─ api/                         # typed callable client + error mapping
│     │  └─ utils/  i18n/  a11y/
│     ├─ e2e/                            # Playwright specs + fixtures
│     ├─ public/  next.config.ts  tailwind/postcss config  tsconfig.json  eslint config
│     └─ package.json
├─ functions/                            # Cloud Functions 2nd gen (Node 22, TypeScript, bundled)
│  ├─ src/
│  │  ├─ index.ts                        # exports only; no logic
│  │  ├─ core/                           # callable wrapper, withCompanyContext (company-context), audit writer, repo helpers, rateLimit, errors, logger
│  │  ├─ testing/                        # TEST-ONLY probe callables; own entry point, never in the production bundle (D-032, D-047)
│  │  ├─ features/
│  │  │  ├─ company/  members/  inventory/  stock/  reference-data/
│  │  │  ├─ requests/  import/  notifications/
│  │  │  ├─ billing/  export/  lifecycle/  audit/  health/ (ping)
│  │  │  │   └─ each: handlers (callable/trigger) · service (business flow) · repo (data access) · tests
│  │  ├─ jobs/                           # scheduled functions + task handlers
│  │  └─ webhooks/                       # stripe (later)
│  ├─ package.json  tsconfig.json  tsup.config.ts  tsup.probe.config.ts (test probe → tests/probe-functions)
├─ packages/
│  └─ shared/                            # pure TS, no Firebase imports
│     ├─ src/
│     │  ├─ schemas/                     # Zod: documents, callable I/O, import rows; registry.ts (collections + access intent)
│     │  ├─ types/  constants/  errors/  clock/   # error codes shared client/server; Clock (injected time)
│     │  ├─ permissions/                 # role → capability matrix
│     │  ├─ entitlement/                 # resolveEntitlement, operation classes, limits
│     │  ├─ stock/                       # quantity math, precision, low-stock rule
│     │  ├─ import/                      # header detection, mapping heuristics, normalization
│     │  ├─ health/                      # ping response builder (Phase 0 Spike A)
│     │  └─ index.ts
│     └─ package.json  tsconfig.json
├─ firebase/
│  ├─ firestore.rules
│  ├─ firestore.indexes.json
│  ├─ storage.rules
│  └─ emulator/ (seed data, fixtures — fake data only)
├─ firebase.json  .firebaserc            # project aliases only (default and emulator-tests demo projects, dev, prod; staging is dev, D-149)
├─ tests/
│  ├─ rules/                             # Firestore + Storage rules tests (emulator)
│  ├─ integration/                       # functions against emulators (tenancy, stock, import, entitlement, purchasing)
│  ├─ concurrency/                       # parallel adjustStock/receive scenarios
│  └─ fixtures/                          # sample xlsx/csv (incl. hostile files), seed builders
├─ scripts/                              # seed config, operator scripts (extend-trial, suspend-company, update-plan; IAM-authenticated, audited), emulator helpers
├─ docs/                                 # this documentation set
├─ .github/workflows/                    # ci.yml, deploy-staging.yml, deploy-prod.yml
├─ pnpm-workspace.yaml  package.json  tsconfig.base.json  eslint/prettier config  .editorconfig
└─ README.md  CLAUDE.md (points to docs/AI_DEVELOPMENT_GUIDE.md)
```

Layering rule (enforced by lint import boundaries): `features/*/components` → `features/*/hooks` → `lib` ; **business rules only in `packages/shared` or `functions/**/service`**; data access only in `functions/**/repo` (server) and `features/*/queries` (client reads).

## 14. Architecture decision index
See [DECISIONS.md](DECISIONS.md): D-001 … D-041 and open questions U-001 … U-017.
