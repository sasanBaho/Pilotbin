# Pilotbin

Pilotbin is a multi-tenant inventory management SaaS for small businesses such as print shops,
sign makers, workshops, and small warehouses. It helps them track materials, prevent unexpected
shortages, and organize purchasing: as easy as a spreadsheet, but with history, alerts, and
purchasing. See [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md).

**Status:** Phase 0 (foundations). The repo has the toolchain, deny-all Firebase rules, and a `ping`
function. No product features yet. Progress is tracked in
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Prerequisites

| Tool         | Version                    | Notes                                                                                                                         |
| ------------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Node.js      | 22 (see `.nvmrc`)          | Matches the Cloud Functions runtime. `nvm use` picks it up.                                                                   |
| pnpm         | 12.14.0                    | Pinned in `package.json` (`packageManager`); `corepack enable` installs it.                                                   |
| Java         | 21                         | Required by the Firestore and Storage emulators.                                                                              |
| Firebase CLI | 15.34.0 (`firebase-tools`) | Installed as a dev dependency; the scripts use it, so no global install is needed. Run it directly with `pnpm exec firebase`. |

## Install

```bash
pnpm install
```

CI uses `pnpm install --frozen-lockfile`. Dependency install scripts are opt-in through
`allowBuilds` in `pnpm-workspace.yaml`; a new dependency that needs one fails the install until it
is reviewed (see D-029 in [docs/DECISIONS.md](docs/DECISIONS.md)).

For `pnpm dev:web`, copy the web section of [`.env.example`](.env.example) into `apps/web/.env.local`
(the placeholders work with the emulators). `.env.example` lists every variable the project reads
and where each one is loaded from.

## Run

```bash
pnpm dev:emulators    # build functions, start the Firebase emulators (UI at http://127.0.0.1:4000)
pnpm seed:emulator    # in a second terminal: seed platformConfig/global and plans/trial
pnpm dev:web          # Next.js dev server at http://localhost:3000 (emulators, apps/web/.env.local)
pnpm dev:web:cloud    # the same against the real pilotbin-dev project (apps/web/.env.cloud.local, D-053)
pnpm dev:functions    # rebuild the functions bundle on change
```

The emulators always run as `demo-` projects, which cannot reach real cloud services. The dev
emulators and the test emulators are separate (D-051), so you can keep `pnpm dev:emulators` running
while `pnpm -w test:emulators` runs:

| Emulator            | Dev (`pnpm dev:emulators`)                | Tests (`pnpm test:emulators`)                         |
| ------------------- | ----------------------------------------- | ----------------------------------------------------- |
| Config file         | `firebase.json`                           | `firebase.test.json`                                  |
| Project ID          | `demo-pilotbin` (`.firebaserc` `default`) | `demo-pilotbin-test` (`.firebaserc` `emulator-tests`) |
| Auth                | 9099                                      | 10099                                                 |
| Firestore           | 8080                                      | 9080                                                  |
| Firestore websocket | 9150                                      | 10150                                                 |
| Functions           | 5001                                      | 6001                                                  |
| Storage             | 9199                                      | 10199                                                 |
| Eventarc            | 9299                                      | 10299                                                 |
| Cloud Tasks         | 9499                                      | 10499                                                 |
| Hub                 | 4400                                      | 5400                                                  |
| Logging             | 4500                                      | 5500                                                  |
| Emulator UI         | 4000                                      | off                                                   |

The config files are the source of truth; this table only mirrors them. `scripts/check-emulator-isolation.mjs` runs first in `pnpm test:emulators` and fails on any shared port or project (D-051).

Emails (verification, password reset) are not sent: open the link from the Auth emulator in the
Emulator UI at http://127.0.0.1:4000/auth or from the emulator's log. "Continue with Google" shows
the emulator's fake account picker; real Google sign-in needs the cloud project.

## Test and build

```bash
pnpm -w typecheck       # strict TypeScript in every package
pnpm -w lint            # ESLint, including import-boundary rules
pnpm -w format:check    # Prettier
pnpm -w test            # unit tests (no emulators needed)
pnpm -w build           # Next.js build and functions bundle
pnpm -w test:emulators  # rules tests and functions smoke tests under the emulators (needs Java);
                        # writes the Firestore rules coverage report to coverage/rules/
pnpm -w test:e2e        # E2E journeys in system Chrome against the TEST emulators only
                        # (needs Java and Google Chrome, or CHROME_PATH)
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these on every pull request
and on pushes to `main`, in two jobs: the checks, and the emulator suite then E2E on one runner. A
change to `docs/` alone runs nothing, except `docs/ENVIRONMENT_SETUP.md` and `docs/TEST_STRATEGY.md`,
whose ports tables a test reads (D-123).

## Repository map

```
apps/web/          Next.js app (UI only; a Firebase client, never firebase-admin)
functions/         Cloud Functions (2nd gen), bundled with tsup; packages/shared is inlined
packages/shared/   Pure TypeScript shared by web and functions: Zod schemas, types, business rules
firebase/          Firestore and Storage rules, Firestore indexes
scripts/          Seed and operator scripts (seed-config.mjs + seed/config.json)
tests/             Emulator suites: rules/ (security rules) and integration/ (functions)
docs/              Product, architecture, security, and process documentation
.github/workflows/ CI
firebase.json      Emulator ports and deploy config; .firebaserc holds project aliases
firebase.test.json Same plus the TEST-ONLY probe codebase; used only by test:emulators (D-047)
```

The full target layout is in [docs/ARCHITECTURE.md §13](docs/ARCHITECTURE.md).

## Documentation

- [AI_DEVELOPMENT_GUIDE](docs/AI_DEVELOPMENT_GUIDE.md): rules for all work in this repo (people and AI assistants)
- [PRODUCT_SPEC](docs/PRODUCT_SPEC.md): what the product does
- [ARCHITECTURE](docs/ARCHITECTURE.md): system design and directory tree
- [DATABASE_SCHEMA](docs/DATABASE_SCHEMA.md): Firestore data model
- [SECURITY](docs/SECURITY.md): security invariants and rules strategy
- [IMPLEMENTATION_PLAN](docs/IMPLEMENTATION_PLAN.md): phases and current status
- [TEST_STRATEGY](docs/TEST_STRATEGY.md): what is tested and how
- [DECISIONS](docs/DECISIONS.md): decisions and open questions
- [ENVIRONMENT_SETUP](docs/ENVIRONMENT_SETUP.md): tools, environments, variables, deployment
