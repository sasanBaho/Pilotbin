# CLAUDE.md

**[docs/AI_DEVELOPMENT_GUIDE.md](docs/AI_DEVELOPMENT_GUIDE.md) holds the rules for all work in this
repo.** Read it at the start of every session, then the docs it points to for your task. If this file
and the guide ever disagree, the guide wins.

## Before any commit

Run all of these and report the actual results (commands, pass/fail counts, and anything you could
not run):

```bash
pnpm -w typecheck
pnpm -w lint
pnpm -w format:check
pnpm -w test
pnpm -w build
pnpm -w test:emulators   # needs Java 21; starts and stops the Firebase emulators itself
pnpm -w test:e2e         # needs Java 21 and Google Chrome; E2E journeys against the test emulators only
```

Never commit or push unless the user asks.
