# Release runbook — production web (`pilotbin-prod`)

How the web app goes to `https://app.pilotbin.com` (D-141, D-147). Run by the owner, from this repo, with your own Firebase and gcloud logins; nothing here needs a key file, and no API key is ever typed, pasted or printed.

- **One source of truth:** `firebase/web-apps.json` holds each cloud project's public web config (project number, web app ID, App Check site key, auth domain, bucket, appEnv, appUrl, support email). The API key is recorded only as its SHA-256 fingerprint; `scripts/build-web.mjs` looks the key up from Firebase and refuses it unless it matches.
- **Always the project ID:** every command below says `--project pilotbin-prod`, never the `.firebaserc` alias `prod`.
- **The proof line:** each step ends with the line it must print. If it prints anything else, stop: do not go on to the next step.
- Functions, rules and indexes have their own steps per slice (CLOUD_DEV_RUNBOOK); this runbook is the web app, plus the public-callable check (§3) after any functions deploy.

---

## 1. Deploy the web app

### 1.1 The commit

```bash
git switch main && git pull --ff-only
git status --short
git rev-parse HEAD
```

**Proof:** `git status --short` prints nothing, and `git rev-parse HEAD` is the commit you mean to release. `build-web` refuses uncommitted changes under `apps/web`, `packages/shared` or `firebase/`, and any commit not already on `origin/main`; there is no override.

### 1.2 The live site as it is now

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com --live-only
```

**Proof:** `check-hosting-build: https://app.pilotbin.com is a pilotbin-prod build`, after the live config listed row by row. Keep this output: it is what "working" looks like, and what §2 returns to.

If it says `is NOT a good pilotbin-prod build`, the live site is already wrong: roll back first (§2).

### 1.3 Firebase still agrees with the file (optional, after any console change)

```bash
node scripts/build-web.mjs --project pilotbin-prod --print-entry
```

**Proof:** every row `same`. A `DIFFERENT` row means the web app or its key changed in Firebase: fix `firebase/web-apps.json` in a commit of its own before building.

### 1.4 Build

```bash
node scripts/build-web.mjs --project pilotbin-prod
```

It checks the commit (§1.1), looks up the API key and checks its fingerprint, builds with every `NEXT_PUBLIC_*` value from the file (nothing from your shell or `apps/web/.env*`; emulators off; no App Check debug token), then runs the predeploy check.

**Proof:**

```
build-web: apps/web/out is pilotbin-prod's build of <sha> (app 1:517494891946:web:0998189a5619af3dbaf7d3, site key 6LdoPQ0uAAAAAJWrFU-i-ir4Akj500DFclUWPAD0, API key sha256 8cb651a54c7f…)
```

The check also prints `ignored 1 unknown 6L… string(s) … 6LFFBIICFFBqBqBFBBiBFFBIICFFBQQ6BFFBkCkC`: minified code shaped like a site key. Only the site keys in `firebase/web-apps.json` are checked; an unknown API key or web app ID is refused.

### 1.5 Same config as the live site

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
```

**Proof:** every row `same`, then `check-hosting-build: apps/web/out holds the same config as https://app.pilotbin.com`. Any `DIFFERENT` row stops the release (unless the release is meant to change that value, e.g. a new support email, and the file's commit says so).

### 1.6 Deploy

```bash
pnpm exec firebase deploy --only hosting --project pilotbin-prod
```

The predeploy hook runs the same check first and stops the deploy on any problem.

**Proof:** `check-hosting-build: apps/web/out is a build for pilotbin-prod (…)`, then `✔  Deploy complete!`.

### 1.7 After

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
```

**Proof:** every row `same` and `apps/web/out holds the same config as https://app.pilotbin.com`: the live site is now this build's config.

Then on a phone, in a fresh private tab: open `https://app.pilotbin.com`, sign in, open Items. **Proof:** the list loads, and there is no `appCheck/recaptcha-error` (or any App Check error) in the page (with remote debugging, in the console). If anything fails, roll back (§2) at once.

---

## 2. Roll back

### 2.1 From the console (fastest; no build)

Firebase console → `pilotbin-prod` → Hosting → the site → **Release history** → the last good release → **⋯ → Rollback**.

**Proof:**

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com --live-only
```

prints `https://app.pilotbin.com is a pilotbin-prod build`, with the same rows as §1.2. Then the phone check of §1.7.

### 2.2 From a commit (if the console has no good release left)

```bash
git switch --detach <last good sha>
node scripts/build-web.mjs --project pilotbin-prod
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
pnpm exec firebase deploy --only hosting --project pilotbin-prod
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
git switch main
```

The good commit is already on `origin/main`, so `build-web` accepts it. **Proof:** the same lines as §1.4–§1.7. (The comparison before the deploy may show `DIFFERENT` rows while the live site is the bad release: that is expected there, and only there.)

Nothing stored changes either way: the web app holds no data.

---

## 3. Every callable is public

Callables are Cloud Run services that must allow `allUsers` to invoke them (`roles/run.invoker`); App Check and the callable wrapper are what protect them. The scheduled jobs are private. Run after every functions deploy to `pilotbin-prod`:

```bash
for s in $(gcloud run services list --project pilotbin-prod --region northamerica-northeast2 --format='value(metadata.name)'); do
  gcloud run services get-iam-policy "$s" --project pilotbin-prod --region northamerica-northeast2 \
    --flatten=bindings --filter='bindings.role=roles/run.invoker AND bindings.members:allUsers' \
    --format='value(bindings.role)' | grep -q . || echo "PRIVATE: $s"
done
```

**Proof:** exactly these two lines, in any order, and nothing else:

```
PRIVATE: integritycheck
PRIVATE: sweeptrials
```

Any other `PRIVATE:` service is a callable the app cannot reach (its calls fail as `unauthenticated` or `internal`): redeploy that function (`pnpm exec firebase deploy --only functions:<name> --project pilotbin-prod`) and run the loop again. If `integritycheck` or `sweeptrials` is missing from the output, it has been made public: stop and tell me before anything else.

---

## 4. Adding a project (staging)

`pilotbin-staging` has no entry yet, so the check refuses any deploy there. Once its web app and App Check key exist: `node scripts/build-web.mjs --project pilotbin-staging --print-entry` lists Firebase's values; add the entry (with `appCheckSiteKey` from App Check → Apps) in a commit of its own, and `--print-entry` again until every row is `same`.
