# Pilotbin — Test Strategy

Status: **Draft v0.1 (2026-10-18) — plan only. No tests exist yet; nothing has been verified.**
Related: [SECURITY](SECURITY.md) · [ARCHITECTURE](ARCHITECTURE.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) · [AI_DEVELOPMENT_GUIDE](AI_DEVELOPMENT_GUIDE.md)

Rule zero: **a feature or rule is "done" only when its tests exist and pass in CI.** Reports must state exactly what was run (command + result). Never claim rules, functions, or UI were tested unless they were.

---

## 1. Test pyramid and tooling

| Layer | Scope | Tooling (versions pinned in Phase 0) | Runs |
|---|---|---|---|
| **Unit** | Pure logic in `packages/shared` (entitlement, quantity math, low-stock, permissions, import normalization, schemas) and pure service helpers | Vitest | Every commit, < 30 s |
| **Component** | Accessible UI components and forms | Vitest + React Testing Library + `jest-axe`/axe-core | Every commit |
| **Rules** | Firestore + Storage Security Rules | `@firebase/rules-unit-testing` + Firestore/Storage emulators (needs Java; Java 21 is present in the dev sandbox) | Every PR (CI) |
| **Integration (functions)** | Callables/triggers/jobs against emulators (Auth, Firestore, Functions, Storage) | Vitest + `firebase-functions-test` or HTTP calls to the Functions emulator | Every PR |
| **Concurrency** | Parallel/duplicate operations against emulator | Vitest with `Promise.all` harness | Every PR (small), nightly (stress) |
| **Import** | File parsing/validation/commit with fixture files incl. hostile files | Vitest + fixtures | Every PR |
| **End-to-end** | Real browser flows against emulators (and a smoke on staging) | Playwright | PR (critical paths), nightly (full), post-deploy smoke |
| **Accessibility** | Automated + manual | axe in component and Playwright tests; manual keyboard/screen-reader checks per release | PR + release checklist |
| **Performance/cost** | Read-count and query budgets, bundle size | Emulator read counters, Lighthouse CI | PR (budgets), release |

Coverage expectations: shared business logic ≥ 90 % lines/branches; rules: **100 % of paths in the access matrix**; functions: every callable has authz, entitlement, validation, and happy-path tests; no coverage target substitutes for the required negative tests.

---

### Emulator environments (D-051)
Emulator suites run on their own emulators, never the dev ones, so a developer can keep `pnpm dev:emulators` running while `pnpm test:emulators` runs:

| Emulator | Dev (`pnpm dev:emulators`) | Tests (`pnpm test:emulators`) |
|---|---|---|
| Config file | `firebase.json` | `firebase.test.json` |
| Project ID | `demo-pilotbin` (`.firebaserc` `default`) | `demo-pilotbin-test` (`.firebaserc` `emulator-tests`) |
| Auth | 9099 | 10099 |
| Firestore | 8080 | 9080 |
| Firestore websocket | 9150 | 10150 |
| Functions | 5001 | 6001 |
| Storage | 9199 | 10199 |
| Eventarc | 9299 | 10299 |
| Cloud Tasks | 9499 | 10499 |
| Hub | 4400 | 5400 |
| Logging | 4500 | 5500 |
| Emulator UI | 4000 | off |

- **Ports:** defined only in `firebase.test.json`. The test support (`tests/support/emulators.ts`) and the browser checks read them from there.
- **Project:** the test project is defined only as the `.firebaserc` alias `emulator-tests`, and must start with `demo-`.
- **Before the emulators start:** `scripts/check-emulator-isolation.mjs` refuses to run if any test port equals a dev port, if a test port is left to a CLI default, if the test UI is on, or if the projects are the same or not `demo-`.
- **Inside the run:** every suite refuses to start unless `GCLOUD_PROJECT` is the test project and every emulator host the CLI exported matches `firebase.test.json`. So no suite can clear or seed dev data.
- **Proof:** both sets were run side by side (D-051).

## 2. Unit tests (`packages/shared`)

- **Quantity math:** rounding at precision 0–3; no float drift (property-based tests with `fast-check`: adding/removing sequences stay equal to exact integer-scaled arithmetic); rejection of NaN/Infinity/negative where disallowed; `set` vs `delta` mode deltas.
- **Low-stock rule:** `minQuantity=null`, equality (`quantity == min` ⇒ low), above/below, transition detection (false→true emits once; true→true doesn't).
- **Permission matrix:** table-driven test for every capability × role (Employee, Manager only).
- **Entitlement resolver:** table-driven over every row in ARCHITECTURE §7.2 with boundary instants (`now == trialEndsAt`, ±1 ms), scheduler-lag cases, webhook tolerance, grace boundaries, canceled-at-period-end, suspended, plan limit overrides, operation class × access mode matrix.
- **Schemas:** valid/invalid fixtures for every document and callable input (unknown keys rejected, length limits, enum values).
- **Import helpers:** header-row detection, synonym-based column suggestions (EN headers such as "Qty", "Quantity", "On hand", "Min", "Reorder"), decimal-separator handling (`1,5` vs `1.5` with explicit locale), whitespace/NFKC normalization, duplicate key detection, row classification.
- **Export sanitization:** formula-injection neutralization cases (`=`, `+`, `-`, `@`, tab, CR, Unicode lookalikes).

---

## 3. Component tests
- Forms (create item, adjust stock, request purchase, mapping UI) validate with shared schemas; error messages associated with inputs; focus management after errors; disabled/loading states prevent double submit (and send a stable `requestId`).
- Role/entitlement-aware rendering is **tested but never relied upon** for security (server tests are authoritative).
- Axe checks on each page-level component; keyboard-only flows for dialogs/menus/comboboxes; touch target sizes.

---

## 4. Security Rules tests (mandatory gate)

Harness creates the actors defined in SECURITY §4: **Alice** (manager, company A), **Bob** (employee, A), **Carol** (manager, B), **Dave** (no membership), **Eve** (removed from A), **Anon** (unauthenticated), **Mallory** (signed-in user whose token carries a self-assigned/forged `platformAdmin` claim — must gain nothing).

For **every path** in DATABASE_SCHEMA §8 test read (get, list, and `count()` where relevant) and write (create/update/delete) for every actor, asserting exactly the matrix. Mandatory specifics:

- Cross-tenant: Carol/Dave/Eve cannot read or list A's items/movements/members/etc.; Alice cannot read B's.
- All **client writes** to business collections denied for **all** actors including managers.
- `users/{uid}`: self-update only the allowed keys; reject extra keys (`role`, `isAdmin`, …).
- `notifications`: only recipient reads; update restricted to `isRead`/`readAt`; cannot change `recipientUid`.
- `purchaseRequests`, `purchaseOrders` (and `history`): readable by every active member of that company only; all client writes denied; client writes to `items.procurement` denied.
- Removed member (status change) loses access immediately in the same test run.
- No admin/operator access path exists: Mallory (forged claim) and Dave have identical (no) access to tenant data; there are no support-grant documents or rules to test.
- `billing/subscription`, `meta/*`, `events`, `notificationDeliveries`, `uniq`, `uploadIntents`: client write denied; reads per matrix.
- Default deny: unlisted paths and **collection-group queries** denied.
- Storage rules (implemented, D-094, `tests/rules/storage-rules.test.ts`): upload allowed only with a valid, unexpired, unused intent owned by the caller and matching path, size ≤ `maxBytes`, `image/jpeg`; denied for wrong path or name, wrong user, a removed member, expired or used intent, oversized, other types, metadata changes, deletes, reads and lists of staging, and every other path. Checked photos: active members read them; outsiders, removed members, unverified and forged tokens don't; nobody writes them.
- A **registry test** fails CI if a collection exists in the schema registry without a rules test.

Implemented in `tests/rules/firestore-rules.test.ts` (D-050), driven by the collection registry, with two extra actors: a member whose email is unverified and a token without an `email_verified` claim. Rules coverage report from the emulator is archived in CI; only passing runs justify saying "rules tested". **Implemented (D-052):** the last test of `firestore-rules.test.ts` fetches the test Firestore emulator's coverage report, writes `coverage/rules/` (raw JSON, the emulator's HTML report, `summary.json`), and fails unless every boolean rules expression was evaluated both true and false and every `allow` with a non-constant condition ran. CI uploads `coverage/rules/` as the `firestore-rules-coverage` artifact even when tests fail, and fails the job if it is missing. Storage rules v1 (D-094) allow exactly two things, a create in an intent's staging folder and a get of a checked photo; `tests/rules/storage-rules.test.ts` pins that and tests both ways (above). **Photos (D-094):** `jpeg.test.ts` (the checker against GPS-bearing, corrupt, oversized, polyglot and wrong-type fixtures), `photos.test.ts` (the service on the fake store), and `tests/integration/photos.test.ts` on the emulators (real uploads, URLs, and the races: two members replacing or removing at once, a replace racing a remove, a double tap; one final state, no orphaned files, a consistent item).

---

## 5. Integration tests (functions + emulators)

Every callable gets the **standard battery**:
1. unauthenticated → `unauthenticated` (no token, and a token without a uid). **Emulator limit (D-044):** the Functions emulator decodes ID tokens without verifying signatures, so *forged* tokens are accepted there; forged-token rejection is verified only by the cloud smoke check on `pilotbin-dev`.
2. authenticated non-member → `permission-denied` (same error as nonexistent company); a malformed `companyId` → `invalid-argument` for every caller, before any read (D-047)
3. insufficient role → `permission-denied`
4. entitlement matrix: `full` ok; `read_only` → `ENTITLEMENT_READ_ONLY` (for write class); `blocked` rejected; export/billing/account classes behave per ARCHITECTURE §7.3
5. invalid input (schema) and unknown keys rejected
6. cross-tenant reference (e.g. `itemId` from another company) rejected
7. happy path result + resulting documents + audit entry (if auditable)
8. idempotent retry with the same `requestId` returns the original result without duplicate effects

Feature-specific suites:

| Area | Key scenarios |
|---|---|
| **Onboarding/company** | `createCompany` atomically creates company, manager membership, mirror, subscription (trial dates = config), unverified email rejected; **only managers create more companies** (D-106): employee-only callers `PERMISSION_DENIED` with nothing written, a retry still succeeds, and accepting an invite while creating never ends employee-only with a new company |
| **Members** | invite → accept (email mismatch, expired, reused, revoked tokens fail); role change; **last manager cannot be demoted/removed/leave**; **an employee cannot leave** (`PERMISSION_DENIED`, nothing written; D-102); limit `maxMembers`; removal revokes access immediately |
| **Items** | create/update/archive/restore; SKU uniqueness incl. case-insensitive race (parallel creates → exactly one wins); plan limit `maxItems` at the boundary; unit change guarded and audited; custom field validation |
| **Stock** | delta and set modes; precision rounding; negative-stock policy; `lowStock` flips correctly; movement fields complete (company, item, previous, new, delta, user, timestamp, source) and **no `reason` field accepted or stored**; employees and managers have identical abilities; no update/delete possible; event emitted exactly once per transition |
| **Low-stock reports & ordering** | `reportLowStock` (one open request per item); `markOrdered` requires an arrival estimate and updates `items.procurement` for all members; `updateExpectedArrival` notifies reporters; `rejectPurchaseRequest`/`cancel` clear procurement; **`sendFollowUp`** (any active member, the limits shared by the report (D-125), pending only, waiting periods with an injected clock, max 5, notifies all managers once, deterministic IDs); `receiveItem` by any member (partial/complete, `delivery` movement attributed, idempotent); overdue derivation and `notifyOverdueOrders` once; employee cannot order/reject/edit estimate; item/request consistency invariant holds after every transition |
| **Notifications** | event→notification fan-out by preference; duplicate event delivery (trigger retried) → single notification; import suppresses per-item alerts and yields one summary |
| **Export** | managers only (employees denied); role/entitlement per state (works in `read_only`, blocked rules), file content correctness, formula neutralization, signed URL expiry, audit entry. **Built (D-173):** the standard battery; full, read-only (trial ended, deactivated) and blocked all export; the 70,000-change cap over the wire (70,001 movements, refused with the count, nothing counted or audited); a missing rate limit fails closed; the audit entry's counts; B's items never in A's file; **the round trip** (the exported Items sheet previews in Import with every row Unchanged). No signed URLs: nothing is stored |
| **Lifecycle** | company deletion grace + cancellation; user deletion blocked for sole manager; history retains snapshots |
| **Operator scripts** | each script dry-run by default on prod, requires explicit project, writes `operatorAuditLog` and the company `auditLog`, uses shared rules (e.g. extension restores `trialing`); no callable or rule exposes operator actions. **Built (D-069):** plan, guard, identity and command-line unit tests on an in-memory Firestore; the commands against the emulator in-process (`tests/integration/operator.test.ts`); both bundles run as child processes with a no-network preload (`operator-guards.test.ts`) |
| **Jobs** | `sweepTrials` flips only expired trials, idempotent, pages through many companies; reminders sent once; cleanup jobs delete only expired items. **Built (D-069):** unit tests with a fake finder and clock; emulator tests through the test-only `probeSweepTrials` (the emulator does not fire schedules): selection, the resolver unchanged, two overlapping runs, paging and the cap |
| **Uniqueness guards (D-072)** | **Built (Phase 3 slices 1–2):** `reserveUnique` unit tests on the in-memory Firestore with real retries (active vs archived holder, SKU codes, a missing holder fails closed, malformed guard `INTERNAL`, rename releases only the entry's own guard, case-only rename writes nothing, all reads before writes, a concurrent claim seen on retry). Emulator tests through the reference-data callables (`tests/integration/uniqueness-guards.test.ts`): ten parallel creates of one name in different case and spacing → exactly one wins and one guard, which does not contain the name; archived holder → `NAME_TAKEN_ARCHIVED`; rename; two parallel renames onto one name; two companies; no client reads a guard |
| **Reference data (D-073)** | **Built (Phase 3 slice 2):** service unit tests (create, retry, the 500 cap, edit and clear, stale version, archive keeps the guard, restore recreates a lost guard or is refused, in-transaction re-checks); emulator tests (`tests/integration/reference-data.test.ts`): each kind's lifecycle, a parallel retry with one requestId, a stale version, the cap with a real `count()`, direct client writes denied. **Audit privacy:** supplier contact name, email, phone and notes are set, changed and cleared through every callable, and the test fails if any value appears in any audit entry (any case; phone digits however formatted), or any metadata key other than `name`, `nameFrom`, `changedFields`. All four callables are in the tenant-isolation battery and the entitlement contract. Mutation-checked |
| **Custom fields (D-074)** | **Built (Phase 3 slice 3):** shared input and value-rule tests; service unit tests (create, retry, label clashes, the 25 and 100 caps, rename, option archive, removal refused, a new option must be active, options only on choice lists, stale version, archive and restore with the cap; an item document is never written); emulator tests (`tests/integration/custom-fields.test.ts`) against a stored item: **renaming a field or option keeps item values attached; two options with the same label ignoring case are refused; an archived option can't be picked for new values but still shows on the item; archiving and restoring a field brings its values back**; the type can't change; audit by label and counts. All four callables are in the tenant-isolation battery and the entitlement contract. Mutation-checked |
| **Items (D-075)** | **Built (Phase 3 slice 4, back end):** shared input and movement-schema tests; service unit tests (the create transaction, the initial movement at 0, a retry vs another user's identical requestId, the limit, a missing counter, SKUs incl. archived, picked references, custom values, "Other" units incl. the cap, dotted-path writes, edits writing only changed fields and never quantity, `ITEM_ARCHIVED`, the itemCount floor, restore and the SKU guard, unit-change confirmation with an initial movement at 0 and with a later movement); `updateCompanySettings` write shape. Emulator (`tests/integration/items.test.ts`): **five parallel creates with one place left → exactly one wins; ten parallel identical SKUs → one wins; six parallel identical "Other" units → added once; settings saves racing "Other" adds lose nothing**; another manager's identical requestId; restore and the SKU guard; unit change over the wire; audit entries identify no person; movement rules. All four callables are in the tenant-isolation battery and the entitlement contract. Mutation-checked |
| **Item list (D-076)** | **Built (Phase 3 slice 5):** shared tests: **every shape's derived composite index is in `firestore.indexes.json`, and the file has no item index no shape uses** (the emulator doesn't enforce indexes); specs, prefix keys, plain-text % and *, the U+10FFFF bound, empty and too-long searches, the read budget, the search merge. Emulator (`tests/integration/item-list.test.ts`, through the web's own fetcher as an employee): pages of 25 with no repeats or gaps, ties across pages, archived only on request, facets and low stock, name or SKU prefix search with merging, the start of any word of a name and a search longer than the stored keys (D-214), the 8-page cap. The search backfill (`tests/integration/backfill-search.test.ts`, D-214): a dry run writes nothing, `--apply` only the missing keys, a second run nothing; counts only. Rules (`tests/rules/item-list-queries.test.ts`): every shape runs for a member of the company and is denied to a member of another company, a removed member, an outsider and a signed-out visitor. Mutation-checked |

---

**How the emulator suite runs (D-088):** in groups, each with fresh emulators (`scripts/run-emulator-suite.mjs`). The Functions emulator keeps a worker for every concurrent call it has served, and one long session ran a GitHub runner out of memory. Tenant isolation and the entitlement contract run alone; the rules files run last, together.

## 6. Concurrency tests (stock integrity)

Run against the emulator with parallel callable invocations:

1. **Lost-update test:** 10 concurrent `adjustStock` deltas of −1, from 10 different users, on an item with quantity 100 ⇒ final 90; exactly 10 movements (10 racers, not 50: the emulator runs one item's transactions one after another, D-083); each movement's `previous→new` chain is consistent (sorted by commit order, no gaps/overlaps).
2. **Mixed modes:** concurrent `set` and `delta` operations preserve a consistent chain; `set` with stale `expectedQuantity` returns a conflict instead of silently overwriting.
3. **Idempotency:** the same `requestId` sent 10× in parallel ⇒ one movement, identical responses.
4. **Negative stock:** concurrent decrements beyond available quantity ⇒ never below 0 when disallowed.
5. **Receive + adjust interleaving:** `receiveItem` concurrent with manual adjustments ⇒ conserved totals; `request.receivedQuantity` equals the sum of its `delivery` movements; two members receiving simultaneously both apply exactly once.
6. **Import vs live edits:** import commit with items changed after preview ⇒ those rows become `conflict`, not overwritten.
7. **Plan-limit race:** parallel item creates at `maxItems - 1` ⇒ exactly one succeeds.
8. **Invite acceptance race:** two accepts of the same invite ⇒ one membership.
9. **Integrity checker (D-092):** `integrityCheck`'s comparison (quantity vs the sum of its movements' deltas) finds no mismatch on items changed through the callables, and finds seeded drift, archived items and orphan items included, without repairing anything (`tests/integration/integrity-check.test.ts`, through the test-only probe).
10. **One open request per item:** parallel `reportLowStock` for the same item ⇒ exactly one request is created.
11. **Double order:** parallel `markOrdered` on the same request ⇒ one succeeds, the other fails cleanly; item `procurement` matches the request.
12. **Follow-up burst:** parallel `sendFollowUp` calls ⇒ at most one is accepted per waiting period; counter never exceeds the cap.
13. **Two corrections of one movement (D-091):** two managers correct the same movement at once ⇒ exactly one correction is written and applied; the other gets `ALREADY_CORRECTED`.

**Immutability scan (D-008):** `movement-writes.test.ts` parses every source file under `functions/src` (tests excepted, which seed the fake store) and fails on any set, update, delete, create or recursive delete that reaches `stockMovements`, through variables, query results or callbacks, except `movement-repo.ts`'s one `tx.create`.

Stress variants (nightly): 500–1,000 operations across 50 items; record retry counts and p95 latency (informational, not a hard gate in the emulator).

**Implemented (2026-10-22, D-083), in `tests/integration/stock.test.ts`:**
- **1:** 10 distinct users at once, from 100 to 90, in one unbroken chain. Distinct, because one user's parallel calls would race the per-user rate limiter (D-066).
  - **Why 10, not 50:** the emulator runs one item's transactions one after another, with lock waits and retry backoff.
    - 50 at once took up to a minute, even from inside a single function call.
    - On GitHub's 2-core runner, 25 separate calls couldn't start their emulator workers, and the job timed out (2026-10-23).
  - **10** is the burst the other race suites run there.
- **2:** a count with `expectedQuantity` racing a change: either the count lands first and the change applies on top, or the count is refused with `QUANTITY_CHANGED`. The chain is unbroken either way.
- **3:** the same requestId twice at once from one user. The quantity changes once, with one movement. The second answer is either the retry result or `RATE_LIMITED` (the limiter's contention rule, D-066), so "identical responses" doesn't hold.
- **4:** two "used 3" at 4: one wins, one gets `NEGATIVE_STOCK_NOT_ALLOWED`, and 1 is left.
- **Added:** six parallel decrements crossing a minimum write exactly one `item.low_stock` event, for the crossing movement.
- **In the real cloud:** the same crossing race from two users, in `cloud-check-items` (runbook §13).
- **5–7, 9–12** come with their features.

---

## 7. Import tests

**Fixtures** (synthetic data only, built at test time; nothing binary is committed; D-142: the file fixtures are generated by `functions/src/features/imports/reader/fixtures.testkit.ts`, which writes ZIPs byte by byte so a test can build a broken one):
- Valid xlsx (multiple sheets; header on row 1 and row 4; merged cells; blank rows; date/number/text mixes), valid csv (UTF-8, UTF-8 BOM, `;` delimiter, quoted newlines, CRLF), locale decimals.
- Unfamiliar layouts: unlabeled columns, duplicate headers, extra columns, missing required columns.
- Validation cases: missing name, negative qty, non-numeric qty, over-precision, unknown unit, duplicate SKU in file, duplicate vs existing, ambiguous name matches.
- **Hostile files:** zip bomb (high ratio), too many ZIP entries, path-traversal entry names, `.xlsm`/`vbaProject.bin`, external relationships, XXE payload in XML parts, `.xls` (OLE), renamed executable as `.xlsx`, 1M-row sheet, 100k-column sheet, extremely long cell, formula cells (`=HYPERLINK(...)`, `=cmd|…`), control characters, huge CSV line, binary as `.csv`.
- Size limits at, below, above the 5 MB boundary and row/column caps.

**Upload and parse (slice 3, D-143):**
- **Rules:** Firestore `importJobs`, their `rows` and `importTemplates` in the registry-driven read and write matrix (every actor, both companies), the app's two queries (Past imports newest first; one outcome's row page by an ID prefix), collection-group reads denied, `meta/importLock` unreadable (`rules/firestore-rules.test.ts`). Storage `importFiles/{cid}/{jobId}/source`: the manager with a valid intent uploads up to exactly `maxBytes`; refused for an employee (even with an intent made for them), an expired or used intent, too large, the wrong or no content type, another name or folder, another user's intent, another company's folder, a demoted manager, a photo intent at that ID; no read, metadata change, delete or list for anyone (`rules/storage-rules.test.ts`).
- **Service (unit, in-memory Firestore):** the job, intent and lock in one transaction; retries; the lock (held, idle-expired and taken over, freed by an ended job, held by committing and paused jobs); caps; the rate limit and its absence; the parse (sheets, previews trimmed, the intent used up, called again reads nothing), refused files, the upload never made, a cancel during the read, a stopped parse run again after 150 s; cancel (`functions/src/features/imports/service/import-jobs.test.ts`).
- **Over the wire (`integration/imports.test.ts`):** a real upload to the Storage emulator and `startParse`; the manager reading the preview through the rules, the employee not; refused files deleted and the lock freed; two `createImportJob` at once make one job; cancel; idle expiry; and the standard battery for each callable (unauthenticated, outsider and removed member, employee, read-only, blocked, deactivated, unknown and missing keys, another company's member and job, a retry). The three callables are also in the tenant-isolation suite and the entitlement contract.

**Preview and saved mappings (slice 4, D-144):**
- **Service (unit):** `preview.test.ts` (outcomes, row documents and their bounds, no item written, base version and quantity, blank cells, quantity modes, duplicates, archived matches, unit changes, the bounded report and its download, reruns, retries, the plan's room, the decimal question, refusals, a cancel during the preview, and the read cost of 5,000-row previews measured as Firestore bills them); `templates.test.ts` (save, retry, the 20 cap, names ignoring case, rename, delete, employees refused).
- **Over the wire (`integration/imports.test.ts`):** a preview against a real item (its row document read through the rules, the item untouched), the report download (a read-only company still can), no default quantity mode, templates listed through the rules, two saves at once for the last place, and the standard battery for `runPreview`, `downloadImportReport`, `saveImportTemplate` and `deleteImportTemplate`, which are also in tenant isolation and the entitlement contract. Rules: the saved-mappings list (managers only, not across companies).

**Behavior tests:**
- Worksheet selection and header detection (auto + manual override); mapping suggestions (including saved template match by `headerSignature`) and manual correction.
- Preview classification correct for create/update/unchanged/error/conflict-risk; **nothing written before confirm**.
- **Quantity modes:** `set` writes delta movements; `add` adds only when chosen; `ignore` leaves quantity untouched; there is **no default** (D-133 §17 Q2): a regression test asserts a config without a mode is refused and that "add" cannot occur implicitly.
- Chunked commit: kill the worker mid-job → resume completes without duplicate movements (deterministic IDs); retry storms are idempotent; job checkpoint accurate.
- Concurrent edit between preview and commit → conflict rows (see §6).
- Error report CSV content and formula neutralization; import history entry; template save/reuse.
- **No per-item notifications**; exactly one `import.completed` event with correct shortage summary (items low/out after import).
- Entitlement/limits: `read_only` company cannot import; `maxImportRows`/file size/plan limits enforced server-side even if the client skips checks; manager-only.
- Partial failure semantics documented and asserted (`completed_with_errors`).
- Resource safety: parser aborts within time/memory budgets on hostile fixtures with safe error codes; no formula evaluated (assert via fixture values).

---

## 8. Subscription-entitlement tests

- **Resolver unit tests** (§2) plus **contract tests**: every trusted callable is registered in a manifest with its operation class; a test iterates the manifest and calls each in each access mode, asserting allowed/denied per ARCHITECTURE §7.3. A new callable missing from the manifest fails CI.
- **Time-travel tests** using an injectable clock: day 0, day 29.99, exactly `trialEndsAt`, +1 ms; scheduler lag (status still `trialing` after expiry ⇒ write denied); extension via the operator script restores access.
- **State tests:** `trial_expired` retains read access and export; client cannot flip billing fields (rules + callables).
- **Grace/past-due (when billing lands):** `past_due` within `graceEndsAt` full, after → read-only; webhook out-of-order and duplicate events (idempotency); forged signature rejected; unknown customer alerts.
- **Limits:** `maxItems`, `maxMembers`, `maxImportRows` at boundary and with `limitOverrides`.
- **Hint-vs-truth:** corrupt `company.accessMode` to `full` while the subscription says expired ⇒ writes still denied.
- **Data retention:** after expiry no data is deleted (assert counts before/after sweeps).

---

## 9. End-to-end tests (Playwright against emulators)

**Implemented (2026-10-20):** journey 1, in `tests/e2e/journey-1.e2e.test.ts`. A new company has a 30-day trial, so the trial banner (shown from 7 days before the end) is not on its dashboard; the banner is covered by `journey-2-settings` (D-068). Run by `pnpm test:e2e` (`scripts/run-e2e.mjs`) and by the CI `e2e` job.
- **Tool:** `playwright-core` with the system Chrome (D-045), at 360 px and 1280 px.
- **Emulators only:** `run-e2e.mjs` builds the site with every public variable set explicitly and refuses a non-demo project. The browser aborts, and the test fails on, any request that doesn't go to 127.0.0.1.
- **No real email:** the email is verified through the Auth emulator's admin API.
- **No sleeps:** every wait is for a URL, an element or Firestore state.
- **Also covered:** a lost `createCompany` response plus a reload never creates a second company.

**Implemented (2026-10-21):** journey 2, invite part, in `tests/e2e/journey-2-invite.e2e.test.ts` (D-068):
- **Main path:** a manager invites and copies the link once; a signed-out person opens it (the fragment leaves the address bar), signs up, verifies and is brought back to the invite, then accepts.
- **The employee view:** only Items in the navigation; the members address shows the notice and no team (D-096).
- **Promotion:** the manager promotes them through **Confirm it's you**. One request's `auth_time` is rewritten on the emulator to trigger `RECENT_SIGN_IN_REQUIRED`; the forced token refresh and the single retry are checked.
- **Removal:** takes effect at once.
- **Failure screens:** a wrong account (mismatch, without the invited address), and tampered, malformed and revoked links (one wording).
- **Copy link without the Clipboard API (D-103):** the page loses `navigator.clipboard` and the share sheet before any script runs, as over http on a LAN address; Chrome's copy command copies the link (read back from another page) and focus returns to Copy link. With the copy command blocked too, the field is selected and focused, with the touch wording at 390 px and the keys at 1280 px, light and dark.
- **Verifying in another browser (D-104):** the check-email page says to keep the tab, points to the spam folder, and counts down after Send again; signed in from another browser after verifying, the person lands on Create company with "Open your invite link again", and opening the link there joins; the first tab notices the verification itself, announces it (recorded as it happens) and goes on to the invite without a tap (D-108).
- **Checks:** axe on every screen.

**Implemented (2026-10-21):** journey 2, settings part, in `tests/e2e/journey-2-settings.e2e.test.ts` (D-068):
- **Saves:** the negative-stock switch and follow-up timing in days, each checked in Firestore. No Units section, phone or address (D-070); a new company starts with the eight default units. 0 days is refused in the browser and never sent.
- **Two devices, same manager:** both edit the name; the second save gets the conflict choice, and **Save mine anyway** wins. Editing follow-up timing while the other device saves the profile (its time zone) rebases silently: exactly two calls (stale base, then the server's version), one version step, and neither change lost.
- **Banners:** trial ending in 3 days; trial over (settings and invites off, role changes off, revoke and remove still work); suspended (the settings page shows the suspended screen, members stays reachable).
- **Also:** no sideways scroll at 360 px; the employee in the invite part opens `/c/settings/` and gets only the managers-only notice. Checks: axe on every state.

**Settings simplification (D-070):**
- **Strict shapes:** the shared schemas refuse phone, address, units and hours, in callable inputs and in the stored company. A company still in the old shape gets `INTERNAL` from both settings callables, and nothing is written.
- **The tolerant read and the migration** were tested and mutation-checked while they existed (unit and emulator tests). Both were removed on 2026-10-22, after `pilotbin-dev` was migrated.
- **The Activity page** renders old entries: hours, and phone or address dropped.

**Implemented (2026-10-21):** journey 2, Activity part, in `tests/e2e/journey-2-activity.e2e.test.ts` (D-069 task 6):
- **Own actions:** a manager renames the company, allows negative stock, invites and revokes. The Activity page then shows exactly those sentences, newest first, with the invitee's email, ending with "created the company (30-day free trial)".
- **Paging:** 30 seeded entries, 12 of them sharing one timestamp across the 25-entry page boundary. **Load older entries** brings the rest with no repeats or gaps, and **Refresh** returns to the newest 25.
- **Employee:** no Activity link; opening `/c/activity/` shows only the notice.
- **Also:** no sideways scroll at 360 px; axe on every state.
- **The query itself on the emulator** (`tests/integration/activity-paging.test.ts`):
  - order and document-ID tie-break, with no repeats or gaps;
  - a page of exactly 25, followed by an empty page;
  - malformed entries counted, never returned;
  - the same `permission-denied` for an employee, a manager of another company, an outsider, a removed manager, forged claims, and a company that doesn't exist;
  - invite emails readable only by managers.

**Implemented (2026-10-22):** journey 3, catalog part, in `tests/e2e/journey-3-catalog.e2e.test.ts` (D-073): a manager adds a category and is refused the same name in other case and spacing; adds a supplier with contact details, clears the phone (checked in Firestore), archives it, is told an archived supplier has the name, and restores it; adds a location with two-line notes; keyboard moves between tabs. The audit log holds every action and no contact detail. An employee has no Catalog link and gets only the notice. **Custom fields (D-074):** a choice list with a duplicate option name (other case) is refused in the form; an unsaved row is removed; the field is renamed, one option renamed and one archived, with the option IDs checked unchanged in Firestore; the type is disabled when editing; the field is archived and restored. Also: no sideways scroll at 360 px; axe on every state; no request leaves for the network.

**Implemented (2026-10-22):** journey 3, items part 6a, in `tests/e2e/journey-3-items.e2e.test.ts` (D-079). Items are made through the callables (the form is 6b).
- **A manager:**
  - sees the five-entry navigation;
  - pages through 30 items ("30 items shown" announced; focus on item 26's link);
  - sorts lowest first in one tap (the out-of-stock item leads);
  - searches by SKU prefix (the sort is off, with the note);
  - opens an item, archives and restores it, and returns to the list as it was;
  - sees "No minimum" on the row and "No minimum set" on the page.
- **An employee:** two nav entries, no Archived filter, no marker, no archive. On a phone the add button clears the bottom bar, the last row and "Load more".
- **Also:** axe on every state; no sideways scroll at 360 px; no request leaves for the network.
- **Component tests** cover the same rules, the names cache (three reads a session, sessionStorage, retry after failure, cleared on sign-out) and the list's address parameters.
- **Mutation-checked:** 12 of 12.

**Implemented (2026-10-22):** journey 3, items part 6b, in `tests/e2e/journey-3-item-form.e2e.test.ts` (D-080):
- **An employee** adds an item with no stock-level fields (checked in Firestore: `minQuantity` null, no reorder level) and sees no Edit.
- **A manager:**
  - meets field errors;
  - adds an item with a category made through "New category";
  - and, through "New supplier…" and "New location…" (D-152): Cancel keeps the dropdown's value and focus; a supplier saved and selected, the item's name kept; the same name in other letters refused in the open dialog; a location's dialog by keyboard alone (Escape cancels with focus back, typing and Enter saves); Firestore holds both and the item points at them. An employee's dropdowns have neither option;
  - edits it, adding a unit through "Other" and confirming the unit change (Firestore: the unit changed, quantity unchanged; the audit holds `unitChangeConfirmed` and `unit.added`).
- **A SKU used by an archived item** gets its own message. **A double tap on Add item** makes one item and one initial movement.
- **Also:** axe on every state; no sideways scroll at 360 px.
- **Component tests** cover every state of both forms, every server message, the dialogs, and that a dialog inside a form stays out of it.
- **Mutation-checked:** 12 of 12, including a quoted black colour in a component.

**Implemented (2026-10-22):** journey 3, the names copy, in `tests/e2e/journey-3-names.e2e.test.ts` (D-082):
- **Catalog to the item screens:** a manager who has already opened Items adds a category, a supplier and a location on the Catalog page, archives a second category and renames the location. Add item's pickers and the list's Filter by then show the three new entries and the new name, and not the archived category or the old name.
- **Another member's change:** an employee adds a category through the callable. Within two minutes, the manager's Add item doesn't show it (the copy is used as it is). After the page clock moves forward two minutes, it does.
- **Unit and component tests:** the copy's age and refresh, shared reads, a failed refresh, updates with no copy in memory, every Catalog action, and Filter by.

**Implemented (2026-10-23):** journey 4 now uses the single Update dialog (D-087) and the note (D-086), at both widths:
- **An employee** sets 12 to 10 with a note.
- **A manager** adds 3 without one, then confirms.
- **History** shows all three, the note under its entry.
- **A save that meets someone else's change** is resolved once with "Apply my change to the new quantity" and once with "Keep my total".
- **A double tap** sends one request.

The 4b description below is kept for its history.

**Implemented (2026-10-22):** journey 4, stock part 4b, in `tests/e2e/journey-4-stock.e2e.test.ts` (D-084):
- **An employee** records "Used 2" on an item's page: the three buttons sit in one row, each at least 48 px tall; the field has a decimal keypad; the live line reads "12 box → 10 box"; the notice is announced; and Firestore holds the quantity and one movement by the employee.
- **A manager** adds 5.
- **A count that conflicts** (someone uses stock meanwhile): "Count again" starts from the new quantity; a second conflict is saved with "Save anyway".
- **A double tap on Save** sends one request and makes one movement.
- **Also:** axe on the open dialogs and the conflict step; no sideways scroll at 360 px.
- **Component tests** cover every dialog state and refusal, with axe. The item page updates from the result with no read; "Count again" makes exactly one quiet read.
- **Correcting (D-091):** a manager corrects an employee's "used 2" to "used 1" with a required note. History shows the correction sentence, the note and the "Corrected" tag, with no second Correct. The employee sees the correction and has no Correct action.
- **History (D-085):**
  - An employee sees only movements; their own change appears at once and again after a reload.
  - A manager also sees the audit entries, in one timeline with the time under each.
  - Pager unit tests cover order, ties, reads per page and the cap. Component tests cover every state, "Load more" focus and announcement, and the employee never querying the audit log.

**Photo retries (D-094):** `upload-photo.test.ts` proves a retry reuses the same intent and never makes a second photo, including a lost attach reply and an expired intent. **The cloud check** `cloud-check-photos` (runbook §15) proves App Check on Storage with control runs, the tokened URL's documented behaviour, the flows, the refusals, the race and cleanup on `pilotbin-dev`. Its rules are unit-tested and its guards are tested on the built bundle.

**Implemented (2026-10-24):** journey 5, item photos, in `tests/e2e/journey-5-photos.e2e.test.ts` (D-094), on the Storage emulator, which the E2E runner now starts as well:
- a manager adds, replaces and removes an item's photo. The replacement is a portrait photo tagged Orientation 6, which must be stored upright (32 × 64, red on top).
- the list shows the thumbnail at its fixed size, loaded lazily;
- an employee does the same, and a text file and a HEIC are refused in plain words;
- Add item with a photo whose upload fails shows "Item saved, photo failed, try again"; the item is saved without a photo, and **Try again** attaches it;
- an archived item shows its photo with no controls.

Also: axe on every state; no sideways scroll; no request leaves for the network.

**Implemented (2026-10-25):** journey 3, item form part, also covers the order link (D-097), at both widths: an employee's `javascript:` link is refused under the field with focus; a valid one is saved; the item at 0 shows **Where to order** in the stock section and the host in Details, both with `target="_blank"` and `rel="noopener noreferrer nofollow"`, and the full address appears nowhere as text; a manager clears it from Edit, and the audit holds `added` and `removed`, never the address.

**Emulator suite hygiene (2026-10-26, after fe13b4b failed CI on timing):** every emulator test file waits, after each test, for the callables it left running (`tests/support/settle-calls.setup.ts`, tested in `integration/settle-calls.test.ts`), so a timed-out test can't hold transaction locks into the next one; sequences of refusal calls are built as functions and called one at a time, never started together; a test that makes several functions' first calls states its time limit beside the reason. E2E journeys wait for the condition they read (for the account menu, the company list having loaded), never for time.

**Implemented (2026-10-27):** the polish slice (D-114): `order-link.test.ts` (completion, every other scheme refused, the server strict), `item-form.test.ts`, `theme-contrast.test.ts` (a neutral focus ring at 3:1 alone; the `:user-invalid` reset), `field-states.test.tsx` (every field component red only with `aria-invalid` and its words), `password-field.test.tsx`, `forms.test.tsx` (not red until submit), `item-detail-view.test.tsx` (one status for each role); E2E journey 14 and journey 3's bare domain.

**Implemented (2026-10-27):** confirm requests, slice 5, Usage's "of which counted" (D-109): `usage-card.test.tsx` (the counted rows, inside the totals, per period, no extra query), `usage-check-rules.test.ts` (`countedUsageVerdict`), E2E journey 13 (Usage after a confirmation and after a count); `cloud-check-items` line 23 checks it as the employee under the real index on `pilotbin-dev`.

**Implemented (2026-10-27):** confirm requests, slice 4, the members' screens (D-111): `member-requests.test.ts` (every query names one audience key; the item page by `confirmRequestId`, never the document ID), `member-lines.test.ts`, `confirm-banner.test.tsx`, `to-confirm-view.test.tsx`, the Confirm row and dialog line in `stock-actions.test.tsx`, History's labels and `just-made.test.ts`; E2E journey 13 at 390 px (touch) and 1280 px, light and dark: an employee confirms one and counts another (the server's request done), a stale pointer saves as an ordinary change, and a member outside the audience sees no banner, no row and no request.

**Implemented (2026-10-27):** confirm requests, slice 3b, the manager's screens for who is asked (D-111): the Items row menu (`items-view.test.tsx`), the sheet's Send to and Choose people with the remembered audience (`ask-confirm-sheet.test.tsx`), the "To:" line (`request-lines.test.ts`, `requests-view.test.tsx`), Activity's wording; E2E journey 12 at 390 px (touch) and 1280 px, light and dark, with axe on every state, the keyboard (arrow keys, Space), 44 px rows, and the counter and Send in view from the top of the sheet on a phone.

**Implemented (2026-10-27):** confirm requests, slice 2b, the audience on the server (D-110, D-111), in `tests/integration/confirm-requests.test.ts`: a send to chosen people (the request's audience, keys and own ID; the audit entry's kind, count and names; the event's audience); `MEMBER_NOT_FOUND` for a removed member, another company's manager, an outsider and an unknown uid; `INVALID_INPUT` for each malformed audience; nothing written by a refusal; a member outside the audience refused the request by the real rules while their Update still answers it; the 100-open cap (the 101st refused, a closed one not counted), raced by six managers at 99 (exactly one through), and with answers and sends at once. `cloud-check-items` line 22 runs the employee's reads under the real indexes and rules on `pilotbin-dev`.

**Implemented (2026-10-26):** confirm requests, slice 2a, the audience (D-111): `packages/shared/src/schemas/confirm-requests.test.ts` (the audience: everyone, or 1–20 people with no repeats and never `'everyone'` as a uid; its keys; `audience`, `audienceKeys` and `confirmRequestId` together or none; items refusing them; the two new indexes in the file) and the rules suite (requests for everyone, for an employee, for a manager and one from before D-111, in both companies: get and list for every actor, their items too; a member's two open-request queries, the banner `sum('remaining')` and the item page's `confirmRequestId` query: exactly what is meant for them, the rest empty or refused; asking for another key or none refused; the document-ID form refused, which is why the ID is stored). The R-06 guard allows exactly one rules read beyond the member document, a request item's request, and measures it (once per query, for employees and managers). The emulator does not enforce indexes: the read-only probe of runbook §28 runs the same three shapes and the `count()` in a transaction on `pilotbin-dev`.

**Implemented (2026-11-02):** bug batch 1 (D-146), screens only. Unit tests: no Decimals on Edit or Duplicate (a copy takes its unit's precision: `duplicate.test.ts`, `item-create-duplicate.test.tsx`); the unit-change confirmation unchanged (`item-edit-view.test.tsx`); "Decimal places" in "Other…" (`item-create-fields.test.tsx`, `item-create-view.test.tsx`); the list row's line without "No SKU", category alone on phones, none with neither (`items-view.test.tsx`). Journey 18 gains a test at both widths, light and dark: the list, Edit, "Other…", and a copy saved at its unit's precision (read back from Firestore).

**Implemented (2026-10-26):** journey 12, confirm requests, the manager's screens (D-109 slice 3), at 390 px (touch) and 1280 px, light and dark, in `tests/e2e/journey-12-confirm-requests.e2e.test.ts`: a category's row menu by keyboard (Enter opens on Stock count request, Enter opens the sheet, Escape returns focus) and by tap; the sheet prefilled (message, counter, 7 days); Send; again (nothing to send); a location with 201 items refused with its count; the Log's wording without the message; Requests; an Update on the item page answering one; the request's answer and "Waiting"; Cancel with its confirmation, the answer staying. Read-only: Stock count request in the menu, off, with why, and on the item page. Every open menu checked to lie on screen. Also: axe, no sideways scroll, no request leaves for the network.

**Implemented (2026-10-26):** confirm requests, slice 2 (D-093, D-109), in `tests/integration/confirm-requests.test.ts` over the real callables: a send (the request, its requestItem, the item's two fields with `updatedAt` and `version` untouched, the audit entry without the message, one event); a retry; a category's active items with archived ones left out and pending ones skipped and counted, and a send where everything is skipped writing nothing; **exactly 200 items** sent, and **201 refused** (`CONFIRM_TOO_MANY_ITEMS`, nothing written), then all 200 cancelled with versions untouched; the 21st open request refused; every refusal by code with nothing written; a read-only company refused send, cancel and answer. Answers: a confirming count (nothing added to usage), a lower and a higher count (Used/Received and the counted part), later saves ordinary, one of two answered, a retried answer, an edit keeping the fields, a correction of an answer correcting its counted part. Cancel and archive (done when the last is archived; restore doesn't re-add). **A broken request never blocks a stock change:** an item pointing at a missing, done or cancelled request (seeded) saves its Update as an ordinary change, clears its fields and leaves the request alone; archiving one does too (and the read's unit test: no throw, one count-only warning). **The stock suites again with answers mixed in:** two members answering one item at once (one answer, one ordinary change, an unbroken chain), six answering six items of one request at once (all answered, exact, done), the integrity job finding no drift after answers, cancels and archives, and the usage sums. Also: both callables in the tenant-isolation and entitlement-contract suites; the shared rules and inputs; Duplicate never copying the fields; `cloud-check-items` line 21.

**Implemented (2026-10-26):** confirm requests, slice 1 (D-093, D-109): `packages/shared/src/schemas/confirm-requests.test.ts` (both schemas, the item and movement fields, the owner's numbers, the index and exemption in the file) and the rules suite (the registry matrix for both paths, collection-group reads denied, an employee's open-requests list and the Items banner `count()`; outsiders and removed members refused).

**Implemented (2026-10-26):** journey 11, the header and the account menu (D-105), at 390 px (touch) and 1280 px, light and dark, in `tests/e2e/journey-11-header.e2e.test.ts`: one company shows its name as plain text with no switcher; the account menu opens with Enter on its first item, Arrow Down moves, Escape returns focus to the button; it is at least 44 px; "Create another company" opens the company list with the section open; after creating a second company the name is the link to the list; Sign out from the menu. A new account with no company gets only Sign out. **Employee-only (D-106):** an invited employee gets only My companies and Sign out, no "Create another company" on the company list, and "Only managers can create a company." at `/companies/?create=1`. Also: axe, no sideways scroll, no request leaves for the network.

**Implemented (2026-10-25):** journey 10, the Usage card (D-101), at 390 px and 1280 px, light and dark, in `tests/e2e/journey-10-usage.e2e.test.ts`: this month's uses, an add and a correction through the callables, last month's use seeded with its usage; the card reads Used 3 / Received 5 this month, Used 4 last month and the year's totals; the corrections note; the "from" note for an item older than its usage; an Update on the page moves the card. Also: axe, no sideways scroll, no request leaves for the network.

**Implemented (2026-10-25):** journey 9, organised History (D-100), at 390 px and 1280 px, in `tests/e2e/journey-9-history.e2e.test.ts`. Back-dated movements and audit entries are seeded directly (the callables always stamp "now"): today, yesterday and four days ago, by a manager and an employee, with a long note and a correction. Those days are calendar days in the company's zone, at fixed wall-clock times (today's entry falls between midnight and now), never now minus 24 hours, which broke on the 25-hour day the clocks go back (2026-11-02). The manager, light and dark: day headings ("Today", "Yesterday", a date), stock lines, the long note wrapping, then each chip (Corrections, Edits, Photos, Stock changes with "Started at"), Only mine, and one day through the Dates sheet, then removing it. The employee: everyone's stock changes, chips All, Stock changes and Corrections only, no edit entry, Only mine. Also: axe, no sideways scroll, no request leaves for the network. Journey 4 now reads History's stock lines.

**Implemented (2026-10-25):** journey 8, the item page (D-099), at 390 px and 1280 px, light and dark, in `tests/e2e/journey-8-item-page.e2e.test.ts`: no photo, a photo added through the Photo menu (opened by keyboard, Escape returns focus), Low stock with an order link, Out of stock, a long name and supplier, an archived item (no Photo menu, no Update). On every state: the thumbnail's size (88 / 120 px), no sideways scroll, axe, every Details row at least 44 px with its label and value on one line, no text darker than #1E2530, and on phones the History heading and the last card above the bottom bar. The viewer keeps focus inside on Tab, and Escape or Close returns it to the thumbnail. Journey 5 now uses the thumbnail, the viewer and the Photo menu.

**Implemented (2026-10-25):** journey 7, Duplicate, in `tests/e2e/journey-7-duplicate.e2e.test.ts` (D-098), at both widths: a manager opens a row's "⋯" with the keyboard (Enter opens on Duplicate, Escape returns focus to the button, Arrow Down reopens), chooses Duplicate, and gets Add item pre-filled with focus on the name; no item exists until Add item; the copy is saved with quantity 0, no SKU, no photo, the category, levels and order link; a second Duplicate gives "(copy 2)". An employee's copy of an item whose category was archived leaves the category and the stock levels out, says so, and saves. Also: axe; no sideways scroll; no request leaves for the network.

**Implemented (2026-10-25):** journey 6, the member list for managers only, in `tests/e2e/journey-6-members.e2e.test.ts` (D-096), at both widths:
- a manager has Members in the navigation and sees the team with emails;
- an employee's navigation is Items only. Opening the members address shows only "Only managers can manage members." A watcher installed before the page loads records whether a member's name, an email, "Team" or "Invite someone" ever appears (it never does), and no read is refused in the console (none is attempted);
- the manager promotes the employee: the employee's open page shows the team and the navigation gains Members, so the role still resolves from their own member document.

Also: axe; no sideways scroll; no request leaves for the network. `E2E_SHOTS=1` saves the screens the owner reviews to `coverage/e2e/shots/`.

Critical journeys (each runs on mobile and desktop viewports):
1. Sign up → verify (emulator) → create company → see trial banner/dashboard. Verified both by tapping "I've verified my email" and (journey 27, D-170) by the page noticing on focus with no tap, which must wait for a fresh ID token before onboarding reads anything.
2. Invite employee → accept in second browser context → employee sees inventory, cannot see manager screens/actions.
3. Manager creates categories/supplier/location/custom field/item with photo; employee adjusts stock; history shows entries; low-stock appears on dashboard and notification inbox.
4. Employee reports low stock; Follow-up is refused before the waiting period and accepted after (injected clock) and managers are notified; manager marks it **Ordered** with an arrival estimate; every user sees "Ordered" and the date on the item; an employee receives partially then completely; quantity, movements, and history are correct.
5. Import: upload sample xlsx → map → preview → commit → verify items, movements, summary notification, error report download.
6. Export (journey 29, D-173): a manager exports items and a year of stock history and the downloaded file reads back (a formula-like name kept as text, the unit cost, the note); an employee has no Export; after the trial ends (read-only) and from the suspended screen, the manager still exports.
7. Multi-company user switches companies; data never bleeds between them; removed member loses access on next action.
8. Accessibility sweep (axe) on key pages; keyboard-only completion of journey 3.
9. Terms (journey 28, D-171): sign-up only with the box ticked, recording the agreement; an account without one (Google-style, invitee) gets the accept screen first and an invitee still joins; a version bump asks again.
10. QR labels (journey 30, D-179): a signed-out employee opens a label's link, signs in and lands on the item with Update in view; another company's item, an archived one and a made-up ID show the same not-found; a manager downloads a one-page labels PDF.
11. Billing after a failed payment (journey 31, D-178 slice 6, no Stripe: seeded states): the manager's past-due banner with the date leads to the billing page (status, usage against Starter's limits, Manage billing); the employee sees no banner; after the grace period both are read-only and the manager's link says to update the card.
12. Tab switches (journey 36, D-206): with Firebase Auth's start-up check held 15 seconds (a stalled connection), the navigation, the account menu, Tools and Back open each page within 5 seconds in the same document, with no full-screen "Loading…" and one entitlement read per page opened from the frame (none on Back); a reload does wait for the check (the control); Settings with an unsaved edit still asks before a tab switch.

Staging **smoke suite** (post-deploy): sign-in, create item, adjust stock, read history, sign out — using a dedicated test company; cleaned up by a job.

---

## 10. Non-functional tests
- **Performance budgets:** item list of 1,000 items; adjust-stock round trip; import of 5,000 rows end-to-end time recorded in CI/nightly; Lighthouse CI thresholds on key pages (mobile).
- **Read-cost budgets:** emulator read counters assert max reads for dashboard load, item list page, item detail page; fail on regression.
- **Rules `get()` cost measurement** (R-06) recorded once in Phase 1 and re-checked when rules change: `tests/rules/rules-get-cost.test.ts` (D-060) runs in every emulator suite and writes `coverage/rules/get-cost.json`.
- **Resilience:** callable retry on network failure doesn't duplicate; emulator restarts mid-import resume.
- **Backup/restore drill** on staging before public launch (manual, documented).

---

## 11. CI/CD gates

| Stage | Checks |
|---|---|
| PR | install (frozen lockfile) → typecheck (strict) → lint (incl. import boundaries, no Admin SDK in `apps/web`; one TypeScript project per process at a 2 GB heap, D-112) → unit/component → emulator start → rules tests → functions integration → concurrency (small) → import tests → build web + functions → Playwright critical paths → bundle/read-cost budgets → `pnpm audit`/secret scan |
| Merge to `main` | all PR checks → deploy rules/indexes/functions to **staging** → staging smoke |
| **As built (`ci.yml`, D-172)** | Every push and PR: install → format check → typecheck → lint → unit/component → build. Then, only if those pass, the emulator suite (rules with coverage, functions integration) and the E2E journeys: **nightly** when `main` changed since the last passing nightly run, **on demand** (Actions → CI → Run workflow, always the full run), and on PRs that touch a path in `SLOW_PATHS`. Docs-only changes run nothing (D-123). Before a release: a run on demand on `main`, green. |
| Release | manual approval → deploy prod → prod smoke (read-only + test company) → monitor errors/budgets |

Flaky tests are quarantined **with an owner and a deadline**, never ignored.

---

## 12. Test data and environments
- Seed builders in `tests/fixtures` create companies, members, items, movements with deterministic IDs and a controllable clock. **Only synthetic data.**
- Emulator ports/config via `firebase.json`; tests never point at dev/staging/prod projects except the post-deploy smoke test using a dedicated service identity and test company.
- Time is injected (`Clock` interface) in shared/functions code so time-dependent logic is testable.

---

## 13. Definition of "tested" for reports
When completing a task, the AI/engineer must report: commands executed, their pass/fail counts, what was **not** run (e.g., Playwright, emulator-based tests when emulators unavailable), and any skipped/quarantined tests. Statements like "security rules verified" are only allowed after the rules test suite ran green in that session or CI.
