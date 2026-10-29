# Pilotbin — AI Development Guide

Status: **Draft v0.1 (2026-10-18).** Instructions for AI coding assistants (and humans) working on Pilotbin. Keep this file short enough to be read at the start of every session; link out for detail.
Related: [PRODUCT_SPEC](PRODUCT_SPEC.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [SECURITY](SECURITY.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) · [TEST_STRATEGY](TEST_STRATEGY.md) · [DECISIONS](DECISIONS.md) · [ENVIRONMENT_SETUP](ENVIRONMENT_SETUP.md)

---

## 1. Start-of-session checklist
1. Read this guide, then the docs relevant to your task (spec → architecture → schema → security → plan phase).
2. Confirm the **current phase and task** in IMPLEMENTATION_PLAN.md. Work on **one slice** only.
3. Inspect the repo (`git status`, existing files) before creating anything. **Never overwrite existing work without asking.**
4. Check `DECISIONS.md` for open questions that affect your task; if the task depends on an unanswered **material** question (security, customer data, cost, product behavior), stop and ask. Otherwise choose a sensible default and record it.
5. Write a short plan (files to touch, tests to add) before editing.

## 2. Source-of-truth hierarchy
1. Explicit user instruction in the current session.
2. `docs/PRODUCT_SPEC.md` (behavior) → `docs/SECURITY.md` (invariants S-1…S-11) → `docs/DATABASE_SCHEMA.md` → `docs/ARCHITECTURE.md` → `docs/IMPLEMENTATION_PLAN.md`.
3. Code. If code and docs disagree, **stop and reconcile** — fix the doc or the code in the same change and say which you changed and why.

---

## 3. Repository conventions

**Layout:** see ARCHITECTURE §13. Monorepo: `apps/web`, `functions`, `packages/shared`, `firebase/`, `tests/`, `scripts/`, `docs/`.

**Language/tooling:** TypeScript **strict** everywhere (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`). No `any` (use `unknown` + schema parse). No `// @ts-ignore` without a linked justification comment. ESLint + Prettier enforced in CI.

**Naming:** `kebab-case` files/folders; `PascalCase` components/types; `camelCase` functions/variables; `SCREAMING_SNAKE` constants; Firestore field names `camelCase`; enum values `snake_case`; callable names `verbNoun` (`adjustStock`); collection names plural `camelCase`.

**Layering (enforced by lint rules where possible):**

| Layer | Location | May import | Must not |
|---|---|---|---|
| Presentation | `apps/web/features/*/components`, `components/*` | hooks, `components/ui`, shared types | contain business rules, call Firestore/callables directly |
| View logic/hooks | `features/*/hooks`, `features/*/queries`, `features/*/api` | `lib/firebase`, `lib/api`, shared | contain security decisions |
| Validation | `packages/shared/schemas` | zod | import Firebase |
| **Business rules** | `packages/shared/*` (pure) and `functions/src/features/*/service` | shared, repos | touch UI; read `Date.now()` directly (use `Clock`) |
| Data access (server) | `functions/src/features/*/repo`, `functions/src/core/repos` | firebase-admin | contain business decisions beyond persistence |
| Data access (client reads) | `apps/web/features/*/queries` | Firebase client SDK | write business data |
| Entry points | `functions/src/features/*/handlers`, `functions/src/index.ts` | wrapper + services | contain logic beyond wiring |

**Hard boundaries:** `apps/web` must **never** import `firebase-admin` or server-only modules; `packages/shared` must **never** import Firebase SDKs; authenticated app routes must stay **static-export compatible** (no Server Actions, route handlers, middleware auth) — ARCHITECTURE §10.

**Components:** small, single-purpose; no component over ~200 lines; compose from `components/ui`; semantic HTML first; every interactive element keyboard-accessible with an accessible name; forms with React Hook Form + shared Zod schema; visible loading, empty, and error states; mobile-first (≥ 360 px) with ≥ 44 px touch targets; no `dangerouslySetInnerHTML`.

**State/data:** Firestore snapshot/query hooks per feature; no global state library unless a decision is recorded; derive, don't duplicate; paginate lists; never attach unbounded listeners.

**Errors:** typed error codes from `packages/shared/errors`; server throws `HttpsError` with a stable machine code (`ENTITLEMENT_READ_ONLY`, `PLAN_LIMIT_EXCEEDED`, `STOCK_CONFLICT`, …); UI maps codes → user messages. Never leak internals or existence of other tenants.

**Dependencies:** add a dependency only with a stated reason in the PR/session summary; prefer platform APIs and existing deps; pin via lockfile; check current official docs and compatibility before use; no abandoned or unmaintained packages for security-sensitive work.

---

## 4. Coding rules (non-negotiable)

### Security & tenancy
1. **All business writes via trusted callables/functions** using the wrapper (`withCompanyContext`). Never add a client-side write path to business data. Never loosen rules to "make it work".
2. Never take `uid`, `role`, `planId`, entitlement, `createdBy`, `version`, or server-owned fields from client input.
3. Every ID in a payload (`itemId`, `supplierId`…) must be loaded from **the same company path** and verified to exist.
4. Every callable declares: **role requirement, entitlement class, input schema, audit behavior, idempotency behavior**, and is added to the operation manifest.
5. Entitlement is resolved on the server from stored state + timestamps via `resolveEntitlement(…, clock.now())`. Never trust or read `company.accessMode` for authorization.
6. Never write secrets, tokens, service-account files, or real customer data to code, docs, fixtures, logs, or tests. Use env var **names** only.
7. Uploaded files: use upload intents; validate server-side (magic bytes, limits); never evaluate spreadsheet formulas; sanitize exports.
8. Notifications are created only by server code; never call providers from browser code.

### Data integrity
9. Stock changes **only** via the stock service inside a Firestore **transaction**, writing the item and an **immutable movement** together, with idempotency (`requestId` → deterministic ID). Never update `quantity` anywhere else.
10. **Never update or delete** `stockMovements`, `auditLog`. Corrections are compensating movements.
11. Never add imported quantities to existing quantities unless the explicit `add` mode was chosen.
12. Don't assume unit conversion; quantities with different units are never combined.
13. Use `Timestamp`/server time; inject `Clock` for logic; never `new Date()` in business rules.
14. Bounded arrays only; unbounded collections → subcollections. Respect 500 writes/transaction and 1 MiB doc limits.
15. Don't delete customer data because of subscription state.
15a. **Roles are only `employee` and `manager`.** Do not introduce admin roles, custom claims, admin callables, or admin UI (D-024); operator tasks are IAM-authenticated scripts.
15b. **Movement notes** (D-086, replacing D-025): a stock movement may carry one optional `note` (plain single-line text, at most 200 characters). It is stored on the movement only: never copy it into audit entries, Activity, events or logs, and always render it as text. Add no other free-text field to movements.
15c. **Procurement state** (`items.procurement`, request status, history, delivery movement) changes only inside the request transactions (`reportLowStock`, `markOrdered`, `receiveItem`, …, and `archiveItem`'s close); never write `items.procurement` elsewhere. The item's `procurement.requestId` is the one-open-request-per-item guard (D-125): every request transaction reads and writes the item. Any member may report, follow up, receive and adjust stock; only managers order, reject, or edit arrival estimates.

### Firestore discipline
16. Every new query: check the index (`firestore.indexes.json`), the rule that permits it (queries must be provably allowed — rules are not filters), pagination, and expected read cost. Record the query pattern in DATABASE_SCHEMA §7.
17. Avoid hot documents (counters updated per request). Prefer `count()` aggregation for dashboards.
18. Prefer deterministic document IDs where idempotency matters; never use user-provided strings as IDs.

### Quality
19. Validate all external inputs with Zod (client forms **and** server). Share schemas.
20. Separate presentation, validation, business rules, data access. No duplicated business logic across web and functions — put it in `packages/shared`.
21. Don't over-abstract: no new framework, microservice, or generic "base" class without a recorded decision.
22. Comments explain *why*; code explains *what*. Keep functions small and cohesive.
23. Accessibility is part of "done" (labels, focus, contrast, keyboard, live regions for async results).

---

## 5. Safe change workflow

1. **Plan:** restate the goal, list files to change, identify risks (tenancy, entitlement, data integrity, cost). For schema/rules/security changes, write the plan to the user first.
2. **Tests first (or alongside):** write failing tests for business rules and negative security cases before/with implementation.
3. **Implement in order:** shared schemas/types → rules + indexes → functions (service/repo/handler) → UI → docs.
4. **Run checks locally:** `pnpm -w typecheck`, `pnpm -w lint`, `pnpm -w test` (+ emulator suites when touching rules/functions). If you cannot run something (e.g. emulators unavailable), say so explicitly.
5. **Review diff** against the PR checklist (§8). Look specifically for: new writes outside functions, missing entitlement class, missing audit, unvalidated inputs, unbounded queries, secret exposure.
6. **Update docs** impacted (schema, security, decisions, plan status).
7. **Report** (§9): files changed, tests run with results, what was *not* verified, follow-ups.

**Migrations/destructive actions:** never run against shared/prod projects without explicit user approval; require backup/export and rollback notes; additive-first.

**Do not** deploy, change cloud IAM, create/modify cloud projects, rotate keys, or send external messages unless the user explicitly asks in the current session.

---

## 6. Testing expectations
- Follow TEST_STRATEGY. Minimum per slice: unit tests for pure logic, rules tests for any rules change (including **negative** tests), the standard callable battery for each callable, concurrency test for any stock-affecting change, component/a11y tests for UI.
- Bug fix ⇒ regression test that fails before the fix.
- Tests use synthetic data and an injected clock; no network; deterministic.
- **Never claim code or rules are tested unless the tests were actually executed**; paste command and summary (counts) in your report. Distinguish "written" from "run" from "passing".

---

## 7. Things to ask the user before doing
- Anything touching: Firestore region/project creation, billing/payment provider setup, real customer data, production deployment, IAM, data deletion, retention policy, pricing/plan limits, legal/privacy text.
- Adding a dependency with network access to external services or any paid service.
- Changing a documented decision (DECISIONS.md) or invariant (SECURITY §1).
- Ambiguity that materially changes product behavior (e.g., who may export, what employees can see).

Otherwise: choose a sensible default, implement, and record it.

---

## 8. PR / review checklist

**Tenancy & authz**
- [ ] No client write to business data; rules still deny; rules tests updated
- [ ] All IDs validated within the same company path
- [ ] Role check via permission matrix; policy settings honored
**Entitlement & limits**
- [ ] Operation class declared and in manifest; plan limits enforced server-side
**Integrity**
- [ ] Stock changes via stock service + transaction + movement + idempotency
- [ ] No update/delete of immutable collections
- [ ] Audit entry written for auditable actions
**Validation & errors**
- [ ] Zod validation (unknown keys rejected); stable error codes; no data leakage
**Data & cost**
- [ ] Queries indexed, paginated, permitted by rules; read-cost considered
- [ ] No hot-document counters; bounded arrays
**Security hygiene**
- [ ] No secrets/PII in code, logs, fixtures; `NEXT_PUBLIC_*` contains no secrets
- [ ] Uploads/imports/exports follow SECURITY §6
**Quality**
- [ ] Tests added/updated and **run**; CI green
- [ ] Accessible, responsive, loading/empty/error states
- [ ] Docs updated; decisions recorded

---

## 9. Reporting format (end of every task)

```
## Summary
<1–3 sentences: what changed and why>

## Files changed
- path — what/why

## Tests
- Command: <exact command> → <pass/fail counts>
- Not run: <what and why>

## Decisions / assumptions
- <new defaults chosen; added to DECISIONS.md? yes/no>

## Risks / follow-ups
- <open issues, TODOs, questions for the owner>
```

---

## 10. Prompt templates

**Start a slice**
> Read `docs/AI_DEVELOPMENT_GUIDE.md` and the Phase N section of `docs/IMPLEMENTATION_PLAN.md`. Inspect the repo, then propose a short plan for task N.x (files, tests, risks). Wait for my approval before changing security rules, schema, or dependencies.

**Add a callable**
> Implement `<callableName>` per ARCHITECTURE §12. Declare role, entitlement class, input schema, audit, idempotency. Add it to the operation manifest and write the standard test battery plus feature tests. Run the tests and report results using the AI guide format.

**Change security rules**
> Update `firebase/firestore.rules` for `<path>`. First list the intended allow/deny matrix for all actors in SECURITY §4, write the rules tests (positive and negative), then implement. Run the rules suite in the emulator and show the result. Do not loosen any existing rule.

**Review mode**
> Review the diff against the PR checklist in the AI guide §8. Report violations by severity with file/line references. Do not make changes.

---

## 11. Common pitfalls (read before touching Firestore/Functions)
- Admin SDK ignores rules → authorize explicitly in code.
- Rules are not filters: a list query is allowed only if *every possible* result is allowed.
- `Date.now()`/`new Date()` in business logic makes entitlement tests flaky → use `Clock`.
- Transactions: all reads before writes; no side effects (emails, HTTP) inside; they may re-run.
- Triggers can fire more than once → make them idempotent with deterministic IDs.
- Floating-point quantities → use shared integer-scaled helpers.
- Don't query by `name`/`sku` exact casing → use `nameLower`/`skuLower`.
- Don't store secrets in `NEXT_PUBLIC_*` or Firestore.
- Next.js: keep authenticated routes client-rendered (D-010); don't add Server Actions there.
- Large imports: never one giant transaction; chunk, checkpoint, idempotent.
- Spreadsheet content is hostile: no formula evaluation; sanitize exports.

## 12. Maintaining this documentation set
Docs are code: update them in the same PR as behavior changes. Mark implemented sections with a status line (e.g., "Implemented in P3 — verified by tests X") only after tests pass. Keep unresolved questions in DECISIONS.md rather than hiding assumptions.
