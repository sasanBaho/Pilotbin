# Release runbook — staging and production

How the web app goes to its two Firebase Hosting sites (D-141, D-147, D-149). Run by the owner, from this repo, with your own Firebase and gcloud logins; nothing here needs a key file, and no API key is ever typed, pasted or printed.

| Site | Firebase project | Data |
|---|---|---|
| **Staging:** `https://staging.pilotbin.com` (also `pilotbin-dev.web.app`) | `pilotbin-dev` | dev's data (synthetic; the cloud checks make and delete their own test companies in it) |
| **Production:** `https://app.pilotbin.com` | `pilotbin-prod` | customers' data |

- **CI green on demand first (D-172):** before cutting any release (web, site, functions, rules or indexes, staging or production), run CI on `main`: GitHub → Actions → **CI** → **Run workflow** → branch `main` → **Run workflow**. Wait until both jobs are green on the commit you will release ("Typecheck, lint, unit tests, build" and "Emulator suite, then E2E journeys"). Pushes to `main` no longer run the emulator suite or E2E; this run does. If it fails, stop: no release from that commit.
- **Staging first, every time:** every web change goes to staging (§1) and passes its phone check there before the same commit goes to production (§2).
- **One source of truth:** `firebase/web-apps.json` holds each project's public web config (project number, web app ID, App Check site key, auth domain, bucket, appEnv, appUrl, support email). The API key is recorded only as its SHA-256 fingerprint; `scripts/build-web.mjs` looks the key up from Firebase and refuses it unless it matches. Staging is `pilotbin-dev`'s entry (`appUrl` `https://staging.pilotbin.com`).
- **Builds only through `scripts/build-web.mjs`:** never a hand-typed script, and never `NEXT_PUBLIC_*` values exported by hand. `~/pilotbin-staging-build.sh` (used to set staging up) must not be used again; §5 deletes it.
- **Always the project ID:** every command below says `--project pilotbin-dev` or `--project pilotbin-prod`, never the `.firebaserc` aliases `dev` or `prod` (there is no `staging` alias: staging is `pilotbin-dev`).
- **One build at a time:** `apps/web/out` holds one build. A staging build cannot go to production, or the reverse: the predeploy check refuses it, naming each value that is the other project's (web app ID, API key, App Check site key, auth domain, bucket, appEnv, appUrl, support email), and `--live` refuses to compare a build with the other project's site.
- **The proof line:** each step ends with the line it must print. If it prints anything else, stop: do not go on to the next step.
- Functions, rules and indexes go to `pilotbin-dev` by each slice's steps (CLOUD_DEV_RUNBOOK) and to `pilotbin-prod` by §8 (D-167); this runbook is also the web app, the public-callable check (§4) after any functions deploy and the TTL check (§7.0 step 4) after any `firestore:indexes` deploy.

---

## 1. Deploy the web app to staging (`pilotbin-dev`)

### 1.1 The commit

```bash
git switch main && git pull --ff-only
git status --short
git rev-parse HEAD
```

**Proof:** `git status --short` prints nothing, and `git rev-parse HEAD` is the commit you mean to release. `build-web` refuses uncommitted changes under `apps/web`, `packages/shared` or `firebase/`, and any commit not already on `origin/main`; there is no override.

### 1.2 Staging as it is now

```bash
node scripts/check-hosting-build.mjs --project pilotbin-dev --live https://staging.pilotbin.com --live-only
```

**Proof:** `check-hosting-build: https://staging.pilotbin.com is a pilotbin-dev build`, after the live config listed row by row (`appUrl: https://staging.pilotbin.com`, `appEnv: dev`, `supportEmail: (none)`). Keep this output for §3.

If it says `is NOT a good pilotbin-dev build`, staging is already wrong: roll it back first (§3.1).

### 1.3 Firebase still agrees with the file (optional, after any console change)

```bash
node scripts/build-web.mjs --project pilotbin-dev --print-entry
```

**Proof:** every row `same`. A `DIFFERENT` row means the web app or its key changed in Firebase: fix `firebase/web-apps.json` in a commit of its own before building.

### 1.4 Build

```bash
node scripts/build-web.mjs --project pilotbin-dev
```

It checks the commit (§1.1), looks up the API key and checks its fingerprint, builds with every `NEXT_PUBLIC_*` value from `pilotbin-dev`'s entry (nothing from your shell or `apps/web/.env*`, so not the `pnpm dev:web:cloud` values; emulators off; no App Check debug token), then runs the predeploy check.

**Proof:**

```
build-web: apps/web/out is pilotbin-dev's build of <sha> for https://staging.pilotbin.com (app 1:585833052930:web:5c01a989371955dd1e201b, site key 6LdoHfctAAAAAEhoWBZYuixS5206mjWAZ4F3uMCV, API key sha256 f638b2b3399a…)
```

The check may also print `ignored N unknown 6L… string(s)`: minified code shaped like a site key. Only the site keys in `firebase/web-apps.json` are checked.

### 1.5 Same config as staging

```bash
node scripts/check-hosting-build.mjs --project pilotbin-dev --live https://staging.pilotbin.com
```

**Proof:** every row `same`, then `check-hosting-build: apps/web/out holds the same config as https://staging.pilotbin.com`. Any `DIFFERENT` row stops the release (unless the release is meant to change that value and the file's commit says so).

### 1.6 Deploy

```bash
pnpm exec firebase deploy --only hosting --project pilotbin-dev
```

The predeploy hook runs the same check first and stops the deploy on any problem.

**Proof:** `check-hosting-build: apps/web/out is a build for pilotbin-dev at https://staging.pilotbin.com (…)`, then `✔  Deploy complete!`.

### 1.7 After

```bash
node scripts/check-hosting-build.mjs --project pilotbin-dev --live https://staging.pilotbin.com
```

**Proof:** every row `same` and `apps/web/out holds the same config as https://staging.pilotbin.com`.

Then on a phone, in a fresh private tab: open `https://staging.pilotbin.com`, sign in, open Items, and run the change's own phone check (CLOUD_DEV_RUNBOOK, the slice's section). **Proof:** the list loads, there is no `appCheck/recaptcha-error` (or any App Check error), and the change's check passes. If anything fails, roll staging back (§3.1) and stop: production waits.

---

## 2. Deploy the web app to production (`pilotbin-prod`)

### 2.0 Staging first

The commit you release passed §1 on staging, phone check included, and is still `HEAD` (`git rev-parse HEAD` is the `<sha>` of §1.4's proof line). If staging was not done for this commit, do §1 first.

### 2.1 The commit

```bash
git status --short
git rev-parse HEAD
```

**Proof:** nothing uncommitted, and the same commit as staging's §1.4.

### 2.2 The live site as it is now

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com --live-only
```

**Proof:** `check-hosting-build: https://app.pilotbin.com is a pilotbin-prod build`, after the live config listed row by row. Keep this output: it is what "working" looks like, and what §3.2 returns to.

If it says `is NOT a good pilotbin-prod build`, the live site is already wrong: roll back first (§3.2).

### 2.3 Firebase still agrees with the file (optional, after any console change)

```bash
node scripts/build-web.mjs --project pilotbin-prod --print-entry
```

**Proof:** every row `same`.

### 2.4 Build

`apps/web/out` still holds staging's build: build again for production.

```bash
node scripts/build-web.mjs --project pilotbin-prod
```

**Proof:**

```
build-web: apps/web/out is pilotbin-prod's build of <sha> for https://app.pilotbin.com (app 1:517494891946:web:0998189a5619af3dbaf7d3, site key 6LdoPQ0uAAAAAJWrFU-i-ir4Akj500DFclUWPAD0, API key sha256 8cb651a54c7f…)
```

The check also prints `ignored 1 unknown 6L… string(s) … 6LFFBIICFFBqBqBFBBiBFFBIICFFBQQ6BFFBkCkC`: minified code shaped like a site key. An unknown API key or web app ID is refused.

### 2.5 Same config as the live site

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
```

**Proof:** every row `same`, then `check-hosting-build: apps/web/out holds the same config as https://app.pilotbin.com`. Any `DIFFERENT` row stops the release (unless the release is meant to change that value, e.g. a new support email, and the file's commit says so).

### 2.6 Deploy

```bash
pnpm exec firebase deploy --only hosting --project pilotbin-prod
```

The predeploy hook runs the same check first and stops the deploy on any problem (a staging build left in `apps/web/out` is refused here).

**Proof:** `check-hosting-build: apps/web/out is a build for pilotbin-prod at https://app.pilotbin.com (…)`, then `✔  Deploy complete!`.

### 2.7 After

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
```

**Proof:** every row `same` and `apps/web/out holds the same config as https://app.pilotbin.com`: the live site is now this build's config.

Then on a phone, in a fresh private tab: open `https://app.pilotbin.com`, sign in, open Items. **Proof:** the list loads, and there is no `appCheck/recaptcha-error` (or any App Check error) in the page (with remote debugging, in the console). If anything fails, roll back (§3.2) at once.

---

## 3. Roll back

Nothing stored changes either way: the web app holds no data.

### 3.1 Staging

Firebase console → `pilotbin-dev` → Hosting → the site → **Release history** → the last good release → **⋯ → Rollback**.

**Proof:**

```bash
node scripts/check-hosting-build.mjs --project pilotbin-dev --live https://staging.pilotbin.com --live-only
```

prints `https://staging.pilotbin.com is a pilotbin-dev build`, with the same rows as §1.2. Then the phone check of §1.7.

### 3.2 Production, from the console (fastest; no build)

Firebase console → `pilotbin-prod` → Hosting → the site → **Release history** → the last good release → **⋯ → Rollback**.

**Proof:**

```bash
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com --live-only
```

prints `https://app.pilotbin.com is a pilotbin-prod build`, with the same rows as §2.2. Then the phone check of §2.7.

### 3.3 From a commit (if the console has no good release left)

For production (for staging, the same with `pilotbin-dev` and `https://staging.pilotbin.com`):

```bash
git switch --detach <last good sha>
node scripts/build-web.mjs --project pilotbin-prod
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
pnpm exec firebase deploy --only hosting --project pilotbin-prod
node scripts/check-hosting-build.mjs --project pilotbin-prod --live https://app.pilotbin.com
git switch main
```

The good commit is already on `origin/main`, so `build-web` accepts it. **Proof:** the same lines as §2.4–§2.7. (The comparison before the deploy may show `DIFFERENT` rows while the live site is the bad release: that is expected there, and only there.)

---

## 4. Every callable is public

Callables are Cloud Run services that must allow `allUsers` to invoke them (`roles/run.invoker`); App Check and the callable wrapper are what protect them. The scheduled jobs are private. Run after every functions deploy to `pilotbin-prod` (and to `pilotbin-dev` with `--project pilotbin-dev`, since staging uses its functions):

```bash
for s in $(gcloud run services list --project pilotbin-prod --region northamerica-northeast2 --format='value(metadata.name)'); do
  gcloud run services get-iam-policy "$s" --project pilotbin-prod --region northamerica-northeast2 \
    --flatten=bindings --filter='bindings.role=roles/run.invoker AND bindings.members:allUsers' \
    --format='value(bindings.role)' | grep -q . || echo "PRIVATE: $s"
done
```

**Proof, in both projects** (`pilotbin-prod` since the 07caeb3 release, D-167): exactly these three lines, in any order, and nothing else:

```
PRIVATE: importchunk
PRIVATE: integritycheck
PRIVATE: sweeptrials
```

(`importchunk` since D-153: the import commit's Cloud Tasks function, which only its queue invokes.) `PRIVATE: importchunk` only says `allUsers` can't call it; it doesn't say the queue can. That is §8.6's invoker check.

`joinwaitlist` and `sendcontactmessage` (the marketing site's forms) are public like every callable, and are the only ones a visitor calls without signing in.

**Once the D-180 email functions are deployed** (`dispatchNotifications`, `resendWebhook`), the proof is **four** lines: the three above plus `PRIVATE: dispatchnotifications` (the email dispatcher, a scheduled job). `resendwebhook` is **public by design** like `stripewebhook` below (Resend sends no token; the Svix signature on the raw body is its only protection): if it appears as `PRIVATE:`, bounces and complaints go unrecorded, so redeploy it (`--only functions:resendWebhook`). If `dispatchnotifications` is missing from the output, it has been made public: stop and tell me.

**Once the D-180 SMS functions are deployed** (S1–S3), `twilioinbound` is also **public by design** (Twilio sends no token; its `X-Twilio-Signature` is its only protection) and must not appear as `PRIVATE:`; the four SMS callables are public like every callable. The proof stays the same `PRIVATE:` lines. Turning texts on is CLOUD_DEV_RUNBOOK §72.

`stripewebhook` (D-178) is **public by design** and is not a callable: Stripe sends no Firebase token or App Check, so the signature on the raw body is its only protection. It must **not** appear as `PRIVATE:`. If it does, every Stripe delivery fails with 403, Stripe keeps retrying (3 days in live mode), and payments go unrecorded: redeploy it (`--only functions:stripeWebhook`) and run the loop again.

Any other `PRIVATE:` service is a callable the app cannot reach (its calls fail as `unauthenticated` or `internal`): redeploy that function (`pnpm exec firebase deploy --only functions:<name> --project pilotbin-prod`) and run the loop again. If `integritycheck` or `sweeptrials` is missing from the output, or `importchunk` is missing, it has been made public: stop and tell me before anything else.

---

## 5. Retire the hand-typed staging script (once)

`~/pilotbin-staging-build.sh` built staging by hand, the way the D-147 incident build was made. After the first staging deploy through §1 has passed §1.7:

```bash
rm ~/pilotbin-staging-build.sh
ls ~/pilotbin-*.sh
```

**Proof:** `ls` says `No such file or directory` (or lists no build script). Do not keep a copy: if a build ever needs a value that `firebase/web-apps.json` does not hold, add it to the entry in a commit.

---

## 6. Adding a project

A project with no entry in `firebase/web-apps.json` is refused by name. A separate staging project (`pilotbin-staging`) does not exist today (D-149); if one is made, add it to `.firebaserc` first. If one is ever made: `node scripts/build-web.mjs --project <project id> --print-entry` lists Firebase's values; add the entry (with `appCheckSiteKey` from App Check → Apps, and its `appUrl`) in a commit of its own, and `--print-entry` again until every row is `same`.

---

## 7. The marketing site (`www.pilotbin.com`)

The site (`apps/site`, docs/design/marketing-site.md) has its own Hosting configs, `firebase.site.json` (`pilotbin-prod-marketing`) and `firebase.site.dev.json` (`pilotbin-dev-marketing`); the app's `firebase.json` and §1–§6 do not change. Every command names the project and the config, never an alias. A site deploy never builds: `scripts/check-site-build.mjs` (its predeploy hook) refuses anything but a cloud build for the project deployed to.

### 7.0 Once per project, before the first deploy (owner)

1. **The site's web app.** Dev first, then prod. Only public values go in the repo; the API key itself is never printed or committed.
   - **a. The Hosting site** (once; skip if it exists): Firebase console → the project → Build → Hosting → **Add another site** → `pilotbin-dev-marketing` (dev) or `pilotbin-prod-marketing` (prod).
   - **b. The web app:** Project settings (gear) → General → Your apps → **Add app** → Web (`</>`) → nickname `Pilotbin site`, "Also set up Firebase Hosting" unticked → **Register app** → skip the snippet → **Continue to console**. Note its App ID (`1:…:web:…`).
   - **c. The reCAPTCHA Enterprise key:** Google Cloud console, the same project → Security → **reCAPTCHA** → **Create key** → name `Pilotbin site (dev)` or `(prod)`, platform **Web**, no checkbox challenge. Domains: `pilotbin-dev-marketing.web.app` (dev; its preview channels send no forms, so none is listed), or `www.pilotbin.com` (prod). A key takes exact hosts, not `*`: prod's preview host (`pilotbin-prod-marketing--preview-<hash>.web.app`) is added in §7.4, once the channel exists; the channel keeps that host when it is deployed again. **Create**, and note the key ID (public: the entry's `appCheckSiteKey`).
   - **d. App Check:** Firebase console → Build → App Check → **Apps** → `Pilotbin site` → **reCAPTCHA Enterprise** → paste the key ID, keep the default token TTL → **Save**. Nothing changes on the **APIs** tab: the forms enforce App Check in their own code.
   - **e. The API key's referrers:** Cloud console → APIs & Services → **Credentials** → the browser key ("auto created by Firebase"). If its application restriction is **Websites**, add `https://pilotbin-dev-marketing.web.app/*` (dev) or `https://www.pilotbin.com/*` (prod) and **Save** (App Check's token exchange sends the key). Its API restrictions must allow the **Firebase App Check API**. Which key: in dev the site shares the app's browser key; **in prod the site has its own browser key**, created when the site's web app was registered and separate from the app's (`site-apps.json`'s `apiKeySha256` differs from `web-apps.json`'s). Change the site's key there, and leave the app's key and its referrers as they are.
   - **The entry:** `node apps/site/scripts/build.mjs --project pilotbin-dev --print-entry --app <App ID>` looks the app up with your CLI login and prints its public values, the key only as its SHA-256 (the same fingerprint as the project's entry in `web-apps.json` in dev, a different one in prod), and a draft entry. Add it to `firebase/site-apps.json` with `appCheckSiteKey` set to the key ID, in a commit of its own: `projectNumber`, `appId`, `apiKeySha256`, `appCheckSiteKey`, `storageBucket`.

   **Proof:** `node apps/site/scripts/build.mjs --project pilotbin-dev --print-entry` (no `--app` once the entry exists; no commit or push needed) shows `same` on all six rows and exits 0; App Check → Apps shows `Pilotbin site` with reCAPTCHA Enterprise. The forms' end-to-end proof is §7.3's cloud check.
2. **The salt:** `pnpm exec firebase functions:secrets:set SITE_IP_SALT --project pilotbin-dev` (then `pilotbin-prod`): 32 or more random characters, e.g. `openssl rand -base64 48`. Never the emulator value.
3. **The limits and the switch:** first the dry run, `node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits` (then `--project pilotbin-prod`), with no `--apply`. It prints one line, `would set platformConfig/global.rateLimits: <the project's map now> → <the fixture's map>`: `--set` replaces the whole map, not only the two site keys. Compare the two sides key by key. **Stop if a key present on both sides has a different value** (a limit changed by hand; applying would reset it), **or a key appears only on the left** (applying would delete it): tell me first. Keys only on the right, such as the two site keys, are what it adds. Otherwise, `node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply` (then `--project pilotbin-prod`, after its own dry run) writes `siteFormsPerHourPerIp: 5` and `siteFormsPerDayGlobal: 500`. Then set `featureFlags.siteForms` to `true` on `platformConfig/global` in the console. Off (or missing), both forms answer "We couldn't send that" and store nothing.
4. **TTL:** two policies, both declared in `firebase/firestore.indexes.json` with `"ttl": true` (D-164): `rateLimits.expiresAt` (the rate-limit counters, a day after their window) `siteContactMessages.deleteAt` (contact messages, 12 months on) and `siteBookingRequests.deleteAt` (booking requests, D-203, 12 months on). A project has a policy only once it is turned on, by hand or by a `firestore:indexes` deploy (which turns on any declared policy that is off). To turn them on by hand (harmless if one is already on):
   ```bash
   gcloud firestore fields ttls update expiresAt --collection-group=rateLimits --enable-ttl --project=pilotbin-dev
   gcloud firestore fields ttls update deleteAt --collection-group=siteContactMessages --enable-ttl --project=pilotbin-dev
   gcloud firestore fields ttls update deleteAt --collection-group=siteBookingRequests --enable-ttl --project=pilotbin-dev
   ```
   (then the same with `--project=pilotbin-prod`). **Proof:**
   ```bash
   gcloud firestore indexes fields describe expiresAt --collection-group=rateLimits --project=pilotbin-dev
   gcloud firestore indexes fields describe deleteAt --collection-group=siteContactMessages --project=pilotbin-dev
   ```
   each shows `ttlConfig` with `state: ACTIVE` (`CREATING` first, for up to a day). Same for prod.
   - **After any `firestore:indexes` deploy, in either project:** run both `describe` commands again; both must still say `ACTIVE`. If the deploy asks "Would you like to delete these field overrides?", answer **No** and tell me what it lists, and never deploy indexes with `--force`: deleting a field override that has a TTL policy removes the policy.
5. **The functions:** `pnpm exec firebase deploy --only functions:joinWaitlist,functions:sendContactMessage,functions:requestBooking --project pilotbin-dev` (then `pilotbin-prod`), and §4.
   - **`SITE_IP_SALT` first (step 2), also for a full deploy:** both form functions bind the secret, and a full `--only functions` deploy (§8.5) deploys them too. Without the secret the deploy stops to ask for its value: answer nothing, stop it (Ctrl-C), and set the secret with step 2's command first. Check: `gcloud secrets versions list SITE_IP_SALT --project <id>` lists a version.
   - **Then the token-verifier role** (once per project). Consuming a limited-use token calls the App Check API as the functions' runtime service account, which needs `roles/firebaseappcheck.tokenVerifier`; without it every send with a valid token is refused as `UNAUTHENTICATED` (401), and the cloud check prints a `fix:` line saying so. Find the account the two functions run as (the default is `<project number>-compute@developer.gserviceaccount.com`: `585833052930` for dev, `517494891946` for prod), then grant the role on the project:
     ```bash
     gcloud run services describe joinwaitlist --project pilotbin-dev --region northamerica-northeast2 --format='value(spec.template.spec.serviceAccountName)'
     gcloud projects add-iam-policy-binding pilotbin-dev --role=roles/firebaseappcheck.tokenVerifier --member=serviceAccount:<that account> --condition=None
     ```
     If the first command prints nothing, it is the default account. Check `sendcontactmessage` the same way: it must name the same account. For prod, the same commands with `pilotbin-prod`. **Proof:** `gcloud projects get-iam-policy pilotbin-dev --flatten=bindings --filter='bindings.role=roles/firebaseappcheck.tokenVerifier' --format='value(bindings.members)'` lists that account.

**Proof:** step 1's own; `gcloud secrets versions list SITE_IP_SALT --project pilotbin-dev` lists a version.

### 7.1 The commit and the build

The commit is on `origin/main`, then:

```bash
node apps/site/scripts/build.mjs --project pilotbin-dev
node scripts/check-site-build.mjs --project pilotbin-dev
```

**Proof:** `check-site-build: apps/site/dist is pilotbin-dev's build`.

### 7.2 Once: the preview channel honours `--config`

```bash
pnpm exec firebase hosting:channel:deploy check --config firebase.site.dev.json --project pilotbin-dev --expires 1h
```

**Proof:** the URL printed is `https://pilotbin-dev-marketing--check-….web.app` (the site's ID, not the app's). If it names the app's site instead, stop: the fallback is `--site pilotbin-dev-marketing` on this command (design note §3), and this section changes before any production use.

### 7.3 Dev

```bash
pnpm exec firebase deploy --config firebase.site.dev.json --only hosting --project pilotbin-dev
pnpm --filter @pilotbin/functions build:operator
APP_CHECK_DEBUG_TOKEN=… NEXT_PUBLIC_FIREBASE_API_KEY=… NEXT_PUBLIC_FIREBASE_APP_ID=… \
  node scripts/operator/dist/cloud-check-site-forms.mjs --project pilotbin-dev
```

The three values are the **site's** web app's (a debug token registered for it in App Check → Apps; its API key and app ID), never the app's.

The check uses your address's whole hourly allowance (`siteFormsPerHourPerIp`, 5). Of its ten calls to the forms, five are counted: the first waitlist entry, the same address again, the contact message, the token-reuse check's first send and the forged-header send. The honeypot, the malformed address and the refused calls (no token, the reused token) stop before the counter. The counter's windows are clock hours (UTC), so **keep your real browser send from the site and the check in different hours**: send from the browser, wait a full hour, then run the check; or run the check, then wait a full hour before the browser send. A browser send in the same hour is refused with 429 if it comes after the check, and fails the forged-header check if it comes before. A send from another network (a phone on mobile data) counts on that network's address instead. Don't start the check in the last minute of an hour: a new window mid-run fails the forged-header check with `new-counter`.

**Proof:** eleven `PASS` lines (setup, nine checks, cleanup), exit 0; then your look at every view on `https://pilotbin-dev-marketing.web.app`, at phone and desktop width, light and dark.

### 7.4 A preview channel in production

```bash
node apps/site/scripts/build.mjs --project pilotbin-prod
pnpm exec firebase hosting:channel:deploy preview --config firebase.site.json --project pilotbin-prod --expires 7d
```

**The URL it prints must contain `pilotbin-prod-marketing`** (`https://pilotbin-prod-marketing--preview-<hash>.web.app`). If it names the app's site, stop: the files went to the wrong site, and §7.5 must not run until a preview on `pilotbin-prod-marketing` is confirmed.

The first time, add the preview host it prints (`pilotbin-prod-marketing--preview-<hash>.web.app`) to the site's reCAPTCHA key (§7.0 step 1c) and as `https://<host>/*` to the site's API key's referrers (step 1e; in prod, the site's own key); until then the forms are refused there. On the preview URL: every view, the response headers (`curl -sI <url>`: the CSP, HSTS, `X-Frame-Options: DENY`), and both forms with a test address of your own. The cloud check never runs against prod, and prod keeps its own counters, so a dev check doesn't use up this allowance. Here your address has 5 counted sends an hour across both forms (`siteFormsPerHourPerIp`); this step's two and §7.6's one fit in one hour. If a form is refused after a few tries, the hour is used up: wait a full hour and send once more. Then remove what you sent:

```bash
pnpm site-forms --project pilotbin-prod --delete you+preview@example.com          # shows what it would remove
pnpm site-forms --project pilotbin-prod --delete you+preview@example.com --apply  # removes it (type "delete")
```

### 7.5 Live

Only after §7.4's preview URL is confirmed to contain `pilotbin-prod-marketing`.

```bash
pnpm exec firebase deploy --config firebase.site.json --only hosting --project pilotbin-prod
```

**Proof:** `https://pilotbin-prod-marketing.web.app` serves the site.

### 7.5a The domains (owner, once, after §7.5)

After §7.5, so a domain never serves an empty site. `www.pilotbin.com` is the site's domain; `pilotbin.com`, `pilotbin.ca` and `www.pilotbin.ca` redirect to it (301, path kept; design note §3).

1. **Firebase:** Hosting → `pilotbin-prod-marketing` → **Add custom domain**:
   - `www.pilotbin.com`, with no redirect;
   - then `pilotbin.com`, `pilotbin.ca` and `www.pilotbin.ca`, each with **Redirect to an existing website** ticked → `www.pilotbin.com`.

   Each shows the DNS records to add. **Copy the console's values.** The table below is what it usually shows, not a substitute.
2. **Namecheap:** Domain List → the domain → Manage → **Advanced DNS** → Host Records.

   | Domain | Type | Host | Value (usually) |
   |---|---|---|---|
   | `www.pilotbin.com` | CNAME | `www` (in pilotbin.com) | `pilotbin-prod-marketing.web.app` |
   | `pilotbin.com` | A | `@` | `199.36.158.100` |
   | `pilotbin.com` | TXT | `@` | `hosting-site=pilotbin-prod-marketing` |
   | `pilotbin.ca` | A | `@` (in pilotbin.ca) | `199.36.158.100` |
   | `pilotbin.ca` | TXT | `@` | `hosting-site=pilotbin-prod-marketing` |
   | `www.pilotbin.ca` | CNAME | `www` (in pilotbin.ca) | `pilotbin-prod-marketing.web.app` |

   Also add any `_acme-challenge` TXT or CNAME the console asks for. TTL: Automatic.
   - **Remove** Namecheap's parking records on those hosts: the CNAME `www → parkingpage.namecheap.com`, and any URL Redirect Record or other A record on `@` or `www`.
   - **Never touch** the MX records, the SPF, DKIM and DMARC TXT records (hello@ and support@pilotbin.com depend on them), or the `app` host (`app.pilotbin.com`, the app). Add the `hosting-site` TXT next to an SPF TXT on `@`; don't replace it.
   - If a CAA record exists, it must allow `letsencrypt.org` and `pki.goog`.

**Proof:**
- `dig +short www.pilotbin.com CNAME`, `dig +short pilotbin.com A` and `dig +short pilotbin.ca A` show the records above.
- Each domain shows **Connected** in the console. The certificate can take up to 24 hours.
- Then §7.6.

A record can be changed back, but resolvers keep the old value for up to its TTL.

### 7.6 After

- `https://www.pilotbin.com/` loads; `https://pilotbin.com/features`, `https://pilotbin.ca/` and `https://www.pilotbin.ca/` answer 301 to `https://www.pilotbin.com` with the path kept (`curl -sI`).
- `https://www.pilotbin.com/robots.txt` and `/sitemap.xml`; the headers as in §7.4.
- One test submission, then `--delete … --apply` as in §7.4.

### 7.7 Roll back

- **The site:** Hosting → `pilotbin-prod-marketing` → Release history → the previous release → Roll back (seconds).
- **The forms:** set `featureFlags.siteForms` to `false`: both stop at once. The functions roll back as the app's do.

### 7.8 Exports and deletion requests

```bash
pnpm site-forms --project pilotbin-prod --export waitlist --out ~/pilotbin-waitlist.csv
pnpm site-forms --project pilotbin-prod --export contact --out ~/pilotbin-contact.csv
pnpm site-forms --project pilotbin-prod --export booking --out ~/pilotbin-bookings.csv
pnpm site-forms --project pilotbin-prod --delete <email> [--apply]
pnpm site-forms --project pilotbin-prod --cancel <request ID> [--apply]
```

The CSV is created only at the path given (never over an existing file), readable only by you, with every cell neutralised against formulas; the script prints counts, never a row. `--delete` removes that address's waitlist entry and every contact message from it, in one transaction, after you type `delete`.

**A booking cancelled by email (D-203, owner 2026-11-23):** the email to hello@ ends with "Request <ID>". `--cancel <that ID>` shows the request (the day it was sent, Zoom or visit, its status); with `--apply` and `cancel` typed, it's marked `cancelled` with the time. It's kept, and shown in the booking export's Status and Cancelled columns, until it's deleted 12 months after it was sent. To remove it now (a deletion request), use `--delete <email>`.

### 7.9 Google Analytics (D-209, owner, once, in the GA4 console)

The measurement IDs are in `firebase/site-apps.json` (the site, `G-0HJ6FFRBJX`) and `firebase/web-apps.json` (the app, `G-NGFKG6J8MY`), production only. Analytics is on for every visit unless the person turns it off (the site's footer, Analytics choices; the app's account menu, Analytics).

1. **The app's web stream** (Admin → Data streams → the app's stream → Enhanced measurement → Page views → Show advanced settings): turn off **Page changes based on browser history events**. The app sends its own page views with the path only; this setting would send the whole address (an invite's fragment included).
2. **Both streams:** Admin → Data streams → Configure tag settings → **Redact data**: turn on email redaction, and query-parameter redaction for `token`, `oobCode` and `apiKey`. A second safeguard; the pages already send none.
3. **Custom definitions** (Admin → Custom definitions): user-scoped `role`, `plan`, `team_size`; event-scoped `direction`, `location`, `form`, `method`, `row_count`, `item_count`, `label_count`, `interval`.
4. **Key events:** `click_start_trial`, `generate_lead`, `trial_started`, `checkout_started` (and `purchase` once the Stripe webhook sends it).
5. **Data filters** (Admin → Data filters): activate **Developer traffic**, and add your own address as **Internal traffic**, so your own visits don't count.
6. **Try it:** on the production preview channel (§7.4) with the "Google Analytics Debugger" extension, then watch Admin → DebugView. Standard reports take 24–48 hours.

---

## 8. Functions, rules, indexes and the import infrastructure in production (`pilotbin-prod`)

How the server side goes to production (D-167). Written from the first such release, `07caeb3` on 2026-11-07, which brought imports to production. Run by the owner. Every command names `--project pilotbin-prod`, never an alias.

- **Staging first:** the same commit is already on `pilotbin-dev` through the slices' CLOUD_DEV_RUNBOOK steps, and its cloud checks pass there (for imports, `cloud-check-imports`: twelve `PASS` lines, CLOUD_DEV_RUNBOOK §63.3). The cloud checks never run against production.
- **The order:** the snapshot (§8.1), the prerequisites (§8.2), rules (§8.3), indexes (§8.4), functions (§8.5, §8.6), then the web app (§8.7). The web app always goes after the functions, never before (CLOUD_DEV_RUNBOOK §63.6).
- **Deletion prompts:** answer **No** to any prompt to delete functions, indexes or field overrides, and tell me what it lists. Never use `--force` on an indexes deploy.
- **Proof lines:** as in the rest of this runbook. If a step prints anything else, stop.

Throughout, `SA` is the account the functions run as. §8.1d shows it; it is the default compute account unless that says otherwise:

```bash
SA=517494891946-compute@developer.gserviceaccount.com
```

### 8.0 The commit

```bash
git switch main && git pull --ff-only
git status --short
git rev-parse HEAD
```

**Proof:** nothing uncommitted, and `HEAD` is the commit staging passed.

### 8.1 The snapshot (read-only; keep every output)

Nothing here changes anything. The outputs are what production looked like before the release, and §8.9's rollback goes back to them.

**a. Functions, compared with the commit:**

```bash
pnpm exec firebase functions:list --project pilotbin-prod
diff <(gcloud run services list --project pilotbin-prod --region northamerica-northeast2 --format='value(metadata.name)' | sort) \
     <(git show HEAD:functions/src/index.ts | sed -nE 's/^export \{ ([a-zA-Z]+) \}.*/\1/p' | tr A-Z a-z | sort)
gcloud run services list --project pilotbin-prod --region northamerica-northeast2 --format='table(metadata.name,status.conditions[0].lastTransitionTime)'
```

**Proof:** the `diff` shows only `>` lines, for functions the commit adds. A `<` line is a function in production that the commit doesn't have: stop. The times show when production's functions were last deployed; note which commit that was, because it is the functions' rollback target.

**b. Rules, compared with the commit:**

```bash
TOKEN=$(gcloud auth print-access-token); P=pilotbin-prod
api() { curl -s -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: $P" "https://firebaserules.googleapis.com/v1/$1"; }
src() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(j.source?j.source.files[0].content:j.rulesetName)})'; }
api "$(api projects/$P/releases/cloud.firestore | src)" | src | diff - firebase/firestore.rules
api "$(api projects/$P/releases/firebase.storage/pilotbin-prod.firebasestorage.app | src)" | src | diff - firebase/storage.rules && echo "storage rules = commit"
```

**Proof:** the diffs show only what the commit's slices change in the rules (`git diff <previous commit> HEAD -- firebase/*.rules`). Anything else means production's rules are older than you think: stop.

**c. Indexes and TTL:**

```bash
gcloud firestore indexes composite list --project pilotbin-prod --format='value(state)' | sort | uniq -c
gcloud firestore indexes fields list --project pilotbin-prod
gcloud firestore fields ttls list --project pilotbin-prod
```

**Proof:** `53 READY` (the file's count: `jq '.indexes | length' firebase/firestore.indexes.json`). Note which TTL policies exist.

**d. Cloud Tasks, IAM, secrets and the bucket lifecycle:**

```bash
gcloud services list --enabled --project pilotbin-prod --filter=name:cloudtasks --format='value(config.name)'
gcloud tasks queues list --location northamerica-northeast2 --project pilotbin-prod
gcloud run services describe createimportjob --project pilotbin-prod --region northamerica-northeast2 --format='value(spec.template.spec.serviceAccountName)'
gcloud projects get-iam-policy pilotbin-prod --flatten=bindings --filter="bindings.members:serviceAccount:$SA" --format='value(bindings.role)'
gcloud iam service-accounts get-iam-policy $SA --project pilotbin-prod --flatten=bindings --format='value(bindings.role)'
gcloud run services get-iam-policy importchunk --project pilotbin-prod --region northamerica-northeast2 --flatten=bindings --format='value(bindings.role,bindings.members)'
gcloud secrets list --project pilotbin-prod --format='value(name)'
gcloud storage buckets describe gs://pilotbin-prod.firebasestorage.app --format="json(lifecycle_config)" | tee ~/pilotbin-prod-lifecycle-before.json
```

- **Service account:** the `describe` line prints the account the functions run as. If it prints nothing, it is the default `SA` above; if it prints another account, use that one as `SA` from here on.
- **`importchunk`:** before the first import release the service doesn't exist, so that line errors. That is expected.
- **Lifecycle:** `~/pilotbin-prod-lifecycle-before.json` is the lifecycle's rollback file. Keep it until the release is done.

**e. Config (dry runs; they write nothing):**

```bash
node scripts/seed-config.mjs --project pilotbin-prod --set rateLimits
node scripts/seed-config.mjs --project pilotbin-prod --set defaultUnits
```

- **`rateLimits`:** each prints `would set …: <the project's value now> → <the seed's>`. Apply it in §8.2 only under §7.0 step 3's rule: stop if a key on both sides has a different value, or a key is only on the left.
- **`defaultUnits`:** only new companies use it. A difference here means production's new companies get another unit list than the seed's (as dev's did, §8.10). Changing it is the owner's decision. It never touches existing companies.

### 8.2 The prerequisites

Users can't see any of these. Do only what §8.1 showed missing.

1. **The Cloud Tasks API:**
   ```bash
   gcloud services enable cloudtasks.googleapis.com --project pilotbin-prod
   gcloud services list --enabled --project pilotbin-prod --filter=name:cloudtasks --format='value(config.name)'
   ```
   **Proof:** `cloudtasks.googleapis.com`.
2. **The two IAM grants**, by name. Don't count on `roles/editor`:
   ```bash
   gcloud projects add-iam-policy-binding pilotbin-prod --member=serviceAccount:$SA --role=roles/cloudtasks.enqueuer --condition=None
   gcloud iam service-accounts add-iam-policy-binding $SA --project pilotbin-prod --member=serviceAccount:$SA --role=roles/iam.serviceAccountUser
   ```
   - **Cloud Tasks Enqueuer:** `commitImport`, `resumeImport` and each task enqueue the next task.
   - **Service Account User on itself:** Cloud Tasks calls `importChunk` with an OIDC token for this account.

   **Proof:** §8.1d's two `get-iam-policy` commands list `roles/cloudtasks.enqueuer` and `roles/iam.serviceAccountUser`.
3. **`importChunk`'s invoker** (`roles/run.invoker` for `SA` on `importchunk` only, never `allUsers`). Do this here if `importchunk` already exists. On the first import release it doesn't exist yet, so do it in §8.6, right after the deploy:
   ```bash
   gcloud run services add-iam-policy-binding importchunk --project pilotbin-prod --region northamerica-northeast2 --member=serviceAccount:$SA --role=roles/run.invoker
   ```
   **Proof:** §8.1d's `importchunk` line shows `roles/run.invoker` with `serviceAccount:<SA>` and nothing with `allUsers`. **No binding looks like this:** `get-iam-policy importchunk` prints `null` (or nothing). In the invokers loop below, the line is `WARNING: The following filter keys were not present in any resource : bindings.role`, then `importchunk: ` with an empty value. Either means **no binding: grant it**. Without it, Cloud Run refuses every task (403). Each commit retries, then pauses with nothing written. Resume works once it is granted.
4. **`SITE_IP_SALT`** (a full functions deploy needs it, §7.0 step 5). Only if §8.1d didn't list it. Use a fresh value, never dev's:
   ```bash
   openssl rand -base64 48 | tr -d '\n' | pnpm exec firebase functions:secrets:set SITE_IP_SALT --project pilotbin-prod --data-file -
   gcloud secrets versions list SITE_IP_SALT --project pilotbin-prod
   ```
   **Proof:** a version is listed. `TRIAL_CLAIM_HMAC_KEY` must already be in §8.1d's list.
5. **`rateLimits`** (only under §8.1e's rule):
   ```bash
   node scripts/seed-config.mjs --project pilotbin-prod --set rateLimits --apply
   node scripts/seed-config.mjs --project pilotbin-prod --set rateLimits
   ```
   **Proof:** the second dry run shows both sides equal. Leave `featureFlags.siteForms` as it is: it belongs to the marketing site's release (§7).
   - **Never `--set featureFlags` on a cloud project:** it replaces the whole map with the seed's (`companyCreation: true`, no `siteForms`), which would open sign-ups in production and switch the site's forms off. Flags are set by hand (§9.1).
6. **The bucket lifecycle:** `staging/` after 1 day and `importFiles/` after 30. Setting it **replaces every rule**. If §8.1d showed any rule other than these two, stop.
   ```bash
   printf '%s' '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["staging/"]}},{"action":{"type":"Delete"},"condition":{"age":30,"matchesPrefix":["importFiles/"]}}]}' > ~/pilotbin-prod-lifecycle.json
   gcloud storage buckets update gs://pilotbin-prod.firebasestorage.app --lifecycle-file=$HOME/pilotbin-prod-lifecycle.json
   gcloud storage buckets describe gs://pilotbin-prod.firebasestorage.app --format="json(lifecycle_config)"
   ```
   **Proof:** both rules are shown.

### 8.3 Rules

```bash
pnpm exec firebase deploy --only firestore:rules,storage --project pilotbin-prod --dry-run
pnpm exec firebase deploy --only firestore:rules,storage --project pilotbin-prod
```

If it asks to give Storage access to Firestore, answer **yes** and tell me. **Proof:** `released rules` twice, then §8.1b's two diffs print nothing.

### 8.4 Indexes, then the TTL check

```bash
pnpm exec firebase deploy --only firestore:indexes --project pilotbin-prod
gcloud firestore indexes composite list --project pilotbin-prod --format='value(state)' | sort | uniq -c
gcloud firestore indexes fields describe expiresAt --collection-group=rateLimits --project=pilotbin-prod
gcloud firestore indexes fields describe deleteAt --collection-group=siteContactMessages --project=pilotbin-prod
```

- **Prompts:** answer **No** to "delete these indexes / field overrides?". Never use `--force`: deleting a field override that has a TTL policy removes the policy (D-164).
- **Proof:** `53 READY` (seen on 2026-11-07). Run the count again until nothing is `CREATING`. Both `describe` commands show `ttlConfig` with `state: ACTIVE` (or `CREATING`, for up to a day).

### 8.5 Functions, all of them

```bash
pnpm exec firebase deploy --only functions --project pilotbin-prod
```

- **Deploy all of them, not a few:** the import functions read the job with a strict schema, so a mix of old and new ones refuses jobs (CLOUD_DEV_RUNBOOK §62.3).
- **Prompts:** answer **No** to deleting functions. Stop if it asks to create an App Engine app or for a secret's value (§8.2 step 4 was missed).

**Proof:** `✔  Deploy complete!`.

### 8.6 After the functions deploy

```bash
pnpm exec firebase functions:list --project pilotbin-prod | grep -c northamerica-northeast2
gcloud tasks queues list --location northamerica-northeast2 --project pilotbin-prod
for s in commitimport resumeimport importchunk joinwaitlist sendcontactmessage; do
  echo "$s: $(gcloud run services get-iam-policy $s --project pilotbin-prod --region northamerica-northeast2 \
    --flatten=bindings --filter='bindings.role=roles/run.invoker' --format='value(bindings.members)')"
done
```

- **The count:** **54** (the commit's, as §8.1a counts them). Seen on 2026-11-07: `54`.
- **The queue:** one queue, `importChunk`, state `RUNNING`. Then:
  ```bash
  gcloud tasks queues describe importChunk --location northamerica-northeast2 --project pilotbin-prod
  ```
  **Proof**, as seen on 2026-11-07:
  - `rateLimits`: `maxConcurrentDispatches: 10`, `maxDispatchesPerSecond: 5.0`, `maxBurstSize: 10`;
  - `retryConfig`: `maxAttempts: 5`, `minBackoff: 10s`, `maxBackoff: 300s`, `maxDoublings: 5`;
  - `state: RUNNING`.
- **The invokers:**
  - The four callables list `allUsers`.
  - `importchunk` lists `serviceAccount:<SA>` and never `allUsers`.
  - If `importchunk` lists nothing, grant it now (§8.2 step 3) and run the loop again. **No binding looks like this:** `get-iam-policy importchunk` prints `null` (or nothing). In the invokers loop below, the line is `WARNING: The following filter keys were not present in any resource : bindings.role`, then `importchunk: ` with an empty value. Either means **no binding: grant it**. That is what production's first deploy printed on 2026-11-07, until the grant.
  - Run this check after **every** functions deploy, not only the first.
- **The private services:** §4's loop, with `--project pilotbin-prod`. **Proof**, as seen on 2026-11-07: exactly `PRIVATE: importchunk`, `PRIVATE: integritycheck` and `PRIVATE: sweeptrials`, and nothing else. If `importchunk` is missing from that output, it is public: stop.

### 8.7 The web app

§2, from the same commit. §2.0 requires staging to have passed it. **Proof:** each step's line, then §2.7's phone check.

### 8.8 The production smoke test (a small import)

The cloud checks never run against production, so this one import is the proof that the queue, the invoker and the grants work there. **It writes permanent records:** items, stock movements and audit entries (`import.started`, `item.imported`, `import.completed`), which can never be deleted (AI guide rule 10). Do it only in a company you're happy to keep them in, with item names that say what they are.

As a manager, on a phone:
1. Items → Import → Import items. Choose a `.csv` of two rows with new SKUs, in units on the company's list (the item form's Unit field lists them).
2. Run the preview. **Proof:** 2 New, 0 Problems.
3. Import. **Proof:** the progress ends in the result within a minute, with 2 applied.
4. Each item's History shows "set the starting stock of … by import". Activity shows "started an import" and "finished an import".

If the import stops at "Imported 0 of N rows" and pauses, check §8.6's invoker and §8.2 step 2's grants, then press Resume. Afterwards you can archive the two items. Their movements and audit entries stay.

### 8.9 Rolling back, step by step

Roll back in reverse order: **the web app before the functions**, never the other way round.

| Step | Rollback |
|---|---|
| §8.7 Web app | §3.2 (Release history → the previous release). |
| §8.5 Functions | Let no import commit be running (Stop it in the app). Then `git switch --detach <§8.1a's previous commit>`, `pnpm exec firebase deploy --only functions --project pilotbin-prod`, `git switch main`. If the deploy offers to delete functions that commit doesn't have, the import ones may go (**Yes**); answer **No** for `joinWaitlist`, `sendContactMessage` and `requestBooking` if the marketing site's forms are live. Imports finished by the newer functions can't be opened by the older ones (`INTERNAL`) until this release is deployed again (CLOUD_DEV_RUNBOOK §63.7). Then §8.6's checks. |
| §8.4 Indexes, TTL | Nothing to undo: the deploy only adds indexes and turns TTL on. One policy off: `gcloud firestore fields ttls update <field> --collection-group=<group> --disable-ttl --project=pilotbin-prod`. |
| §8.3 Rules | `git switch --detach <previous commit>`, `pnpm exec firebase deploy --only firestore:rules,storage --project pilotbin-prod`, `git switch main`. |
| §8.2 step 6 Lifecycle | `gcloud storage buckets update gs://pilotbin-prod.firebasestorage.app --lifecycle-file=<a file holding the rules from ~/pilotbin-prod-lifecycle-before.json>`. Take the `rule` list out of `lifecycle_config`, as `{"rule":[…]}`. |
| §8.2 step 5 Config | Keys added are harmless. Restore a changed value by hand in the console, from §8.1e's left side. |
| §8.2 steps 1–4 (API, IAM, invoker, secret) | Harmless; leave them. A binding comes off with `remove-iam-policy-binding` and the same arguments. The secret is destroyed (`functions:secrets:destroy`) only once no deployed function uses it. |

### 8.10 What the 07caeb3 release taught us

- **Dev's `defaultUnits` was stale.** `pilotbin-dev` still had the 52-unit list from before D-070 (with `L`, not `litre`). CLOUD_DEV_RUNBOOK §12 step 3 had changed the seed, but dev's config never got it. Every new dev company got the old list, which the first run of `cloud-check-imports`' add and ignore lines exposed (`not-previewed`). Config can drift from the seed without anything failing, so §8.1e dry-runs `defaultUnits` as well as `rateLimits` before every release.
- **The check's unit names must exist in every project.** A check's company takes the project's `defaultUnits`, so its files may use only units that every project's list has (`cloud-check-imports` uses `box` and `kg`, and `pcs` as the unknown one), not just the seed's.
- **Production's `importchunk` had no invoker binding until it was granted.** On dev, `importchunk` has `roles/run.invoker` for `585833052930-compute@developer.gserviceaccount.com`, and the binding survived full functions redeploys. In production, the first deploy created `importchunk` with **no** binding: `get-iam-policy` printed `null`, and the invokers loop printed the `filter keys were not present` warning with an empty value. Cloud Run would have refused every task. §4's loop can't see that, because it only looks for `allUsers`. Hence §8.2 step 3 and §8.6's invoker check, after every functions deploy.

## 9. The closed beta: who may create a company (D-169)

`createCompany` creates a company only while `featureFlags.companyCreation` on `platformConfig/global` is exactly `true`, or for someone whose verified email is on the allowlist (`betaAllowlist`). Anyone else who signs up gets an account but no company: the app shows "Pilotbin is in private beta" with a link to the website's waitlist. Invited people join as before, and existing companies are unaffected.

A missing flag, `false`, or a wrongly typed value (the string `"true"`, a number, a `companyCreation` field outside `featureFlags`) all mean **closed**, and none of them breaks any other function.

### 9.1 The release that brings it (set the flag before the functions)

The flag must be in place **before** the functions that read it are deployed. Otherwise dev would be closed too, and every cloud check that creates a company would fail with `SIGN_UP_CLOSED`.

1. **`pilotbin-dev`: open.** Firestore console → `platformConfig` → `global` → `featureFlags` → **Add field**: `companyCreation`, type **boolean**, value **true**. Keep every other flag (`siteForms`) as it is.
   - **Proof:** the document shows `featureFlags.companyCreation: true` (a boolean, not the string `"true"`).
2. **`pilotbin-prod`: closed.** The same, with value **false**.
   - A missing flag would also be closed. Setting it to `false` says so on purpose.
   - **Proof:** `featureFlags.companyCreation: false`.
3. **The rules, then the functions:** CLOUD_DEV_RUNBOOK for `pilotbin-dev`, §8.3 and §8.5–§8.6 for `pilotbin-prod`. The rules add `betaAllowlist`, denied to every client. Then §8.7, the web app.
4. **Proof in dev:** a cloud check that creates a company (`cloud-check-items`) passes as before.
5. **Proof in production, on your phone:** sign up with a new address that isn't on the allowlist, verify it, and try to create a company.
   - **Proof:** "Pilotbin is in private beta", with "Join the waitlist", and no company.
   - **Then:** delete that test account (Authentication → Users). It has a profile and nothing else.

**Rolling back:** set the flag to `true` in production (one field, immediate) to open sign-ups without a deploy. The functions roll back as §8.9 says. The previous functions don't read the flag, so they are open.

### 9.2 Letting a customer in

```bash
pnpm beta-access --project pilotbin-prod --add customer@example.com          # dry run: shows what it would add
pnpm beta-access --project pilotbin-prod --add customer@example.com --apply  # adds it
pnpm beta-access --project pilotbin-prod --list                              # everyone on the list
```

- **The address must be the one they sign up with.** Case and surrounding spaces don't matter, but a different address does: Google sign-in uses the Google account's email.
- **The steps:** they sign up at `https://app.pilotbin.com/signup/`, verify their email, and create their company. They get the normal trial (one per person, D-057).
- **People they invite need no entry:** an invite never creates a company.
- **If they already tried before you added them:** they open `/onboarding/` again (or reload it) and press Create company.
- **Proof:** `Added customer@example.com.`, then their company in the app.

### 9.3 Taking someone off the list

```bash
pnpm beta-access --project pilotbin-prod --remove customer@example.com          # dry run
pnpm beta-access --project pilotbin-prod --remove customer@example.com --apply  # asks you to type "remove"
```

They can't create another company. Companies they already made, and their members, are unaffected.

### 9.4 Opening sign-ups to everyone

Only after live billing is open and its real payment passed (§16.4; U-002: the public launch waits for billing).

1. **Turn it on:** in the production console, `platformConfig/global` → `featureFlags`, set `companyCreation` to **`true`**. Edit only that field, and leave it a boolean.

   The allowlist then has no effect: leave it, or clear it with §9.3.
2. **Proof:** on a phone, in a fresh private tab, open `https://app.pilotbin.com/signup/` with an email that isn't on the allowlist. Sign up, verify, then **Create company**. The company opens with a 30-day trial and the trial banner.
3. **Rolling back:** set the field back to `false`. It takes effect immediately and needs no deploy. Companies already created keep working.

## 10. The Terms and Privacy Policy, and agreeing to them (D-171)

The legal pages are on the marketing site; the app links to them and asks people to agree. `TERMS_VERSION` (`packages/shared/src/constants/legal.ts`) is the effective date both pages show as "Last updated" (a site test checks they match).

### 10.1 What a release of a new version changes

- **The site:** `/privacy` and `/terms` (`apps/site/src/index.html`).
- **Functions:** `ensureProfile` accepts only the version in force, so the functions must have it. No new function: the count stays **54**.
- **The web app:** the accept screen asks again for the new version.
- **No rules, index, Cloud Tasks or config change.**

### 10.2 The order (staging first, then production; never the reverse)

1. **The site** (§7.3 for dev, §7.4–§7.5 for production): the new text is live before anyone is asked to agree to it. **Proof:** both pages show `Last updated <TERMS_VERSION>`.
2. **Functions, all of them** (dev: CLOUD_DEV_RUNBOOK; production: §8.5–§8.6). **Proof:** `✔  Deploy complete!`, 54 functions, §4's three `PRIVATE:` lines, §8.6's `importchunk` invoker.
3. **The web app** (§1, then §2). Never before step 2: the new app sends the new version, and the old functions refuse it (`INVALID_INPUT`), so "I agree" would fail and block everyone.
4. **Phone check:** sign in with an account that agreed to an older version (or never agreed, such as a Google sign-in). **Proof:** "Before you continue" with both links; "I agree" opens the app; a reload doesn't ask again. A new sign-up has the box and never sees the screen.

The first release of D-171 is this same order. Every existing account, including yours, sees the screen once.

### 10.3 Rolling back

Web app first (§3), then functions (§8.9). Profiles keep `termsVersion` and `termsAcceptedAt`; the older code ignores them. The site's pages can stay.

### 10.4 The legal release (D-174, D-186, D-187)

Same order as §10.2, with nothing else in it. **It no longer waits for a lawyer** (D-186: counsel reviews later, at the triggers in [design/legal-revisit-with-counsel.md](design/legal-revisit-with-counsel.md)). **It waits for:**

1. **The legal operator name:** `OPERATOR_LEGAL_NAME` in `packages/shared/src/constants/operator.ts` is set (no longer `[LEGAL OPERATOR NAME]`). Both predeploy checks refuse a `pilotbin-prod` deploy while it isn't: the site's (`check-site-build`) and the functions' (`check-operator-final`, after the build), because the alert emails' footer carries it too.
2. **The release prerequisites** in [design/legal-update-plan.md](design/legal-update-plan.md) Part 4 (the statements the new text makes that must be true on the day: the trial-claim expiry, the deletion tools in production, the adopted incident procedure, and the cloud settings checked).
3. **The release commit** sets `TERMS_VERSION` to the release date. Everyone agrees again on their next visit (D-171's flow).

The address is "Ontario, Canada" (`OPERATOR_ADDRESS`; no PO box, D-186). **Proof** for the site: both pages show `Last updated <TERMS_VERSION>`, the operator block shows the real legal name, "operating as Pilotbin", privacy@pilotbin.com and "Ontario, Canada", and no page shows `[LEGAL OPERATOR NAME]`, `PO BOX` or "arrives before launch".

**No waitlist or launch marketing email** is sent from any tool until a real mailing address replaces "Ontario, Canada" and the waitlist keeps its consent evidence (D-186; legal-update-plan.md Part 4, item D5).

## 11. The Excel export (D-173)

`exportData` builds the file on request and returns it; nothing is stored. **One new callable (54 → 55), one rate-limit key; no rules, index, Storage, lifecycle, IAM or Cloud Tasks change.** Staging first (CLOUD_DEV_RUNBOOK §64, cloud check included), then production. The site's and the legal pages' wording ("arrives before launch") changes in a separate release after this one (D-174).

### 11.1 The order, in each project

1. **The rate limit** (`exportsPerHourPerUser: 10`): the dry run, then `--apply` under §7.0 step 3's rule (§8.1e and §8.2 step 5 for production). Never `--set featureFlags`.
2. **Functions, all of them** (dev: CLOUD_DEV_RUNBOOK §64.2; production: §8.0, §8.1a–b, §8.5, §8.6). **Proof:** `✔  Deploy complete!`; **55** functions; §4's three `PRIVATE:` lines; §8.6's `importchunk` invoker. In §8.1a the `diff` shows one `>` line, `exportdata`.
3. **The web app** (§1, then §2). After the functions: the old web app has no Export, so the order only matters the other way (the new web app's Export fails until the functions are there).
4. **Production phone check** (no cloud check in production): as a manager, Items → Export → Current items; the file saves and opens; Activity says "exported N items to Excel".

### 11.2 Rolling back

Web app first (§3), then functions (§8.9; the previous commit has 54, so the deploy offers to delete `exportData`: **Yes** for it only). Nothing stored to clean up.


## 12. integrityCheck twice a day, and its two alerts (D-175)

**Functions only: one function's schedule and its log lines. 55 functions before and after; no rules, index, config, IAM or web change.** `pilotbin-dev` first, then `pilotbin-prod`. Every command names its project. If a step prints anything else, stop.

Folders: **[R]** `~/Documents/Pilotbin-release` on the release commit (deploys); **[P]** `~/Documents/Pilotbin` (anything else). The `gcloud` steps work from either.

### 12.1 Deploy (dev, then prod)

1. **[R] The commit:** `git switch main && git pull --ff-only && pnpm install --frozen-lockfile`, `git status --short`, `git rev-parse HEAD`. **Proof:** nothing uncommitted; the D-175 commit, with CI run on demand and green (top of this runbook). For production also §8.1a: the `diff` prints nothing (no function added or removed).
2. **[R] Deploy every function:**
   ```bash
   pnpm exec firebase deploy --only functions --project pilotbin-dev
   ```
   Answer **No** to any prompt to delete functions. **Proof:** `✔  Deploy complete!`.
3. **Still 55:**
   ```bash
   pnpm exec firebase functions:list --project pilotbin-dev | grep -c northamerica-northeast2
   ```
   **Proof:** `55`.
4. **The schedule:**
   ```bash
   gcloud scheduler jobs describe firebase-schedule-integrityCheck-northamerica-northeast2 \
     --location=northamerica-northeast2 --project=pilotbin-dev --format="yaml(schedule,timeZone,state)"
   ```
   **Proof:** `schedule: 15 3,15 * * *`, `state: ENABLED`, `timeZone: America/Toronto`.
5. **Still three private, and `importchunk`'s invoker:** §4's loop, then §8.6's invokers loop, both with `--project pilotbin-dev`. **Proof:** exactly `PRIVATE: importchunk`, `PRIVATE: integritycheck`, `PRIVATE: sweeptrials`; `importchunk` lists `serviceAccount:585833052930-compute@developer.gserviceaccount.com` and never `allUsers` (prod: `517494891946-compute@…`).
6. **The heartbeat.** Dev: force one run (it only reads), wait three minutes, then read it:
   ```bash
   gcloud scheduler jobs run firebase-schedule-integrityCheck-northamerica-northeast2 \
     --location=northamerica-northeast2 --project=pilotbin-dev
   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.message="integrityCheck completed"' \
     --project=pilotbin-dev --freshness=15m --limit=1 \
     --format='table(timestamp,severity,jsonPayload.companies,jsonPayload.itemsChecked,jsonPayload.mismatchesConfirmed,jsonPayload.mismatchesNotLogged,jsonPayload.failed)'
   ```
   **Proof:** one `INFO` line with `failed` 0. **Production: don't force a run;** after the next 03:15 or 15:15 (Toronto), run the `logging read` with `--project=pilotbin-prod --freshness=13h`. **Proof:** one `INFO` line, `failed` 0, timestamped a few minutes after 03:15 or 15:15 Toronto (07:15/19:15 UTC in summer, 08:15/20:15 in winter).

**Rolling back:** the previous commit's functions (`pnpm exec firebase deploy --only functions --project <id>` from it): the schedule goes back to daily 03:15 UTC and the heartbeat to `integrityCheck`, so the missed-run metric stops counting and its alert fires within a day: disable it (`gcloud monitoring policies update <name> --no-enabled --project <id>`) until the change is back.

### 12.2 Drift: the existing "prod error" alert covers it

The drift lines are `logger.error` (severity ERROR) from a 2nd-gen function, whose resource is `cloud_run_revision` (service `integritycheck`), so a `severity>=ERROR` log-match policy on `cloud_function`/`cloud_run_revision` matches them. **Check that it does,** since that policy was made by hand:
```bash
gcloud monitoring policies list --project=pilotbin-prod --format="table(name,displayName,enabled)"
gcloud monitoring policies describe <the "prod error" policy's name> --project=pilotbin-prod \
  --format="yaml(enabled,conditions,alertStrategy,notificationChannels)"
```
**Proof:** `enabled: true`; one `conditionMatchedLog` whose `filter` has `severity>=ERROR` and lets `resource.type="cloud_run_revision"` through **without excluding `integritycheck`** (no `service_name!=` term, no `jsonPayload.job` exclusion); `notificationRateLimit` `3600s`. Note its `notificationChannels` entry: the missed-run policy uses the same one. If the filter excludes the service, or it's absent, create §12.2a's policy instead.

**What you give up by not having a separate drift policy:** the "prod error" policy's one email an hour is shared with every other error, and its email doesn't explain drift. Both are acceptable for a report-only job: a drift line is also found by `jsonPayload.drift="quantity_vs_movements"` in Logs Explorer.

**12.2a A dedicated drift policy (optional; on dev, the way to test drift):** CLOUD_DEV_RUNBOOK §33.3, with this filter (it now also matches the over-the-cap line):
```
resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND severity=ERROR
```

### 12.3 A missed run: a heartbeat metric and an absence policy

**N = 23.5 hours** (84,600 s), the longest absence Cloud Monitoring allows. With a run every 12 hours:
- **A late run doesn't fire it:** the next healthy line is due 12 hours after the last; it fires only if none arrives within 23.5, so a run up to about 11 hours late is fine. A deploy doesn't fire it either: the metric is summed across revisions.
- **A stop fires it within a day:** one missed run (or one run with `failed` > 0, or one that crashed or timed out) leaves 24 hours between healthy lines, so it fires about 23½ hours after the last healthy run, about 11½ hours after the missed one. A real stop is reported in under a day.

1. **The metric** (once per project):
   ```bash
   gcloud logging metrics create integrity_check_healthy_runs --project=pilotbin-dev \
     --description="integrityCheck heartbeat with every company checked (D-175)" \
     --log-filter='resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.message="integrityCheck completed" AND severity=INFO AND jsonPayload.failed=0'
   gcloud logging metrics describe integrity_check_healthy_runs --project=pilotbin-dev
   ```
   **Proof:** the `describe` shows that `filter` and `metricDescriptor.metricKind: DELTA`, `valueType: INT64`. It counts lines from now on only.
2. **The policy file**, `integrity-missed-run-policy.json`, outside the repo (put in the "prod error" channel's name from §12.2; on dev, §33.3's channel):
   ```json
   {
     "displayName": "integrityCheck missed run",
     "combiner": "OR",
     "conditions": [
       {
         "displayName": "No healthy integrityCheck run for 23.5 hours",
         "conditionAbsent": {
           "filter": "metric.type=\"logging.googleapis.com/user/integrity_check_healthy_runs\" AND resource.type=\"cloud_run_revision\"",
           "aggregations": [
             { "alignmentPeriod": "600s", "perSeriesAligner": "ALIGN_SUM", "crossSeriesReducer": "REDUCE_SUM" }
           ],
           "duration": "84600s",
           "trigger": { "count": 1 }
         }
       }
     ],
     "alertStrategy": { "autoClose": "86400s" },
     "notificationChannels": ["projects/<number>/notificationChannels/<id>"],
     "documentation": {
       "content": "integrityCheck has not logged a healthy run (`integrityCheck completed` with failed=0) for 23.5 hours; it runs at 03:15 and 15:15 Toronto time. Check the scheduler job (firebase-schedule-integrityCheck-northamerica-northeast2), then the function's logs: a WARNING `integrityCheck failed for one company` names the company and error code; no line at all means it didn't run or crashed. RELEASE_RUNBOOK section 12.",
       "mimeType": "text/markdown"
     }
   }
   ```
   **The 1-hour rate limit you asked for:** `notificationRateLimit` exists only for log-match conditions (as on "prod error"); a metric-absence policy emails once when the incident opens and once when it closes, never repeatedly, so it needs none.
3. **Create it, and check:**
   ```bash
   gcloud monitoring policies create --policy-from-file=integrity-missed-run-policy.json --project=pilotbin-dev
   gcloud monitoring policies list --project=pilotbin-dev --format="table(displayName,enabled)"
   ```
   **Proof:** `integrityCheck missed run` with `enabled: True`.
4. **Production:** steps 1–3 with `--project=pilotbin-prod` and the "prod error" channel. Create the metric right after the deploy (12.1), so it counts from the first new run.

### 12.4 Testing the alerts on dev (never production)

1. **The heartbeat metric:** after 12.3 step 1, force a run (12.1 step 6). **Proof:** Metrics Explorer → `logging/user/integrity_check_healthy_runs` on `cloud_run_revision` shows 1 at that time (a few minutes' delay).
2. **The absence condition, quickly:** a copy of the policy file with `"displayName": "integrityCheck missed run (test)"` and `"duration": "600s"`; create it on dev; force a run; then wait. **Proof:** about 10 to 20 minutes after the forced run's heartbeat, one email "integrityCheck missed run (test)" and an open incident (Monitoring → Alerting). Force one more run: the incident closes (and says so by email). Then delete the test policy:
   ```bash
   gcloud monitoring policies list --project=pilotbin-dev --filter='displayName="integrityCheck missed run (test)"' --format="value(name)"
   gcloud monitoring policies delete <that name> --project=pilotbin-dev
   ```
   It reads nothing and writes nothing: only the job's own runs.
3. **Drift:** with §12.2a's policy on dev, run the items cloud check (CLOUD_DEV_RUNBOOK §13.5): its line 24 seeds a drift in its own throwaway company and forces a run. **Proof:** that line `PASS`, and one drift email within a few minutes; the log line has `drift: quantity_vs_movements` and IDs only. Its company is deleted at the end.

## 13. A deleted account can't recreate a profile (D-177 slice 5)

`ensureProfile` and `createCompany` check the Auth account still exists before they **create** a
profile (one Auth lookup, only then). The functions' runtime account needs Auth read access first,
or every first sign-in and first company of a new account fails. Dev first (CLOUD_DEV_RUNBOOK
§68), then production:

1. **[P] The grant** (once per project). The account `ensureprofile` and `createcompany` run as:
   ```bash
   gcloud run services describe ensureprofile --project pilotbin-prod --region northamerica-northeast2 --format='value(spec.template.spec.serviceAccountName)'
   gcloud run services describe createcompany --project pilotbin-prod --region northamerica-northeast2 --format='value(spec.template.spec.serviceAccountName)'
   ```
   Nothing printed means the default, `517494891946-compute@developer.gserviceaccount.com`. Then:
   ```bash
   gcloud projects add-iam-policy-binding pilotbin-prod --role=roles/firebaseauth.viewer --member=serviceAccount:<that account> --condition=None
   ```
   **Proof:** `gcloud projects get-iam-policy pilotbin-prod --flatten=bindings --filter='bindings.role=roles/firebaseauth.viewer' --format='value(bindings.members)'` lists it.
2. **[R] Deploy** both functions: `--only functions:ensureProfile,functions:createCompany --project pilotbin-prod`.
3. **Proof:** a new account signs up on production and gets `users/<uid>` (Firestore console).


## 14. Trial claims expire after 3 years (D-188)

`createCompany` writes `expiresAt` (3 years after the trial) on both trial claims, and a TTL policy on `trialClaims.expiresAt` deletes them then. Claims written before need the backfill. **Functions, one TTL policy and a backfill; no rules change, no new function.** Dev first, then production; it is a prerequisite of the legal release (§10.4, P2). Folders as §12: **[R]** for deploys, **[P]** for the rest.

1. **[R] The TTL policy:** `pnpm exec firebase deploy --only firestore:indexes --project <id>`. Answer **No** to any delete prompt; never `--force` (D-164). Then:
   ```bash
   gcloud firestore fields ttls list --project=<id>
   ```
   **Proof:** six TTL fields, `trialClaims` `expiresAt` among them, `state: CREATING` then `ACTIVE` (up to a day).
2. **[R] Functions, all of them** (§8.5; it ships with the rest of the release). **Proof:** `✔  Deploy complete!`, then §8.6's checks.
3. **[P] The backfill, dry run:**
   ```bash
   node scripts/operator/backfill-trial-claims.mjs --project <id>
   ```
   **Proof:** `[dry run …]`, then `done: N claims; would set M, already set K, without a claim date 0, changed meanwhile 0`. It prints counts only. `without a claim date` above 0 means a malformed claim: it still gets an expiry (3 years from the run); tell me.
4. **[P] The backfill:** the same with `--apply`. **Proof:** `set M` (the dry run's `would set`); then the dry run again prints `would set 0, already set N`.
5. **Proof in the console:** any `trialClaims` document has `expiresAt` 3 years after its `lastClaimedAt`.

**Rolling back:** functions as §8.9 (the older `createCompany` rewrites a claim without `expiresAt`, so a later trial of that person would keep the older expiry until it's back). Turning the policy off: `gcloud firestore fields ttls update expiresAt --collection-group=trialClaims --disable-ttl --project=<id>`. The backfilled fields are harmless to leave.

## 15. Deleting a company or an account in production, on request (D-177 slice 6, D-189)

`pnpm delete-company` and `pnpm delete-user` (D-177) run against `pilotbin-prod` since D-189, only for a verified request. Run by the owner from **[P]** `~/Documents/Pilotbin` on `main`, with your own credentials (no key file). In production, `--apply` asks first for the project's name (`This is PRODUCTION. Type "pilotbin-prod" to go on:`), then for the usual `delete <first 8>`; any other answer stops with nothing written. The Privacy policy promises: we check the request comes from the person, delete, and tell them when it's done.

### 15.1 Before the first production use (once), and after any change to the tools

1. **Dev's cloud check passes** (CLOUD_DEV_RUNBOOK §66–§67: `cloud-check-deletion`). **Proof:** every line `PASS`.
2. **Your roles in production:** Firestore read and write (`roles/datastore.user` or Owner), Storage object delete on `pilotbin-prod.firebasestorage.app`, Firebase Auth admin. **Proof:** `gcloud projects get-iam-policy pilotbin-prod --flatten=bindings --filter="bindings.members:user:$(gcloud config get-value account)" --format='value(bindings.role)'` lists `roles/owner`, or those three.
3. **A production dry run with nothing applied,** on a company you own: `pnpm delete-company --project pilotbin-prod --company <id>`. **Proof:** counts per collection, `Running as <you>`, and `Dry run: nothing was deleted.`

### 15.2 A request

1. **Check the request.**
   - **A company:** it must come from the email of one of its active managers. The `--requester` check below says yes or no.
   - **An account:** it must come from that account's own email.
   - **Record it** in the privacy-request log: the date, what was asked, and the company ID or uid. The log is private and kept outside Firestore and the repo, because §15.3 needs it after a restore.
   - **Ask a company to export first** (Items → Export).
2. **Dry run:**
   ```bash
   pnpm delete-company --project pilotbin-prod --company <id> --requester <their email> --reason owner_request
   pnpm delete-user    --project pilotbin-prod --email <their email> --reason user_request
   ```
   **Proof:** the counts, and for a company `the requester is an active manager of this company`. For a user, no refusal: the last manager of a company with other members must promote someone first (the tool refuses). Add `--delete-sole-companies` only if they asked for those companies to go too.
3. **Apply:** the same with `--apply`; type `pilotbin-prod`, then `delete <first 8>`. **Proof:** `Deleted. Run --verify to confirm nothing is left.` (company) or the account's removal lines (user).
4. **Verify:**
   ```bash
   pnpm delete-company --project pilotbin-prod --company <id> --verify
   pnpm delete-user    --project pilotbin-prod --uid <uid> --email <their email> --verify
   ```
   **Proof:** `Clean: …`. For a user, run `--verify` again after an hour (D-177 §4.7).
5. **Tell them it's done,** from privacy@ or support@: what was deleted, and that copies leave backups within 28 days and deleted files within 7 (prod's schedules, D-194). Note the date in the log.

**If it stops halfway** (network, laptop closed): the company stays blocked; run the same `--apply` again to resume, then verify.

### 15.3 After restoring a backup (never without this)

A backup restore brings back whatever was deleted after the backup was made. The restored database has no record of those deletions: its tombstones and operator entries are as old as the backup. So:

1. **Before restoring:** list every deletion since the backup's time from the privacy-request log. If the live database is still readable, also list `deletedCompanies` and the `operatorAuditLog` `operator.user_deleted` entries with `createdAt` after it.
2. **After restoring,** run §15.2 steps 3–4 again for each company ID and each account. An account's sign-in was deleted in Auth, which a Firestore restore doesn't bring back, so its re-run removes the restored profile and memberships.
3. **The first restore drill** (in a scratch project, never `pilotbin-dev`; D7 in design/legal-update-plan.md) checks this step works before it's ever needed.

## 16. Live billing in production (D-199, billing slice 4)

Real payments in `pilotbin-prod`. Since D-199 the code takes **live keys in `pilotbin-prod` only** and test keys everywhere else, so staging can never charge a card and production can never take a test card. Staging stays on the sandbox (CLOUD_DEV_RUNBOOK §70). Run every step yourself. Secrets are set only at the CLI prompt, never in chat, a file or the command line.

**The order matters:**
1. Live Stripe is set up (§16.1).
2. The live key goes in before the functions that check it (§16.2). The placeholder `not-configured` stays harmless only while the old functions run.
3. The legal release goes out in §10.2's order: site, then functions, then the web app (§16.3).
4. Billing opens with one real payment (§16.4).
5. Sign-ups open last (§9.4).

### 16.1 Stripe, live mode (Dashboard; the toggle at the top says **Live**, not a sandbox)

1. **Activate the account:**
   - business: 1000750296 Ontario Incorporated, operating as Pilotbin;
   - the bank account for payouts;
   - statement descriptor `PILOTBIN`;
   - support email support@pilotbin.com;
   - website https://www.pilotbin.com;
   - two-step authentication on.
   
   **Public details:** what you enter there is printed on invoices and receipts. Never a home address: if Stripe needs a street address for tax, check under Settings → Business → Public details which address is shown to customers.
2. **Settings → Payments:** Adaptive Pricing **off**. **Managed Payments off** (Checkout also sends `managed_payments[enabled]=false`).
3. **Tax (owner: registered for GST/HST):**
   - Settings → Tax: the origin address;
   - **Add registration** → Canada → GST/HST, with your number (and any provincial registration you hold);
   - the default tax behaviour **exclusive**;
   - the default product tax code **Software as a service (SaaS) - business use**.
4. **The catalogue, one product per plan** (as the sandbox now is):
   - products **Pilotbin Starter**, **Pilotbin Ultra**, **Pilotbin Premium**;
   - two **recurring** prices each, USD first, then **+ Add a price by currency** → CAD with the same amount;
   - **tax behaviour exclusive** on both currencies;
   - the **lookup key** exactly as below.

   | Product | Lookup key | Interval | USD and CAD |
   |---|---|---|---|
   | Pilotbin Starter | `starter_monthly` | monthly | 29.00 |
   | Pilotbin Starter | `starter_yearly` | yearly | 288.00 |
   | Pilotbin Ultra | `ultra_monthly` | monthly | 49.00 |
   | Pilotbin Ultra | `ultra_yearly` | yearly | 492.00 |
   | Pilotbin Premium | `premium_monthly` | monthly | 79.00 |
   | Pilotbin Premium | `premium_yearly` | yearly | 792.00 |

5. **Customer portal:** as CLOUD_DEV_RUNBOOK §70 step 4, but **all three products** with their six prices.
   - Upgrades: prorated and **invoiced immediately**.
   - Downgrades and shorter intervals: **at the end of the billing period** (the Terms promise this).
   - Cancel: **at the end of the billing period**, with reasons.
   - The terms and privacy links.
6. **Failed payments and emails:** as §70 step 5.
   - Smart Retries for **2 weeks**, then **cancel the subscription** (the Terms promise this).
   - Turn on the successful-payment, failed-payment and expiring-card emails.
7. **The launch offer:**
   - Product catalogue → **Coupons → New**: 50% off, duration **Repeating, 12 months**, name "Founding offer".
   - On that coupon, **Add promotion code**:
     - code `LAUNCH50`;
     - **Limit the number of times this code can be redeemed: 10**;
     - **Eligible for first-time order only** on.
8. **A restricted key:** Developers → API keys → **Create restricted key** `pilotbin-prod functions`.
   - Permissions as §70 step 6: **Write** on Customers, Checkout Sessions and Customer portal; **Read** on Subscriptions and Prices; nothing else.
   - Keep the page open for §16.2.

### 16.2 The key, before the functions (`pilotbin-prod`)

From **[P]** `~/Documents/Pilotbin`:
```bash
pnpm exec firebase functions:secrets:set STRIPE_SECRET_KEY --project pilotbin-prod
```
Paste the `rk_live_…` key at the prompt (it isn't shown). **Proof:** `✔  Created a new secret version`. The functions running now refuse it (`stripe_live_key_refused`): Billing in the app can't load plans until §16.3 step 2, but checkout is off in production, so nobody is blocked. `STRIPE_WEBHOOK_SECRET` keeps its placeholder until §16.3 step 3.

### 16.3 The release (§10.2's order; the commit with D-198 and D-199)

1. **The site** (§7.4–§7.5).

   **Proof:**
   - `/terms` and `/privacy` show `Last updated 2026-11-16` (`TERMS_VERSION`; if you release on another day, change it in that commit and check the same date here);
   - the Terms have "Paid plans" with Renewal, Refunds and Failed payments;
   - no page says "Pricing is confirmed before launch";
   - the offer says "enter LAUNCH50 at checkout".
2. **Functions, all of them** (§8.0–§8.6). §8.0 needs the commit on `origin/main`.

   **Proof:**
   - §8.5's `✔  Deploy complete!` and §8.6's lines;
   - `stripewebhook` is not `PRIVATE:`;
   - as a manager in production, Settings → **Billing and plan** shows the three plans with their prices (CAD for a Canadian time zone) and **no Subscribe button** yet.
3. **The live webhook:**
   ```bash
   gcloud run services describe stripewebhook --project pilotbin-prod --region northamerica-northeast2 --format='value(status.url)'
   ```
   1. In Stripe (Live), go to Developers → Webhooks → **Add destination**:
      - that URL;
      - API version **`2026-09-30.endive`**;
      - exactly the 11 events of CLOUD_DEV_RUNBOOK §70 step 12 (six `checkout`/`customer.subscription`/`invoice` events and five `subscription_schedule.*` events).
   2. Reveal its signing secret, then:
      ```bash
      pnpm exec firebase functions:secrets:set STRIPE_WEBHOOK_SECRET --project pilotbin-prod
      ```
      Paste the `whsec_…` value at the prompt.
   3. Redeploy the webhook so it reads the new secret:
      ```bash
      pnpm exec firebase deploy --only functions:stripeWebhook --project pilotbin-prod
      ```

   **Proof:** `✔  Deploy complete!`.
4. **The web app** (§2), never before step 2.
5. **Phone check** (§10.2 step 4).

   **Proof:**
   - an account that agreed before sees "Before you continue";
   - **I agree** opens the app;
   - a reload doesn't ask again.

### 16.4 Open billing, with one real payment

1. **Turn it on** in the production console: `platformConfig/global` → `featureFlags`:
   - add `stripeTax` (boolean) `true`;
   - add `billingCheckout` (boolean) `true`.

   Keep every other flag as it is. Never `--set featureFlags` (§8.2).

   Then, in the same document, **`maxCompaniesPerUser`** (a number) → **`1`** (D-200: one company per person; Premium includes 2 more). Do the same in `pilotbin-dev`. People who already have more keep them.
2. **The real payment:**
   1. With your own account, create a second company, "Payment check", with time zone America/Toronto. A second company gets no trial (`repeatTrialDays` 0), so Checkout charges at once.
   2. Go to Billing and plan → Starter, Monthly → **Subscribe**.
   3. On Stripe's page, type `LAUNCH50` and check it shows 50% off. Then **remove it** (it is limited to 10).
   4. Pay with your own card, with an Ontario billing address.

   **Proof:**
   - Stripe shows CA$29.00 + HST CA$3.77 = **CA$32.77**, paid;
   - the billing page turns to **Starter · Monthly**;
   - the `stripewebhook` log says `applied`;
   - the receipt email arrives.
3. **Undo it:**
   1. Stripe → the payment → **Refund** (full).
   2. The subscription → **Cancel immediately**.

   **Proof:** the company is read-only, and the webhook log says `applied` for `customer.subscription.deleted`, not an error.

   Then delete the company (§15.2). Its customer and refunded invoice stay in Stripe as records.
4. **Premium's companies (D-200), on staging first** (the same steps on `staging.pilotbin.com` with a test card):
   1. Subscribe a test company to **Premium**.
   2. As its manager, create a second and a third company. **Proof:** each opens with full access and no trial banner, and its Billing page says "Included in the Premium plan of …". The Premium company's Billing page says "Premium also includes …".
   3. A fourth is refused with "Your plan includes one company. With Premium…".
   4. Cancel the Premium subscription immediately in Stripe. **Proof:** both included companies become read-only, with their data.
5. **The bug D-198 fixed:** in Stripe → Developers → Webhooks → the live destination, every delivery is 2xx.

### 16.5 Rolling back

- **Stop new subscriptions at once:** set `featureFlags.billingCheckout` to `false` (one field, no deploy). Existing subscriptions keep billing and syncing.
- **Not the functions:** the functions before D-199 refuse the live key. Rolling them back would break Billing and make every webhook delivery fail (Stripe retries for 3 days). Fix forward instead, or turn checkout off.
- **The Terms:** the new text stays. A site rollback would put back "nobody can subscribe" while subscriptions exist.
