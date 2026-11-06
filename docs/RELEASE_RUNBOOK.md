# Release runbook — the web app on staging and production

How the web app goes to its two Firebase Hosting sites (D-141, D-147, D-149). Run by the owner, from this repo, with your own Firebase and gcloud logins; nothing here needs a key file, and no API key is ever typed, pasted or printed.

| Site | Firebase project | Data |
|---|---|---|
| **Staging:** `https://staging.pilotbin.com` (also `pilotbin-dev.web.app`) | `pilotbin-dev` | dev's data (synthetic; the cloud checks make and delete their own test companies in it) |
| **Production:** `https://app.pilotbin.com` | `pilotbin-prod` | customers' data |

- **Staging first, every time:** every web change goes to staging (§1) and passes its phone check there before the same commit goes to production (§2).
- **One source of truth:** `firebase/web-apps.json` holds each project's public web config (project number, web app ID, App Check site key, auth domain, bucket, appEnv, appUrl, support email). The API key is recorded only as its SHA-256 fingerprint; `scripts/build-web.mjs` looks the key up from Firebase and refuses it unless it matches. Staging is `pilotbin-dev`'s entry (`appUrl` `https://staging.pilotbin.com`).
- **Builds only through `scripts/build-web.mjs`:** never a hand-typed script, and never `NEXT_PUBLIC_*` values exported by hand. `~/pilotbin-staging-build.sh` (used to set staging up) must not be used again; §5 deletes it.
- **Always the project ID:** every command below says `--project pilotbin-dev` or `--project pilotbin-prod`, never the `.firebaserc` aliases `dev` or `prod` (there is no `staging` alias: staging is `pilotbin-dev`).
- **One build at a time:** `apps/web/out` holds one build. A staging build cannot go to production, or the reverse: the predeploy check refuses it, naming each value that is the other project's (web app ID, API key, App Check site key, auth domain, bucket, appEnv, appUrl, support email), and `--live` refuses to compare a build with the other project's site.
- **The proof line:** each step ends with the line it must print. If it prints anything else, stop: do not go on to the next step.
- Functions, rules and indexes have their own steps per slice (CLOUD_DEV_RUNBOOK); this runbook is the web app, plus the public-callable check (§4) after any functions deploy and the TTL check (§7.0 step 4) after any `firestore:indexes` deploy.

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

**Proof, `pilotbin-prod`, until imports are released there:** exactly these two lines, in any order, and nothing else (`importchunk` doesn't exist in prod yet):

```
PRIVATE: integritycheck
PRIVATE: sweeptrials
```

**Proof, `pilotbin-dev`, and `pilotbin-prod` once imports are released:** exactly these three:

```
PRIVATE: importchunk
PRIVATE: integritycheck
PRIVATE: sweeptrials
```

(`importchunk` since D-153: the import commit's Cloud Tasks function, which only its queue invokes.)

`joinwaitlist` and `sendcontactmessage` (the marketing site's forms) are public like every callable, and are the only ones a visitor calls without signing in.

Any other `PRIVATE:` service is a callable the app cannot reach (its calls fail as `unauthenticated` or `internal`): redeploy that function (`pnpm exec firebase deploy --only functions:<name> --project pilotbin-prod`) and run the loop again. If `integritycheck` or `sweeptrials` is missing from the output, or `importchunk` is missing where it exists (dev, or prod once imports are released), it has been made public: stop and tell me before anything else.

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
4. **TTL:** two policies, both declared in `firebase/firestore.indexes.json` with `"ttl": true` (D-164): `rateLimits.expiresAt` (the rate-limit counters, a day after their window) and `siteContactMessages.deleteAt` (contact messages, 12 months on). A project has a policy only once it is turned on, by hand or by a `firestore:indexes` deploy (which turns on any declared policy that is off). To turn them on by hand (harmless if one is already on):
   ```bash
   gcloud firestore fields ttls update expiresAt --collection-group=rateLimits --enable-ttl --project=pilotbin-dev
   gcloud firestore fields ttls update deleteAt --collection-group=siteContactMessages --enable-ttl --project=pilotbin-dev
   ```
   (then the same with `--project=pilotbin-prod`). **Proof:**
   ```bash
   gcloud firestore indexes fields describe expiresAt --collection-group=rateLimits --project=pilotbin-dev
   gcloud firestore indexes fields describe deleteAt --collection-group=siteContactMessages --project=pilotbin-dev
   ```
   each shows `ttlConfig` with `state: ACTIVE` (`CREATING` first, for up to a day). Same for prod.
   - **After any `firestore:indexes` deploy, in either project:** run both `describe` commands again; both must still say `ACTIVE`. If the deploy asks "Would you like to delete these field overrides?", answer **No** and tell me what it lists, and never deploy indexes with `--force`: deleting a field override that has a TTL policy removes the policy.
5. **The functions:** `pnpm exec firebase deploy --only functions:joinWaitlist,functions:sendContactMessage --project pilotbin-dev` (then `pilotbin-prod`), and §4.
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
pnpm site-forms --project pilotbin-prod --delete <email> [--apply]
```

The CSV is created only at the path given (never over an existing file), readable only by you, with every cell neutralised against formulas; the script prints counts, never a row. `--delete` removes that address's waitlist entry and every contact message from it, in one transaction, after you type `delete`.

