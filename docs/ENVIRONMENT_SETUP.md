# Pilotbin — Environment Setup

Status: **Draft v0.1 (2026-10-18) — instructions are untested; commands marked "verify" should be checked against current official docs/`--help` before use.** No cloud projects, repositories, or deployments exist yet.
Related: [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [TEST_STRATEGY](TEST_STRATEGY.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md)

> Never commit secrets, service-account keys, or real customer data. This document lists variable **names** only.

---

## 1. Required tools

| Tool | Version | Notes |
|---|---|---|
| Node.js | ≥ 22 LTS (22.22 was present in the planning sandbox) | Next.js (latest observed 16.4.x) requires ≥ 20.9; Functions runtime targets Node 22. Pin in `.nvmrc`/`engines`. |
| pnpm | 12.14.0 (pinned in `packageManager`; D-029) | Workspaces. Lifecycle scripts are opt-in via `allowBuilds` in `pnpm-workspace.yaml`. |
| Git | ≥ 2.40 | |
| Java (JDK) | 21 (present) | Required by Firebase emulators (Firestore/Storage). Verify the minimum for the pinned `firebase-tools`. |
| Firebase CLI (`firebase-tools`) | latest stable (15.x observed) | **Not installed in the planning sandbox.** Install as a dev dependency in the repo (`pnpm add -Dw firebase-tools`) and run via `pnpm exec firebase` to pin the version. |
| Google Cloud CLI (`gcloud`) | latest | For IAM, Workload Identity Federation, Secret Manager, backups. |
| Vercel CLI | optional | Vercel's Git integration is the default deploy path. |
| GitHub CLI (`gh`) | optional | Repo/secret/environment management. |
| Playwright browsers | via `pnpm exec playwright install` | Chromium + WebKit (for iOS-like checks). |
| Editor | any with ESLint/Prettier/TS support | |

Accounts: Google Cloud/Firebase (Blaze billing required for Functions, Secret Manager, Cloud Tasks), GitHub, Vercel. Later: Stripe, email provider, SMS provider, Apple Developer, Google Play.

---

## 2. Environments

| Environment | Firebase project (placeholder IDs) | Web | Purpose | Data |
|---|---|---|---|---|
| **local** | Emulator Suite (no cloud) | `localhost:3000` | Daily development, automated tests | Synthetic seed data |
| **dev** | `pilotbin-dev` | Vercel preview/dev or local pointing to dev | Shared integration playground | Synthetic only |
| **staging** | `pilotbin-staging` | Vercel Preview + `staging.<domain>` | Pre-release verification, E2E smoke, restore drills | Synthetic only (no real customers) |
| **prod** | `pilotbin-prod` | Vercel Production, `app.<domain>` | Customers | Real data — strictest access |

Rules: separate Firebase projects per environment; separate secrets; separate Stripe modes (test for local/dev/staging, live for prod); prod deploys only from CI after checks (D-019). Choose the **same region** everywhere: `northamerica-northeast2` (Toronto) pending U-001 — **Firestore location cannot be changed after creation.**

---

## 3. Environment variable names

### 3.1 Web app (`apps/web`) — public by design (no secrets!)
| Name | Example/Meaning |
|---|---|
| `NEXT_PUBLIC_APP_ENV` | `local` \| `dev` \| `staging` \| `prod` |
| `NEXT_PUBLIC_APP_URL` | Canonical URL of this deployment |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Firebase web API key (public; restrict by HTTP referrer in Google Cloud console) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | `<project>.firebaseapp.com` or custom auth domain |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | project id |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | default bucket |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | sender id |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | web app id |
| `NEXT_PUBLIC_FUNCTIONS_REGION` | `northamerica-northeast2` |
| `NEXT_PUBLIC_APP_CHECK_SITE_KEY` | reCAPTCHA Enterprise/Turnstile **site** key (public) |
| `NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN` | local/CI only; never in prod |
| `NEXT_PUBLIC_USE_EMULATORS` | `true` locally |
| `NEXT_PUBLIC_EMULATOR_HOST` | `127.0.0.1` |

**Read by code today** (Phase 1 task 1, validated by `apps/web/lib/env.ts`): `APP_ENV`, `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_APP_ID`, `FUNCTIONS_REGION`, `USE_EMULATORS`, `EMULATOR_HOST` (optional), `APP_CHECK_SITE_KEY` (required outside the emulator), all `NEXT_PUBLIC_`-prefixed. `APP_URL`, `FIREBASE_MESSAGING_SENDER_ID`, and `APP_CHECK_DEBUG_TOKEN` are planned and are added to `env.ts` and `.env.example` when first read. The `NEXT_PUBLIC_*` secret-name lint check below is planned, not yet implemented.

**Do not** define `FIREBASE_ADMIN_*`, `GOOGLE_APPLICATION_CREDENTIALS`, or any provider key in Vercel (D-003). CI lint fails on `NEXT_PUBLIC_*` names containing `SECRET`, `PRIVATE`, `TOKEN` (except the explicit debug-token exception for non-prod).

### 3.2 Cloud Functions — non-secret parameters (`defineString`/`.env.<project>` files kept out of git if they contain anything environment-specific)
| Name | Meaning |
|---|---|
| `APP_ENV` | environment label |
| `APP_BASE_URL` | used in invite/email links |
| `FUNCTIONS_REGION` | region constant |
| `STORAGE_BUCKET` | default bucket name |
| `SIGNED_URL_TTL_MINUTES` | default 10 (also in `platformConfig`) |
| `LOG_LEVEL` | `info` \| `debug` |

### 3.3 Cloud Functions — secrets (Secret Manager via `defineSecret`; bind per function)
| Name | Used by | Phase |
|---|---|---|
| `STRIPE_SECRET_KEY` | checkout/portal, webhook | P11 |
| `STRIPE_WEBHOOK_SECRET` | `stripeWebhook` | P11 |
| `EMAIL_PROVIDER_API_KEY` | email adapter | P12 |
| `SMS_PROVIDER_ACCOUNT_ID`, `SMS_PROVIDER_AUTH_TOKEN` | SMS adapter | P12 |
| `PUSH_*` (if a provider other than FCM) | push adapter | P12 |
| `AI_PROVIDER_API_KEY` | AI import | P14 |

### 3.4 CI/CD (GitHub Actions)
| Name | Kind | Notes |
|---|---|---|
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | repo/environment **variable** (identifier, not secret) | OIDC federation |
| `GCP_DEPLOY_SERVICE_ACCOUNT_STAGING` / `_PROD` | variables | least-privilege deployer SAs |
| `FIREBASE_PROJECT_ID_STAGING` / `_PROD` | variables | |
| `VERCEL_*` | only if deploying via CLI rather than Git integration | prefer Git integration |
| Environment protection | GitHub Environments `staging`, `production` with required reviewers for prod | |

No long-lived JSON service-account keys anywhere (SECURITY §7).

### 3.5 Local files
`.env.example` at the repo root (committed; names + placeholder values + a comment each) lists every variable the code reads. In Phase 0 those are only `GCLOUD_PROJECT` and the emulator hosts (`FIREBASE_EMULATOR_HUB`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_STORAGE_EMULATOR_HOST`), all set automatically by `firebase emulators:exec`, so no `.env` file is needed yet. When Phase 1 adds the §3.1/§3.2 variables, they go into `.env.example` as code starts reading them, and are copied to `apps/web/.env.local` / `functions/.env.local` (git-ignored), the files Next.js and the Functions emulator load.

---

## 4. Firebase setup (per cloud environment)

> Region is confirmed (`northamerica-northeast2`, U-001 resolved). Execute only after the owner approves project creation and billing.

1. **Create project** `pilotbin-<env>` (console or `gcloud projects create` + `firebase projects:addfirebase` — verify). Link a billing account (Blaze).
2. **Enable APIs:** Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Cloud Tasks, Cloud Scheduler, Secret Manager, Eventarc, Identity Toolkit (Auth), Firestore, Cloud Storage, App Check, reCAPTCHA Enterprise (if used).
3. **Firestore:** create the `(default)` database in **Native mode**, location `northamerica-northeast2` (verify availability) — e.g. `firebase firestore:databases:create "(default)" --location=northamerica-northeast2` (verify command in `firebase --help`). Enable **point-in-time recovery** and a **scheduled backup** policy for prod.
4. **Authentication:** enable Email/Password and Google; enable email enumeration protection; configure password policy; set authorized domains (prod/staging/local); customize email templates (sender, language). For product MFA for managers upgrade to Identity Platform — verify pricing/feature.
5. **Storage:** create the default bucket in the same region; set uniform bucket-level access; add **lifecycle rules** for `staging/` (1 day), `imports/` (30 days), `exports/` (7 days).
6. **App Check:** register the web app with reCAPTCHA Enterprise (or Turnstile via custom provider); start in **unenforced/monitor** mode, **enforce** for callables, Firestore, Storage before private beta.
7. **API key restrictions:** restrict the browser key by HTTP referrers (prod/staging/local) and to needed APIs.
8. **Service accounts/IAM:** use default runtime SAs initially; create dedicated SAs per function group when Stripe/notification functions arrive; grant `roles/secretmanager.secretAccessor` only on specific secrets; create a **deployer SA** for CI via Workload Identity Federation (GitHub OIDC).
9. **Budgets & alerts:** Cloud Billing budgets with alert thresholds (e.g., 50/90/100 %) per project; Firestore/Functions usage alerts; error-rate alerting.
10. **Audit logs:** enable Data Access audit logs for Firestore and Storage in **prod**.
11. **Seed config:** `node scripts/seed-config.mjs --project <id>` prints what it would write; add `--apply` to write `platformConfig/global` and `plans/trial` from `scripts/seed/config.json` (existing documents are skipped unless `--overwrite`). Locally, with the emulators running: `pnpm seed:emulator` (D-048).
12. **Operator scripts:** `pnpm operator extend-trial | suspend-company | unsuspend-company --project pilotbin-dev --company <id> --reason "…" [--until YYYY-MM-DD] [--apply]` (D-069; built from `functions/src/operator/` into `scripts/operator/dist/`, runbook §11). The broader set: `scripts/operator/*` (extend-trial, suspend-company, update-plan, seed-config) run locally or from a protected CI job using the owner's Google Cloud IAM identity (Application Default Credentials or service-account impersonation; no downloaded keys, no secrets in Vercel). They require an explicit `--project`, default to dry-run on prod, and write `operatorAuditLog` + the company `auditLog`. They are never exposed as callables and there is no admin claim to bootstrap (D-024).

Rules/indexes deploy: `pnpm exec firebase deploy --only firestore:rules,firestore:indexes,storage --project <alias>` (verify flags). Functions: `pnpm exec firebase deploy --only functions --project <alias>` after building the bundle.

---

## 5. Local development

```bash
# one-time
corepack enable                        # or install pnpm directly
pnpm install                           # frozen lockfile in CI
# no .env files needed in Phase 0; see .env.example and §3.5

# run everything locally
pnpm dev:emulators                     # build functions, then firebase emulators:start (firebase.json, demo-pilotbin)
pnpm seed:emulator                     # with the emulators running: seed platformConfig/global + plans/trial
pnpm dev:web                           # next dev; needs apps/web/.env.local (copy the web section of .env.example)
pnpm dev:web:cloud                     # next dev against pilotbin-dev; needs apps/web/.env.cloud.local (.env.example §3, incl. the App Check site key); see docs/CLOUD_DEV_RUNBOOK.md
pnpm dev:functions                     # tsup --watch for the bundled functions
DEV_ALLOWED_ORIGINS=<host>[,<host>…] pnpm dev:web   # optional: let a phone on your network load the dev server (below)

# checks
pnpm -w typecheck && pnpm -w lint && pnpm -w format:check && pnpm -w test
pnpm test:emulators                    # isolation check, build functions + the test probe, then rules + integration tests under emulators:exec (firebase.test.json, demo-pilotbin-test)
pnpm test:e2e                          # E2E journeys: builds the site for the TEST emulators, then system Chrome (playwright-core) under emulators:exec; needs Java 21 and Google Chrome (or CHROME_PATH)
```

**Opening the dev server from a phone (`DEV_ALLOWED_ORIGINS`):** Next.js blocks other hosts from the dev server's development resources. To open it from a phone on the same network, set `DEV_ALLOWED_ORIGINS` to a comma-separated list of the hosts the phone uses, such as your computer's LAN address or a `*.local` name. Set it in the shell or in `apps/web/.env.local` (gitignored), then restart `pnpm dev:web` (or `dev:web:cloud`). The dev server already listens on your network address; its start-up lines show it as **Network**.
- **Dev server only:** `apps/web/next.config.ts` passes the hosts to `allowedDevOrigins` only for the dev server, and only when the variable is set. Builds and the static export ignore it (tested in `apps/web/next-config.test.ts`).
- **Never commit a hostname or address:** keep the value in your shell or your local env file.
- **App Check on the phone (cloud-dev mode, D-095):** at a LAN address the phone can't get an App Check token (the reCAPTCHA key allows only `localhost`). For a phone test, use a **debug token**:
  1. **Register it:** Firebase console → App Check → Apps → the web app → ⋮ → **Manage debug tokens** → **Add debug token**. Name it `phone-test <date>`, generate the value, and copy it.
  2. **Store it only in `apps/web/.env.cloud.local`** (git-ignored), as `NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN=<the value>`. It is a credential: never in `.env.local`, the shell profile, a commit or a chat.
  3. **Restart** `pnpm dev:web:cloud`. The dev server (only) passes it to the App Check SDK before App Check starts. Builds never contain it, and the app refuses it for any project but `pilotbin-dev`.
  4. **Afterwards:** delete the token in the console (same page) and remove the line from `apps/web/.env.cloud.local`.

`test:emulators` runs `tests/rules` and `tests/integration` together for now, and leaves the Firestore rules coverage report in `coverage/rules/` (open `firestore-rules-coverage.html`; CI archives the folder, D-052); split into `test:rules`/`test:integration` once the suites are large enough to warrant it.

**Two emulator sets (D-051).** Dev and tests never share a port or a project, so both can run at once:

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

The config files are the source of truth; this table only mirrors them. `scripts/check-emulator-isolation.mjs` runs first in `pnpm test:emulators` and fails on any shared port or project (D-051). The test UI is off because dev UI + 1000 would be 5000, which macOS's AirPlay receiver normally holds. The web app connects to the dev ports by default (`apps/web/lib/firebase/setup.ts`, checked against `firebase.json` by a test); a build can target other emulators with `NEXT_PUBLIC_EMULATOR_AUTH_PORT`, `…_FIRESTORE_PORT` and `…_FUNCTIONS_PORT`, which the browser checks set from `firebase.test.json`. While both run, `pnpm test:emulators` rebuilds `functions/lib`, so the dev Functions emulator reloads once (same code). Both write the same `*-debug.log` files in the repo root.

Use `--import/--export-on-exit` for reproducible seed state if desired (synthetic data only).

**Emulator caveats:** Firestore Security Rules for Storage cross-service reads (`firestore.get`) require both emulators running; App Check is bypassed/debug-token locally; scheduled functions and Cloud Tasks need explicit local triggers (document the helper scripts in Phase 2/7); email verification links appear in the Auth emulator UI/log.

---

## 6. Vercel deployment

1. Import the GitHub repo; set **Root Directory** to `apps/web`; framework preset Next.js; install command `pnpm install --frozen-lockfile` (monorepo-aware; enable "Include source files outside of the Root Directory").
2. Environments:
   - **Preview** → staging Firebase project values (`NEXT_PUBLIC_*`).
   - **Production** → prod Firebase project values.
   - Development (`vercel dev`) → dev or emulators.
3. Set `NEXT_PUBLIC_*` variables only (§3.1). **No secrets.**
4. Domains: `app.<domain>` (prod), `staging.<domain>`; add them to Firebase Auth **authorized domains** and to the API key referrer allow-list.
5. Security headers in `vercel.json` (CSP incl. Firebase endpoints, HSTS, frame-ancestors none, nosniff, referrer policy, permissions policy) — Phase 0 task 8 / Phase 10. `next.config` `headers()` does not apply to a static export (D-042).
   - **Item photos (D-094) need:**
     - `img-src`: `'self' https://firebasestorage.googleapis.com blob:`. The photos and thumbnails are Storage download URLs; `blob:` is the Add item preview.
     - `connect-src`: `https://firebasestorage.googleapis.com`, for the uploads, next to the Firebase Auth, Firestore, Functions and App Check endpoints.
     - No `camera` permission: the photo picker is a file input, not `getUserMedia`, so `Permissions-Policy: camera=()` is fine.
     - Locally, the Storage emulator (`http://127.0.0.1:9199`) is only used in emulator mode; no CSP applies to `next dev`.
6. Branch protections: only `main` deploys to Production; PR previews are protected from indexing (`noindex`) and use staging data only.
7. There is one build profile: `next build` always produces a static export in `apps/web/out` (D-042). Vercel serves it as static output (set the output directory to `out`); Capacitor packages the same files.

---

## 7. CI/CD (GitHub Actions) outline
- `ci.yml` (PR): install → typecheck → lint → unit/component → start emulators → rules/integration/concurrency/import tests → build web + functions → Playwright critical paths → budgets → audit/secret scan.
- `deploy-staging.yml` (push to `main`): authenticate with OIDC → deploy rules/indexes → deploy functions → run staging smoke → (Vercel preview/production handled by Vercel Git integration).
- `deploy-prod.yml` (manual/tag, protected environment with reviewers): same steps to prod + prod smoke test.
- Pin third-party Actions to commit SHAs; set minimal `permissions:`; cache pnpm store.
- **As built (D-123):** `ci.yml` runs on pull requests and pushes to `main`, in two jobs: **checks** (install, typecheck, lint, format, unit tests, build) and **emulators-e2e** (the emulator suite, then the E2E journeys, on one runner; E2E runs even if the suite fails). It is skipped when a change touches only `docs/**`, except this file and TEST_STRATEGY.md (a test reads their ports tables). Cached across runs: the pnpm store (`setup-node`) and the Firebase emulator JARs (`actions/cache`, keyed on the firebase-tools version). No browser is downloaded: E2E uses the runner's Google Chrome (D-045). A newer run on the same branch cancels the older one.

---

## 8. Backup, restore, and operations
- Prod: PITR + scheduled backups to a separate location; test restore into staging **before launch** and quarterly.
- Runbooks to write by Phase 10: rotate secrets, disable a function/feature flag, suspend a company, restore from backup, handle a Stripe webhook outage, respond to a security report.
- Monitoring: Cloud Logging + Error Reporting; uptime check on a health callable/endpoint; dashboards for function errors/latency, Firestore reads/writes, Storage egress; budget alerts.

## 9. Later-phase provider setup (placeholders)
- **Stripe (P11):** products/prices per plan; Customer Portal configuration; webhook endpoint = deployed `stripeWebhook` function URL; test vs live keys per environment; Stripe CLI for local webhook forwarding.
- **Email (P12):** provider TBD (U-011): verified sending domain (SPF/DKIM/DMARC), templates, suppression handling.
- **Push (P12/P13):** FCM project config; APNs key uploaded to Firebase; Android SHA fingerprints; Capacitor push plugin.
- **SMS (P12):** provider account, sender registration (Canada/US rules), opt-in/opt-out handling.
- **Capacitor (P13):** Xcode/Android Studio toolchains, bundle IDs, signing, store listings, privacy manifests.

## 10. Troubleshooting (to be extended during Phase 0)
| Symptom | Likely cause / first check |
|---|---|
| Emulator fails to start Firestore/Storage | Java missing/old; port in use |
| Callable returns `unauthenticated` locally | Emulator Auth not connected (`NEXT_PUBLIC_USE_EMULATORS`), or token expired |
| `permission-denied` on reads | Missing membership doc in seed; rule `get()` path typo; query not provably within rules |
| `failed-precondition: index required` | Add composite index to `firestore.indexes.json` and deploy/restart emulator |
| Functions deploy can't resolve `@pilotbin/shared` | Functions not bundled; check tsup config (D-001, Spike A) |
| `Failed to find location of Firebase Functions SDK` | `functions.source` must be `functions` (the CLI looks for `node_modules/.bin/firebase-functions` there or at the repo root). Do **not** symlink `node_modules` into `lib/` — tsup `clean` follows it (D-001) |
| `ERR_PNPM_IGNORED_BUILDS` on install | A new dependency has a lifecycle script; decide and add it to `allowBuilds` in `pnpm-workspace.yaml` with a reason (D-029) |
| `requested "node" version "22" doesn't match your global version` | Expected when developing on Node 24; the emulator uses the host Node. Use `nvm use` (`.nvmrc` = 22) to match production |
| App Check errors locally | Set debug token or disable enforcement in emulator mode |
