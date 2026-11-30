# Cloud dev runbook — `pilotbin-dev`

First deploy of rules and functions to the real dev project, and the five checks that only the cloud can answer (D-044, D-053). Run by the owner; nothing here runs in CI.

- Project: `pilotbin-dev`, always named by its ID (`--project pilotbin-dev`, never the `.firebaserc` alias `dev`), region `northamerica-northeast2` for Firestore, Storage and Functions (D-011).
- Use the repo's pinned CLI (`pnpm exec firebase`, firebase-tools 15.34.0), never a global one.
- The emulator projects are unaffected: `demo-pilotbin` (dev emulators) and `demo-pilotbin-test` (test emulators, D-051).

---

## 0. Prerequisites (once)

| Step | Command / place | Notes |
|---|---|---|
| Log in to the Firebase CLI | `pnpm exec firebase login` | As the owner account. |
| Credentials for the seed script | `gcloud auth application-default login` | Application Default Credentials; no key files (SECURITY §11). |
| Blaze plan | Firebase console → Usage and billing | 2nd-gen Functions and Cloud Build need it; set a budget alert first. |
| Check locations (read-only) | `pnpm exec firebase firestore:databases:get "(default)" --project pilotbin-dev` | `locationId` must be `northamerica-northeast2`. For Storage: console → Storage → bucket location. |
| Empty shell | `unset FIRESTORE_EMULATOR_HOST FIREBASE_AUTH_EMULATOR_HOST FIREBASE_STORAGE_EMULATOR_HOST` | So no command talks to an emulator by mistake. |

---

## 1. Deploy commands (in this order)

`--dry-run` exists for `firebase deploy`: it validates and builds without deploying. Its own help says it **may still enable APIs** on the project, so it is not entirely side-effect free. No dry run exists for the seed script's write step; the script is a dry run unless you pass `--apply`.

### 1a. Firestore and Storage rules

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,storage --dry-run
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,storage
```

What it changes:
- **Firestore `(default)` database rules:** replaced by `firebase/firestore.rules`, rules v1 (D-050). Clients can read only their own profile and memberships, and companies, members, billing and audit log by membership and role. All client writes are denied except the limited profile self-update. `plans`, `platformConfig` and everything else are denied, and a verified email is required. The previous rules are those chosen when the database was created (production mode = deny all, or test mode = open until a date). The console keeps rule history, so a rollback is possible.
- **Storage default bucket (`pilotbin-dev.firebasestorage.app`) rules:** replaced by `firebase/storage.rules`, deny everything (D-052).
- **Unchanged:** no data, no indexes, no functions.

`firestore:indexes` is deliberately left out: `firebase/firestore.indexes.json` is empty and no Phase 1 query needs a composite index (D-050).

### 1b. Platform config seed (data; needed before `createCompany` works)

```bash
node scripts/seed-config.mjs --project pilotbin-dev            # dry run: prints what it would write
node scripts/seed-config.mjs --project pilotbin-dev --apply    # writes
```

What it changes: creates `platformConfig/global` (`trialDays` 30, `maxCompaniesPerUser` 5, 52 default units, `defaultTimezone`) and `plans/trial` from `scripts/seed/config.json`. Documents that already exist are skipped unless you add `--overwrite`. Until this runs, `createCompany` fails closed (`INTERNAL`, D-031).

### 1c. Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions --dry-run
pnpm exec firebase deploy --project pilotbin-dev --only functions
```

What it changes:
- **Build:** the predeploy hook runs `pnpm build:functions` (tsup). It uploads only `functions/package.json`, `functions/.npmrc` (D-145) and `functions/lib/index.js`; the test probe cannot be included (D-032; `probe-exclusion.test.ts`).
- **If Cloud Build fails with `Cannot read properties of null (reading 'edgesOut')`:** `functions/.npmrc` is missing from the upload (D-145).
- **Creates three HTTPS callable functions,** 2nd gen, Node.js 22, in **`northamerica-northeast2`**: `ping`, `ensureProfile`, `createCompany`. Each becomes a Cloud Run service. Callables are publicly invokable at the IAM level; access is enforced in code (auth, App Check, input, membership).
- **Cloud Build** runs `npm install` on `functions/package.json` (`firebase-admin` 14.5.0, `firebase-functions` 7.4.0, exact pins; their own dependencies resolve at build time, since there is no lockfile in `functions/`). `gcp-build` is empty, so nothing else is built. Images go to Artifact Registry in the same region.
- **APIs:** the first deploy enables Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Eventarc and Pub/Sub if they are off, and asks for an **Artifact Registry cleanup policy**: answer with a number of days (e.g. 1), or set one later with `pnpm exec firebase functions:artifacts:setpolicy --project pilotbin-dev`.
- **App Check is enforced** on every callable in the cloud (D-039). Until the web app is registered with App Check and has a site key (check 2), every browser call is rejected with `UNAUTHENTICATED`. The dry-run output must list the three functions with region `northamerica-northeast2`.
- **The D-044 runtime guard passes:** no emulator or debug variables exist in the cloud. Confirm in Cloud Logging that each function starts without errors.

Not deployed: Hosting (the web app goes to Firebase Hosting later, D-141; ENVIRONMENT_SETUP §6), Firestore indexes, any other codebase.

---

## 2. The functions region (confirmed in code)

- **Single source:** `FUNCTIONS_REGION = 'northamerica-northeast2'` in `packages/shared/src/constants/region.ts` (D-053).
- **Server:** every callable gets it through `callableOptions()`. `functions/src/core/operation-manifest.test.ts` asserts that every exported function registers as 2nd gen in exactly that region.
- **Web:** the app calls Functions in that region; there is no longer an environment variable for it.
- **Tests:** the emulator tests address the same region.
- **In the cloud:** the 1c dry run lists the region; after deploy, `pnpm exec firebase functions:list --project pilotbin-dev` shows it.

---

## 3. Cloud-dev mode for the web app

`pnpm dev:web:cloud` runs `next dev` against `pilotbin-dev`, with the public config from `apps/web/.env.cloud.local` (gitignored; template in `.env.example` §3).
- **It refuses to start without `NEXT_PUBLIC_APP_CHECK_SITE_KEY`,** because the app fails closed without App Check outside the emulator (D-043). Do check 2's registration first.
- **Nothing leaks in from emulator mode:** every other public variable is set to empty, so nothing from `apps/web/.env.local` gets in.
- **The app's guards refuse mixed setups:** emulator settings in cloud mode, `APP_ENV=local` without the emulators, `demo-` projects in the cloud, and real projects in emulator mode.
- **The web app isn't deployed anywhere yet** (Hosting comes later, §1). A web-only change needs only a restart of `pnpm dev:web:cloud` on the new tree; there is nothing to deploy for it.

---

## 4. The five cloud-only checks

Each check states setup, steps, and the pass condition. Record the date and result in IMPLEMENTATION_PLAN's cloud checklist.

### Results — 2026-10-20 (owner, against `pilotbin-dev`)

| # | Check | Result |
|---|---|---|
| 1 | Forged ID token rejected | **Pass.** HTTP 401, callable verification `auth: INVALID`, no data written. |
| 2 | App Check enforcement | **Firestore: pass.** The same request returned 200 before enforcement and 403 after. **Storage: pass (2026-10-24, `cloud-check-photos`, §15).** On 2026-10-20 it was enforced in the console and a request was refused, but the deny-all Storage rules could have caused that refusal. Now an upload and a read that the rules allow are refused without App Check and succeed with it. |
| 3 | Email enumeration protection | **Pass.** An unknown address and a known address with the wrong password both return `INVALID_LOGIN_CREDENTIALS`. |
| 4 | Real Google sign-in | **Pass.** Sign-in works and `ensureProfile` creates `users/{uid}`. |
| 5 | Real email delivery | **Pass.** Verification and password-reset emails arrive. |

Not reported in these results, so not yet confirmed:
- check 1's other forged variants (tampered, unsigned, wrong project) and the positive control;
- check 2's callable enforcement steps (no header, garbage header);
- check 3's `createAuthUri` and `sendOobCode` steps;
- check 5's link round-trips back to the app.

Shared variables for the shell steps:

```bash
API_KEY=…            # NEXT_PUBLIC_FIREBASE_API_KEY from apps/web/.env.cloud.local
APP_ID=1:585833052930:web:5c01a989371955dd1e201b
PROJECT_NUMBER=585833052930
FN=https://northamerica-northeast2-pilotbin-dev.cloudfunctions.net
IDT=https://identitytoolkit.googleapis.com/v1
```

### Check 1 — Forged ID tokens are rejected (D-044)
The emulator accepts unsigned tokens, so this can only be proven in the cloud.

1. **Setup:**
   - Create a test user (Authentication → Add user, a real inbox you control).
   - Register an **App Check debug token** for the web app (App Check → Apps → web app → Manage debug tokens).
   - Exchange it for an App Check token, so this check isolates the ID token:
   ```bash
   APPCHECK=$(curl -s -X POST "https://firebaseappcheck.googleapis.com/v1/projects/$PROJECT_NUMBER/apps/$APP_ID:exchangeDebugToken?key=$API_KEY" \
     -H 'Content-Type: application/json' -d '{"debugToken":"<debug token>"}' | jq -r .token)
   REAL=$(curl -s -X POST "$IDT/accounts:signInWithPassword?key=$API_KEY" -H 'Content-Type: application/json' \
     -d '{"email":"<test user>","password":"<password>","returnSecureToken":true}' | jq -r .idToken)
   ```
2. **Forged tokens:**
   - **Tampered:** `REAL` with its payload changed (decode the middle part, set `user_id`/`sub` to another uid, re-encode), keeping the original signature.
   - **Unsigned:** a header `{"alg":"none","typ":"JWT"}` with the same payload and an empty signature, like the emulator issues.
   - **Wrong project:** a token minted by the Auth emulator for `demo-pilotbin`.
3. **Call `ping`** (public, no writes) with each:
   ```bash
   curl -s -X POST "$FN/ping" -H 'Content-Type: application/json' -H "X-Firebase-AppCheck: $APPCHECK" \
     -H "Authorization: Bearer <token>" -d '{"data":{}}'
   ```

**Pass:**
- All three forged tokens give HTTP 401, `{"error":{"status":"UNAUTHENTICATED",…}}`.
- Positive control: `REAL` gives 200, `{"result":{"message":"pong",…}}`.
- Repeat once against `ensureProfile`: forged → 401, and no `users/{forged uid}` document appears in Firestore.

**Afterwards:** delete the debug token.

### Check 2 — App Check is enforced
1. **Register the web app** in App Check with **reCAPTCHA Enterprise** (D-043).
   - Add `localhost` to the key's allowed domains for cloud-dev mode.
   - Put the site key in `apps/web/.env.cloud.local` as `NEXT_PUBLIC_APP_CHECK_SITE_KEY`.
2. **Callables are enforced by the code** (`enforceAppCheck: true` in the cloud). Call `ping` three ways:
   - without `X-Firebase-AppCheck` → expect 401
   - with `X-Firebase-AppCheck: garbage` → expect 401
   - with `$APPCHECK` from check 1 → expect 200
3. **Browser:** run `pnpm dev:web:cloud`, sign in, and watch DevTools → Network. Callable requests carry `X-Firebase-AppCheck`, and `ensureProfile` returns 200.
4. **Firestore and Storage:** App Check → APIs → watch the metrics until verified requests dominate, then **Enforce** for Cloud Firestore and Cloud Storage. Then:
   - a Firestore REST read (`https://firestore.googleapis.com/v1/projects/pilotbin-dev/databases/(default)/documents/users/<uid>` with `Authorization: Bearer $REAL`) without an App Check header → rejected
   - the same read with `X-Firebase-AppCheck: $APPCHECK` → allowed by App Check, then decided by the rules (200 for your own profile)

**Pass:** every unattested request is rejected; attested ones proceed.

### Check 3 — Email enumeration protection is on
With protection on, the Auth API gives the same answer whether or not an account exists.
1. Known vs unknown address:
   ```bash
   for e in "<test user>" "nobody-$RANDOM@example.com"; do
     curl -s -X POST "$IDT/accounts:createAuthUri?key=$API_KEY" -H 'Content-Type: application/json' \
       -d "{\"identifier\":\"$e\",\"continueUri\":\"http://localhost\"}"; echo; done
   ```
   **Pass:** neither response contains `registered` or `signinMethods`.
2. Wrong password vs unknown account: `accounts:signInWithPassword` with `<test user>` + a wrong password, and with an unknown address.
   **Pass:** both fail with `INVALID_LOGIN_CREDENTIALS`, never `EMAIL_NOT_FOUND` or `INVALID_PASSWORD`.
3. Password reset for an unknown address: `accounts:sendOobCode` with `{"requestType":"PASSWORD_RESET","email":"nobody-…@example.com"}`.
   **Pass:** HTTP 200, not `EMAIL_NOT_FOUND`. In the web app's `/reset-password/`, both cases show the same confirmation, and the Network tab shows no 400 (the emulator does return 400 here; that is the known gap from D-045).

### Check 4 — Real Google sign-in works
1. **Setup:** the Google provider is enabled, and `localhost` is in Authentication → Settings → Authorized domains (it is by default). Run `pnpm dev:web:cloud` (needs check 2's site key).
2. Open `http://localhost:3000/login/`, click **Continue with Google**, and pick a real Google account.

**Pass:**
- The popup completes and the app lands on `/onboarding/` (Google accounts arrive verified).
- Authentication → Users lists the account with provider `google.com`.
- Firestore has `users/{uid}`, written by `ensureProfile`: `emailVerified: true`, `displayName` from Google.
- Sign out and back in: the uid is the same and no second profile appears.

**Also:** a blocked popup shows the app's error, not a blank page.

### Check 5 — Real email delivery (verification and password reset)
1. In cloud-dev mode, sign up at `/signup/` with a real inbox you control.
2. **Verification email:**
   - It arrives from `noreply@pilotbin-dev.firebaseapp.com`. Note the delay and whether it landed in spam.
   - Its link opens Firebase's default action page (`pilotbin-dev.firebaseapp.com/__/auth/action`, D-041).
   - **Continue** returns to `http://localhost:3000/check-email/`; `localhost` must be an authorized domain.
   - "I've verified my email" then goes to `/onboarding/`.
3. **Pass:** the Auth console shows the address as verified, and `users/{uid}.emailVerified` becomes `true` after the next sign-in (`ensureProfile`).
4. **Password reset** at `/reset-password/` with that address:
   - The email arrives and its link lets you set a new password.
   - Signing in with the new password works, and the old one fails.
   - With an unknown address, no email arrives and the screen is identical (with check 3).

**Pass:** both emails arrive within minutes and every link round-trips to the app.

---

## 5. After the checks
- Tick the items in IMPLEMENTATION_PLAN's cloud setup checklist, with the date and anything notable (spam placement, delays).
- Delete App Check debug tokens and any test users you no longer need.
- Turn on App Check enforcement for Firestore and Storage, if it isn't on yet, before inviting anyone (SECURITY §2).

---

## 6. Before the next deploy: trial claims and the profile callable (D-057–D-059, 2026-10-20)

**Done on `pilotbin-dev` (owner, 2026-10-20):** all three steps run, and checked in the console. Keep these steps for every new project (production; staging is `pilotbin-dev`, D-149).

Run these in order, from the repo root. Each must succeed before the next.

1. **Create the trial-claim key in Secret Manager** (once per project; this also enables the Secret Manager API):
   ```bash
   openssl rand -base64 48 | tr -d '\n' | pnpm exec firebase functions:secrets:set TRIAL_CLAIM_HMAC_KEY --project pilotbin-dev --data-file -
   ```
   - It's 64 characters, never stored on disk or in the repo. Don't rotate it later: a new key resets trial history.
   - Check it exists, without printing the value:
     ```bash
     pnpm exec firebase functions:secrets:get TRIAL_CLAIM_HMAC_KEY --project pilotbin-dev
     ```
     This lists versions only.
2. **Deploy the rules and functions:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,functions
   ```
   - The rules add an explicit deny for `trialClaims`.
   - The functions add `updateCompany` and the trial logic.
   - The CLI grants the functions' service account access to the secret.
3. **Immediately afterwards, add `repeatTrialDays` to the live config.** This adds only missing keys and changes no existing value.
   - Dry run first:
     ```bash
     node scripts/seed-config.mjs --project pilotbin-dev --add-missing
     ```
     Expect `would add to platformConfig/global: {"repeatTrialDays":0}`.
   - Then apply:
     ```bash
     node scripts/seed-config.mjs --project pilotbin-dev --add-missing --apply
     ```
   - It needs Application Default Credentials: `gcloud auth application-default login`.

**Why this order:** the functions deployed before this change validate the config strictly and refuse a document that has `repeatTrialDays`. The new ones refuse a document without it. Between steps 2 and 3, `createCompany` fails closed (`INTERNAL`, nothing written), so run step 3 straight after.

**Check:**
- Create a company with an account that has never created one: it gets the full trial.
- Create a second one with the same account: it gets `trial_expired` (read-only).
- **Extending a trial during the beta:** use `pnpm operator extend-trial` (§11, D-069). It is audited; editing the subscription in the console is not, so don't.

## 7. Phase 2 slice 1: plan limits and the extended config seed (D-061–D-065, 2026-10-20)

Run in this order, from the repo root. **Order matters:** the functions deployed now validate `platformConfig/global` strictly and refuse keys they don't know (such as `rateLimits`), so company creation would fail closed if the new keys were added first.

1. **Deploy the functions:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only functions
   ```
   Nothing changes for users; the new config schema accepts the new optional keys. There are no rules changes in this slice.
2. **Then add the new keys and the placeholder plans** (needs `gcloud auth application-default login`):
   - Dry run first:
     ```bash
     node scripts/seed-config.mjs --project pilotbin-dev --add-missing
     ```
     Expect:
     - `would add to platformConfig/global: {…graceDays, webhookToleranceHours, exportLinkMinutes, exportRetentionDays, importRowLimitDefault, featureFlags, rateLimits, inviteExpiryDays, recentSignInMinutes, trialBannerDays…}`;
     - `would create plans/starter` and `would create plans/business`;
     - `ok plans/trial`.
   - Then apply:
     ```bash
     node scripts/seed-config.mjs --project pilotbin-dev --add-missing --apply
     ```
3. **Check:** in the console, `platformConfig/global` has the new keys with your existing values unchanged, and `plans/starter` and `plans/business` exist with `active: false`. Then create one company to confirm creation still works.

## 8. Phase 2 slice 2a: rate limiting (D-066, 2026-10-20)

Run in this order, from the repo root. **Order matters:** the new functions *require* `platformConfig/global.rateLimits`. Without it, every signed-in call fails with `INTERNAL` (fail closed). Slice 1 (§7) added it, so step 1 only confirms it.

1. **Confirm the config has `rateLimits`** (needs `gcloud auth application-default login`):
   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --add-missing
   ```
   Expect `ok     platformConfig/global (no missing keys)`. If it prints `would add to platformConfig/global: {…rateLimits…}`, stop and run §7 step 2 first.
2. **Deploy the rules, the index exemptions and the functions together:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,firestore:indexes,functions
   ```
   - **Rules:** add `rateLimits/*` (deny all client access).
   - **Indexes:** single-field index exemptions for the five `rateLimits` fields.
   - If the CLI asks whether to delete indexes that are not in `firestore.indexes.json`, answer **No** and tell me which ones it lists.
3. **Turn on the TTL policy** (deletes old counters). At the time nothing in code or the deploy did this; since D-164 `firestore.indexes.json` declares it (`"ttl": true`), so a `firestore:indexes` deploy turns it on if it is off. Check it after every indexes deploy (RELEASE_RUNBOOK §7.0 step 4). Use either the console or gcloud:
   - **Console:** Firestore → **Time-to-live** → **Create policy**. Collection group: `rateLimits`. Timestamp field: `expiresAt`. Save.
   - **gcloud:**
     ```bash
     gcloud firestore fields ttls update expiresAt --collection-group=rateLimits --enable-ttl --project=pilotbin-dev
     ```

   The policy shows **Creating**, then **Serving**. That can take a while; the app works meanwhile.
4. **Check:**
   1. **Sign in on the cloud-dev web app** and open a company. Everything works as before.
   2. **Counters are written:** Firestore → `rateLimits` has documents named `writesPerMinutePerUser:u:<your uid>:<number>`. Each has `count`, `windowStart` and `expiresAt` (one day after the minute ends).
   3. **The limit refuses, with a retry time:**
      1. In `platformConfig/global`, set `rateLimits.companyCreationsPerHourPerUser` to `1`. This value is read in the creation transaction, so there's no cache delay.
      2. On `/onboarding/`, create one company, then try a second.
      3. The form should say "Too many attempts. Try again in N minutes."
      4. **Set the value back to `5`.**
      5. This needs your account to be below `maxCompaniesPerUser`; otherwise the form shows the company-limit message first.
   4. **No limiter errors:** Logs Explorer for the functions has no `Rate limiter unavailable` entries.
   5. **TTL:** Firestore → Time-to-live lists `rateLimits` / `expiresAt` as **Serving**.

### Result — 2026-10-20 (owner, against `pilotbin-dev`)

| Step | Result |
|---|---|
| 1. Config has `rateLimits` | **Pass** (added in §7). |
| 2. Deploy rules, indexes, functions | **Done.** |
| 3. TTL policy on `rateLimits.expiresAt` | **Serving.** |
| 4.2 Counters written | **Pass.** `rateLimits` documents are being written. |
| 4.3 Limit refuses with a retry time | **Pass.** With `companyCreationsPerHourPerUser` at 1, a second company showed "Too many attempts"; the value was restored to 5. |
| 4.1 Sign in, open a company; 4.4 no `Rate limiter unavailable` logs | Not reported separately. |

## 9. Phase 2 slice 3: members, invites and settings (D-067, 2026-10-20)

Run in this order, from the repo root (`gcloud auth application-default login` first). **Order matters:**
- The new functions *require* `inviteExpiryDays`, `recentSignInMinutes` and `trialBannerDays` in `platformConfig/global`. Without them **every** config read fails closed, `createCompany` included.
- Member operations on a company without `meta/usage` fail closed (`INTERNAL`) until the backfill has run. No UI uses them yet.

1. **Confirm the config has the three keys** (slice 1 added them):
   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --add-missing
   ```
   Expect `ok     platformConfig/global (no missing keys)`. If it prints `would add to platformConfig/global: {…}`, stop and run §7 step 2 first.
2. **Deploy the composite indexes first, and wait until they are built:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
   ```
   - Three new composite indexes: `members (status, role)`, `invites (email, status)` and `invites (status, expiresAt)`. The emulator doesn't check indexes, so the cloud is the first place a missing one would show.
   - If the CLI asks whether to delete indexes that are not in `firestore.indexes.json`, answer **No** and tell me which ones it lists.
   - Console → Firestore → **Indexes → Composite**: wait until all three show **Enabled** (usually a few minutes on an almost empty database).
3. **Deploy the rules and the functions:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,functions
   ```
   - **Rules:** add `invites` (managers read) and `meta/usage` (managers `get`).
   - **Functions:** eight new callables: `inviteMember`, `revokeInvite`, `acceptInvite`, `updateMemberRole`, `removeMember`, `leaveCompany`, `updateCompanySettings`, `getEntitlement`.
   - **Deletion prompt:** the CLI may ask about deleting functions that are not in the source. There should be none; answer **No** if it asks, and tell me which ones it lists.
4. **Backfill `meta/usage` for the existing companies:**
   - Dry run first:
     ```bash
     node scripts/operator/backfill-usage.mjs --project pilotbin-dev
     ```
     Expect one `would create companies/<id>/meta/usage: {"activeMemberCount":1,"pendingInviteCount":0,"itemCount":0,"storageBytes":0}` per company you created (one manager each, no invites yet). It also prints `ok` for any company created after step 3 (`createCompany` writes `meta/usage` itself).
   - Then apply:
     ```bash
     node scripts/operator/backfill-usage.mjs --project pilotbin-dev --apply
     ```
   - Run the dry run once more. Every line should now be `ok`. Report any `drift` or `malformed` line to me; the script never overwrites them.
5. **Check.** Run steps 5.1 and 5.3–5.5 with the script (5.A below), or by hand (5.1–5.6).

   **5.A Automated: `scripts/cloud-check-members.mjs`.**
   - **What it does:** creates two throwaway accounts (`cloud-check-<random>-a@example.com` and `-b@example.com`, verified, created with the Admin SDK) and one test company, runs the checks, and deletes all three again, even when a check fails.
   - **How long:** about 8 minutes. It waits out the recent-sign-in window for the last check.
   - **Refuses:** any project but `pilotbin-dev`, any emulator variable, and a missing or malformed input. It never prints a token, a password or the invite link.
   - **Left behind on purpose:** the two accounts' trial claims (keyed hashes, no personal data; D-057) and their rate-limit counters (removed by the TTL policy).

   1. **Prerequisites, once:**
      ```bash
      gcloud auth application-default login
      gcloud auth application-default set-quota-project pilotbin-dev
      ```
      - Your account needs Firestore, Firebase Authentication admin and Logs Viewer access on `pilotbin-dev`; the project owner has all three.
      - The quota project is what lets the Admin SDK manage Auth users with your own credentials.
   2. **Create an App Check debug token:**
      1. Console → **App Check** → **Apps** → the web app → ⋮ → **Manage debug tokens** → **Add debug token**.
      2. Name it `cloud-check <date>` and let the console generate the value (a UUID), or paste the output of `uuidgen`.
      3. Copy the value, and **Save**.
   3. **Run it**, in an interactive terminal. `read -rs` keeps the debug token out of your shell history and off the screen; `.env.cloud.local` supplies the public web API key and app ID:
      ```bash
      read -rs APP_CHECK_DEBUG_TOKEN && export APP_CHECK_DEBUG_TOKEN
      set -a; source apps/web/.env.cloud.local; set +a
      node scripts/cloud-check-members.mjs --project pilotbin-dev
      ```
      It asks twice, without echoing, for a password for the two throwaway accounts (at least 10 characters, the password policy). Use a new one; it is never stored.
   4. **Read the result:**
      - One `PASS` or `FAIL` line per check:
        - setup;
        - new company gets `meta/usage`;
        - invite, then accept;
        - repeat accept returns `joined: false`;
        - audit entries hold only `inviteId` and `role`;
        - five rounds of parallel demotions;
        - `RECENT_SIGN_IN_REQUIRED` after the window;
        - the token appears nowhere in Firestore or the logs;
        - cleanup.
      - Exit code 0 only if every line is `PASS`.
      - A `FAIL` line ends with one short detail in brackets, from a closed allowlist (`scripts/lib/check-detail.mjs`):
        - **A callable error code,** e.g. `FAIL invite, then accept (RECENT_SIGN_IN_REQUIRED)`.
        - **A named count,** e.g. `(managers=0)`, `(wins=2)`, `(httpStatus=403)`.
        - **A fixed label,** e.g. `(token-in-logs)`, `(not-run)`.
        - **An exception, as `(exception:<step>:<kind>)`** (all cloud checks, 2026-10-24). `<step>` is where it happened: the check line, or a setup sub-step such as `token-exchange`, `create-accounts`, `sign-in`, `create-company`, `invite`, `accept-invite`, `create-item`, `cleanup` or `main`. `<kind>` is the error's code or class: e.g. `auth/invalid-password`, `ECONNRESET`, `grpc-7`, `http-403`, `GaxiosError`, `TypeError`. Both come from closed lists in `scripts/lib/check-detail.mjs`; anything else prints `unlisted`. The message is never printed, so no token, password, ID, email or URL can appear.
          - **A missing quota project:** `(exception:create-accounts:adc-quota-project-missing)` is followed by a line with the fix: `gcloud auth application-default set-quota-project pilotbin-dev` (§11 step 1; a fresh `gcloud auth application-default login` clears it).
          - **Firebase Auth's reason:** when the Admin SDK only says `auth/internal-error`, `<kind>` is Firebase Auth's own reason code if it is on the list, e.g. `(exception:create-accounts:PASSWORD_DOES_NOT_MEET_REQUIREMENTS)`: the password typed doesn't meet the project's password policy (Authentication → Settings → Password policy). Rerun with one that does.

        Anything else prints as `(unlisted)`: never message text, tokens, IDs, emails or links. Tell me the line, and run that check by hand (5.3–5.5) if the detail isn't enough.
   5. **Afterwards, delete the debug token:**
      - In the console: App Check → Apps → the web app → **Manage debug tokens** → delete `cloud-check <date>`.
      - In your shell: `unset APP_CHECK_DEBUG_TOKEN`.

      A debug token lets anyone who has it pass App Check, so it must not outlive the run.
   6. If cleanup printed `FAIL`, delete what is left by hand: Authentication → users `cloud-check-…@example.com`, and Firestore → the company named `Cloud check <id>` with its subcollections.

   **By hand:**
   1. **New companies get the counter:** create a company in the cloud-dev app. `companies/<new id>/meta/usage` exists with `activeMemberCount: 1`.
   2. **The app still works:** sign in and open a company, as before. No `INTERNAL` errors in Logs Explorer.
   3. **Invite and accept over the real callables.** Use the shell setup of check 1 (`$FN`, `$IDT`, `$API_KEY`, an App Check debug token exchanged into `$APPCHECK`) and two accounts you control:
      - **Manager A:** manager of company `$CID`.
      - **Account B:** a second verified account.
      ```bash
      call() { curl -s -X POST "$FN/$1" -H 'Content-Type: application/json' \
        -H "X-Firebase-AppCheck: $APPCHECK" -H "Authorization: Bearer $2" -d "{\"data\":$3}"; echo; }
      TOKEN_A=$(curl -s -X POST "$IDT/accounts:signInWithPassword?key=$API_KEY" -H 'Content-Type: application/json' \
        -d '{"email":"<A>","password":"<pw>","returnSecureToken":true}' | jq -r .idToken)
      TOKEN_B=$(curl -s -X POST "$IDT/accounts:signInWithPassword?key=$API_KEY" -H 'Content-Type: application/json' \
        -d '{"email":"<B>","password":"<pw>","returnSecureToken":true}' | jq -r .idToken)
      call inviteMember "$TOKEN_A" "{\"companyId\":\"$CID\",\"email\":\"<B>\",\"role\":\"manager\"}"
      # → {"result":{"inviteId":"…","token":"…","expiresAt":…}}; set INVITE and TOK from it
      call acceptInvite "$TOKEN_B" "{\"companyId\":\"$CID\",\"inviteId\":\"$INVITE\",\"token\":\"$TOK\"}"
      # → {"result":{"companyId":"…","companyName":"…","role":"manager","joined":true}}
      call acceptInvite "$TOKEN_B" "{\"companyId\":\"$CID\",\"inviteId\":\"$INVITE\",\"token\":\"$TOK\"}"
      # → the same company again, "joined":false
      call getEntitlement "$TOKEN_A" "{\"companyId\":\"$CID\"}"
      # → accessMode, showTrialBanner, and plan.usage {"activeMembers":2,"pendingInvites":0}
      ```
      In the console:
      - the invite document has `status: accepted` and a 64-character `tokenHash`;
      - the token itself appears nowhere in Firestore or the logs;
      - the audit entries `invite.created` and `invite.accepted` show only `inviteId` and `role`.
   4. **Parallel demotions (amendment c)** — A and B are now both managers. Sign both in again right before this (recent sign-in, 5 minutes), then fire the two demotions at the same moment, five times:
      ```bash
      for round in 1 2 3 4 5; do
        call updateMemberRole "$TOKEN_A" "{\"companyId\":\"$CID\",\"uid\":\"<uid B>\",\"role\":\"employee\"}" > a.txt &
        call updateMemberRole "$TOKEN_B" "{\"companyId\":\"$CID\",\"uid\":\"<uid A>\",\"role\":\"employee\"}" > b.txt &
        wait; echo "round $round"; cat a.txt b.txt
        # reset: whoever is still a manager promotes the other back
        call updateMemberRole "$TOKEN_A" "{\"companyId\":\"$CID\",\"uid\":\"<uid B>\",\"role\":\"manager\"}"
        call updateMemberRole "$TOKEN_B" "{\"companyId\":\"$CID\",\"uid\":\"<uid A>\",\"role\":\"manager\"}"
      done
      ```
      **Pass:**
      - Every round has exactly one `{"result":{"changed":true}}`.
      - The other call is `PERMISSION_DENIED` (its caller was demoted first) or `LAST_MANAGER`.
      - After every round the company has exactly one active manager (Firestore → `members`).
      - No `INTERNAL` and no "requires an index" error in Logs Explorer.

      Each reset line has one call that succeeds and one `PERMISSION_DENIED`, which is expected. Two `changed: true` in one round, or a company with no manager, is a **fail**: stop and tell me.
   5. **Recent sign-in:** after 6 minutes without signing in again, `call removeMember "$TOKEN_A" …` returns `RECENT_SIGN_IN_REQUIRED` and changes nothing.
   6. **Clean up:** remove account B from the company (`call removeMember`, with A freshly signed in), and delete the App Check debug token.

### Result — 2026-10-21 (owner, against `pilotbin-dev`)

| Step | Result |
|---|---|
| 1. Config has the three keys | **Pass.** |
| 2. Composite indexes | **Enabled** (all three). |
| 3. Rules and functions | **Deployed.** |
| 4. Backfill `meta/usage` | **Applied:** 11 companies created; the dry run afterwards showed 11 `ok`. |
| 5. Checks, by `scripts/cloud-check-members.mjs` | **Pass:** all eight check lines: setup; new company gets `meta/usage`; invite, then accept; repeat accept returns `joined: false`; audit entries hold only `inviteId` and `role`; five rounds of parallel demotions; `RECENT_SIGN_IN_REQUIRED` after the window; the token appears nowhere in Firestore or the logs. The separate cleanup line also passed (owner confirmed, 2026-10-21): the test company and both accounts were deleted. |

## 10. Production checklist notes (from the `pilotbin-dev` setup, 2026-10-20)
- **App Check enforcement for Firestore and Storage is off by default.** In `pilotbin-dev` both had to be switched on by hand: App Check → APIs → **Enforce**. Code and deploys do not turn it on. Every new cloud project (staging, production) needs the same manual step, verified with a request before and after (runbook check 2).
- **Authentication App Check enforcement is in preview** and was left on **Monitoring**, not enforced. Revisit before launch.
- **Password policy (set on `pilotbin-dev` 2026-10-20):** Authentication → Settings → Password policy → **Require enforcement**, minimum length **10**, no other character rules.
  - It must equal `PASSWORD_MIN_LENGTH` in `packages/shared` (the client validation and the on-screen rule); change both together.
  - Every new project (production; staging is `pilotbin-dev`, D-149) needs the same setting.
  - **Check:** a 9-character sign-up is refused with `auth/password-does-not-meet-requirements`, which the app shows as "Choose a stronger password (at least 10 characters)". A 10-character one succeeds.
    - **Done on `pilotbin-dev`:** passed (owner, 2026-10-27).
  - **Older accounts** with a shorter password are forced to upgrade at sign-in. The app says "Your password no longer meets our requirements… use 'Forgot your password?'".
  - **The new password on a reset** is typed on Firebase's hosted action page (D-041), which the app can't change. The app states the rule on `/reset-password/` first, and the policy is enforced server-side; whether Firebase's page shows the rule itself is unconfirmed (check once by hand).
    - **Done on `pilotbin-dev`:** a 9-character new password on the reset page checked, passed (owner, 2026-10-27).
- **`ensureProfile` returned HTTP 500 on the fresh project, and the first logs did not capture the cause:** `logUnexpected` logged only the error type. `logUnexpected` must log a safe error name and code, so cloud-only failures can be diagnosed.
  - This is now done (D-054): the name, code and a scrubbed message are logged.
  - With that logging the cause showed as `app/no-app`, and it was fixed in D-055. The cause was not the fresh database.
- **Item photos (D-094), in every project (production; `pilotbin-dev`, which is also staging since D-149, at the 7c rollout):**
  - **Staging lifecycle rule:** Cloud Storage → the default bucket → **Lifecycle** → add a rule: **Delete object**, conditions **Age: 1 day** and **Object name matches prefix** `staging/` (with `gcloud storage buckets update gs://<bucket> --lifecycle-file=…`: `{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["staging/"]}}]}`). Staging is top level (`staging/{cid}/…`) so this one prefix covers every company. Code and deploys don't set it. Without it, uploads that were never attached stay forever.
  - **Cross-service rules:** the first deploy of `storage.rules` asks to grant Storage's rules service account access to Firestore (the upload rule reads the membership and the intent). Answer **yes**; without it every upload is refused.
  - **Config:** `rateLimits.photoUploadsPerHourPerUser` (seed: 60). Use `node scripts/seed-config.mjs --project <id> --set rateLimits --apply`. `--add-missing` adds only top-level keys, and `rateLimits` already exists. `--set` replaces the whole map with the seed's values, so check the project's current values first. Until it's set, `createUploadIntent` refuses with `INTERNAL`; nothing else is affected.
  - **App Check on Storage:** enforced, and proven by `cloud-check-photos` (7c), which also records what a tokened download URL is served without (SECURITY §6.4).
  - **Security headers for photos (owner, D-094), when the full CSP is written** (`firebase.json` → `hosting.headers`, D-141; ENVIRONMENT_SETUP §6 step 6):
    - `img-src 'self' https://firebasestorage.googleapis.com blob:`. The photos and thumbnails are Storage download URLs; `blob:` is the Add item preview.
    - `connect-src` must include `https://firebasestorage.googleapis.com` (the uploads), next to the Auth, Firestore, Functions and App Check endpoints.
    - `Permissions-Policy: camera=()` is fine: the picker is a file input, never `getUserMedia`.
    - **Check after deploying the headers:** add, replace and remove a photo, see the list thumbnails and the Add item preview, with the browser console showing no CSP violation.
- **A custom sender domain for Firebase Auth emails (owner, 2026-10-26, D-104):** Firebase's default sender (`noreply@<project>.firebaseapp.com`) lands in spam; on `pilotbin-dev` an invited person's verification email did, which led to D-104. Before launch, in every project that sends to real people (staging, production):
  - **A sender address on a domain we own** (for example `no-reply@` on the product's domain): Authentication → Templates → the pencil on any template → **Customize domain**, then add the DNS records the console shows and wait for it to verify.
  - **SPF and DKIM:** the records from that step, on the domain's DNS; keep one SPF record per domain (merge with any existing one), and add a DMARC record (`p=none` to start, with a reporting address) so the results can be read.
  - **Customised wording:** the sender name ("Pilotbin") and the subject and body of the verification, password-reset and email-change templates, in plain words that say what the email is for and that it can be ignored if unexpected.
  - **Tested with Gmail, Outlook and iCloud:** sign up a fresh address at each, and check that the verification email arrives in the inbox (not spam or junk), and that the message headers show SPF, DKIM and DMARC as `pass`. Repeat for a password reset.
- **`integrityCheck` alerts (D-092):** Cloud Logging → Log-based alerts, in every project that runs the job (production at least; `pilotbin-dev` optional). Both notify the operator's email channel.
  - **Drift:** a log-based alert on
    ```
    resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND severity=ERROR
    ```
    The line holds the company and item IDs only. Look the item up in Firestore, compare its History, and correct it from History (D-091) if a person confirms it; the job never repairs anything.
  - **A missed run (owner, 2026-10-23: only a clean run counts):** an alert when no **healthy** run line has been written in **36 hours**. A healthy run line is the job's INFO line with `failed` equal to 0:
    ```
    resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND severity=INFO AND jsonPayload.failed=0
    ```
    - **How the filter is written:** it is the filter the trials check reads for `sweepTrials` (§11), with this job's names, plus two terms. `severity=INFO` keeps only the run line, the one INFO line the job writes (mismatches are ERROR, per-company failures WARNING). `jsonPayload.failed=0` keeps only runs in which every company was checked. `failed` is logged as a number, and Cloud Logging compares `jsonPayload` numbers numerically, so `=0` matches it; don't quote the 0.
    - **How to set it up:** a log-based metric (counter) on that filter, and an alerting policy on the metric with a **metric-absence** condition of 36 h, notifying the operator's email channel.
    - **What fires it:** the job didn't run, it ran and crashed before its run line, or it ran and at least one company couldn't be checked (for example, the `stockMovements (itemId, delta)` index is missing or still building). Since the job runs daily at 03:15 UTC, one such day fires it.
    - **When it fires:** check the scheduler job (`firebase-schedule-integrityCheck-northamerica-northeast2`), then the function's logs. A run line with `failed` > 0 comes with one WARN `integrityCheck failed for one company` per company, giving its company ID and error code.
    - **Found 2026-10-27: this can't be built as written.** Cloud Monitoring caps a metric-absence window at 23.5 hours, so a 36-hour absence condition isn't possible. The options, and the exact steps for the drift alert and for checking the 03:15 run, are in §33; the missed-run alert waits for the owner's choice (§33.4).
- **Added 2026-10-27, from what was built since this list was written:**
  - **App Check debug mode (D-095):** no build may contain a debug token. `NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN` is never set in a hosting provider's environment (the E2E build check refuses a build holding one, but only CI's build). In staging and production, App Check → Apps → the web app → **Manage debug tokens** is empty. On `pilotbin-dev`, every debug token is deleted after the check that used it (§13.5, §15).
  - **Confirm requests (D-093, D-109, D-110, D-111), in every project:**
    - **Indexes:** 53 composite indexes `READY` since D-137 (49 when this was written; `gcloud firestore indexes composite list --project <id> --format="value(state)" | sort | uniq -c`), including `confirmRequests (status ↑, createdAt ↓)`, `(audienceKeys CONTAINS, status ↑, createdAt ↓)` and `(audienceKeys CONTAINS, status ↑, remaining ↑)`; and the single-field exemption on `items.confirmRequestId` (`gcloud firestore indexes fields describe confirmRequestId --collection-group=items --project <id>`).
    - **Order:** rules and indexes before the functions, and the web app with the functions (§28, §29).
    - **Caps are code, not config:** 200 items a request, 100 open requests a company, 20 people a request; nothing to seed.
    - **Not measured on dev (D-111), to watch after launch:** what the send's `count()` locks in production (look for `sendConfirmRequest` retries or slow sends in its logs); the banner's two aggregation reads on every Items view and again when the page comes back into view (part of the read-budget review); the rules' read of a request item's request (R-06, with the D-060 item in IMPLEMENTATION_PLAN).
  - **The cloud checks and the leftovers sweep (D-113):** every cloud check refuses any project but `pilotbin-dev`: never point one at production. `pilotbin-dev` is also staging (D-149, `staging.pilotbin.com`), so the checks' test companies and throwaway accounts live in staging's data while they run (each company sees only its own data). The sweep matches only the items check's own names. Before launch, confirm production holds no `cloud-check-…@example.com` account and no company named `Cloud check …`. The items check's output now names test company IDs and throwaway accounts' emails: keep it out of shared channels like any operator output.
  - **Photos:** the Android HEIC step of §15.6 was skipped on dev (no Android phone): pick, re-encode and upload a HEIC photo on a real Android phone in staging before launch.
  - **New projects and App Engine:** a scheduled-function deploy to a new project must not ask to create an App Engine app (on `pilotbin-dev` the deploy never asked: confirmed by the owner, 2026-10-27). If it asks, stop.
  - **Production is `pilotbin-prod`** (`app.pilotbin.com`, RELEASE_RUNBOOK; its own reCAPTCHA Enterprise key and web config in `firebase/web-apps.json`, D-147). The bare project `pilotbin` (closed as an open item, owner, 2026-10-27) was once reserved for production but was never used for it: nothing points at it, its billing is unlinked, and the duplicate reCAPTCHA key found in it was deleted on 2026-10-27. Never deploy to it.

## 11. Phase 2 task 7: `sweepTrials` and the operator scripts (D-069, 2026-10-21)

Run in this order, from the repo root. Nothing here changes a customer's access by itself: the resolver already makes an ended trial read-only (D-059). `sweepTrials` only brings the stored status and hint into line and records the audit entry and event.

1. **Credentials (already set up in §9):** you need `gcloud auth application-default login` and `gcloud auth application-default set-quota-project pilotbin-dev`. Your Owner role covers everything below: Firestore, Cloud Scheduler (`cloudscheduler.jobs.run`), Logs Viewer and Auth admin.
2. **Enable the Cloud Scheduler API:**
   ```bash
   gcloud services enable cloudscheduler.googleapis.com --project pilotbin-dev
   gcloud services list --enabled --project pilotbin-dev --filter=cloudscheduler
   ```
   The second command should list `cloudscheduler.googleapis.com`.
3. **Deploy the new index first, and wait until it is built:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
   ```
   - One new composite index: collection ID `billing`, scope **Collection group**, fields `status` ↑ and `trialEndsAt` ↑.
   - If the CLI asks to delete indexes that are not in `firestore.indexes.json`, answer **No** and tell me which ones it lists.
   - Console → Firestore → **Indexes → Composite**: wait until it shows **Enabled**. Until then the sweep fails its query, logs an error, and tries again the next hour; nothing is harmed.
4. **Deploy the rules and the functions:**
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,functions
   ```
   - **Rules:** two new server-only paths, `companies/{cid}/events` and `operatorAuditLog`. Clients are denied both, as before (default deny).
   - **Functions:** one new scheduled function, `sweepTrials(northamerica-northeast2)`. The existing callables are updated; none is new or removed.
   - **App Engine (D-069 addition):** 2nd-gen scheduled functions should not need an App Engine app. **If the deploy asks you to create one, or to pick an App Engine location, stop (answer No, or Ctrl+C) and tell me.** If it only says it is enabling `cloudscheduler.googleapis.com`, that's fine.
   - **Deletion prompt:** answer **No** to deleting any function, and tell me what it lists.
5. **Check the job exists:**
   ```bash
   gcloud scheduler jobs list --location northamerica-northeast2 --project pilotbin-dev
   ```
   Expect one job, `firebase-schedule-sweepTrials-northamerica-northeast2`, with schedule `5 * * * *`, time zone `UTC` and state `ENABLED`. Don't edit or delete it in the console; the next deploy owns it.
6. **Run the trials check: `cloud-check-trials`.**
   - **What it does:** creates one throwaway account (`cloud-check-<random>-trials@example.com`) and one test company. It ends that company's trial with the Admin SDK and checks that writes are already refused. It then forces the job twice: the first run must end the trial (status, hint, one system audit entry, one event), and the second must change nothing. Finally it runs `extend-trial`, then `extend-trial` again (no change), then `suspend-company` and `unsuspend-company`, all on its own company only. It checks the audit trail and deletes everything it made, even when a check fails.
   - **How it watches the job:** through each run's log line. Cloud Logging allows only 60 log reads per minute per project, shared with anyone viewing the project's logs at the time, so the check reads at most every 10 seconds and backs off on `429`. The second run is forced only after the run that ended the trial has logged. The step passes only on a later run that reports `expired 0`, and only if the company is unchanged.
   - **How long:** usually 3–8 minutes. It waits up to 4 minutes for the trial to end, then up to 6 minutes each for the two log lines.
   - **Side effect:** the job also ends any other overdue trial on `pilotbin-dev`. That is its normal work.
   - **Refuses:** any project but `pilotbin-dev`, emulator variables, a key file in `GOOGLE_APPLICATION_CREDENTIALS`, malformed inputs, and a non-interactive terminal. It never prints a token, a password, the debug token, the operator's email or the reason.
   1. **Create an App Check debug token**, as in §9 step 5.A.2.
   2. **Run it** in an interactive terminal:
      ```bash
      pnpm --filter @pilotbin/functions build:operator
      read -rs APP_CHECK_DEBUG_TOKEN && export APP_CHECK_DEBUG_TOKEN
      set -a; source apps/web/.env.cloud.local; set +a
      node scripts/operator/dist/cloud-check-trials.mjs --project pilotbin-dev
      ```
      It asks twice, without echoing, for a password for the throwaway account (at least 10 characters).
   3. **Read the result:**
      - One `PASS`/`FAIL` line per check:
        - setup;
        - writes refused before any sweep;
        - the sweep ends the trial;
        - the second run changes nothing;
        - `extend-trial`;
        - `extend-trial` again changes nothing;
        - suspend/unsuspend;
        - the audit trail (who and why only in `operatorAuditLog`);
        - cleanup.
      - Exit code 0 only if every line is `PASS`.
      - A `FAIL` detail comes from the same closed allowlist as §9 (`scripts/lib/check-detail.mjs`), e.g. `(not-expired)`, `(no-quiet-run-log)`, `(auditEntries=2)`.
   4. **Delete the debug token** afterwards (§9).
7. **The operator commands, for your own use.** All three are dry runs unless you add `--apply`. With `--apply` they ask you to type the last 6 characters of the company ID, and they refuse if the subscription changed since it was shown.
   ```bash
   pnpm operator extend-trial --project pilotbin-dev --company <id> --until 2026-11-30 --reason "beta extension"
   pnpm operator suspend-company --project pilotbin-dev --company <id> --reason "…"
   pnpm operator unsuspend-company --project pilotbin-dev --company <id> --reason "…"
   ```
   - **`--until`:** the last day of the trial, which runs to 23:59 in the company's time zone. It is never earlier than the current end, and at most 90 days from today. Running it twice changes nothing.
   - **What's written:** the subscription, the company's access hint, a company audit entry shown to its managers as "Pilotbin …" (without your email or the reason), and `operatorAuditLog` (your verified email and the reason).
   - **Refuses:** a key file (`GOOGLE_APPLICATION_CREDENTIALS`) and any project but `pilotbin-dev`. Production is added deliberately in Phase 10.
8. **Tell me:**
   - whether the deploy asked about App Engine;
   - the `gcloud scheduler jobs list` line;
   - the check's output, all lines;
   - any prompt you answered No to.

### First run — 2026-10-21 (owner, against `pilotbin-dev`)
- **`a second sweepTrials run changes nothing`:** `FAIL (httpStatus=429)`. The sweep was correct: the logs show the ending run (expired 1, 21:40:39 UTC), the forced second run (expired 0, failed 0, 21:40:43), and the hourly :05 run on its own.
- **Where the 429 came from:** the check's own Cloud Logging read (quota). The check could also have passed on the ending run's own line.
- **Fixed in the check (D-069 amendment).** `sweepTrials` also gained `concurrency: 1`, so the next deploy changes the function. Rerun steps 4 to 6 after it.

### Result — 2026-10-21 (owner, against `pilotbin-dev`, after the fix and the redeploy)
- **The trials check (step 6):** every line `PASS`, cleanup included:
  - writes refused before any sweep;
  - the sweep ends the trial;
  - a second run changes nothing (now seen as a later run with expired 0);
  - `extend-trial`, and the same date again;
  - suspend/unsuspend;
  - the audit trail.
- **The check printed nine `PASS` lines:** eight checks plus cleanup. An earlier report of "ten" was a miscount (owner).
- **The job (step 5):** `firebase-schedule-sweepTrials-northamerica-northeast2`, `5 * * * *` (UTC), `ENABLED`.
- **App Engine (step 4):** the deploy did not ask for an App Engine app (owner; confirmed 2026-10-27: it never asked).

## 12. Settings simplification: deploy, default units, migration (D-070, 2026-10-22)

Run in this order, from the repo root, after the commits are pushed. Credentials are as in §11 step 1.

**Why the order:** until the migration has run, `pilotbin-dev` companies still store follow-up timing in hours and may have a phone or address. The new code reads those through the shared tolerant read, so steps 1 to 3 never refuse an existing company.

1. **Deploy the functions and the web app together.** Functions:
   ```bash
   pnpm exec firebase deploy --project pilotbin-dev --only functions
   ```
   - Rules and indexes are unchanged.
   - Answer **No** to any function deletion, and tell me what it lists.
   - **The web app:** use the same tree for your cloud-dev build (`pnpm dev:web:cloud`, or however you serve it). An old page against the new functions would only get `INVALID_INPUT` when saving hours, phone or address.
2. **Check the old shape still works** before migrating. Open the settings page of an existing company:
   - it loads;
   - the follow-up fields show days (for example 24 hours shows as 1);
   - no phone, address or Units section appears.

   Save the stock switch once; it should say "Saved."
3. **Give new companies the eight default units.** Dry run, then apply:
   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --set defaultUnits
   node scripts/seed-config.mjs --project pilotbin-dev --set defaultUnits --apply
   ```
   - The dry run shows `defaultUnits` changing to each, pair, box, pack, case, roll (0), kg (3), litre (2).
   - Existing companies are not touched: they keep their lists.
   - Create a test company afterwards if you want to see the new list.
4. **Migrate the companies.** Dry run first:
   ```bash
   pnpm operator migrate-company-settings --project pilotbin-dev
   ```
   - It prints only counts and field names: `Companies to migrate: N`, then `followUp: x, phone: y, address: z`.
   - A `Left alone` line means a company that would still be invalid after conversion. Tell me the count; nothing is changed for it.

   Then apply, in an interactive terminal, typing the number it shows:
   ```bash
   pnpm operator migrate-company-settings --project pilotbin-dev --apply
   ```
   - Expect `Done: migrated N, already migrated 0, left alone 0, failed 0.`
   - Each migrated company gets an `operatorAuditLog` entry, plus a company entry its managers see in Activity as "Pilotbin moved follow-up timing to days, …", with field names only.
5. **Confirm:**
   - Run the dry run once more: it should say `Nothing to migrate.`
   - In the console, open one migrated company: `settings.followUp` has `minDaysBeforeFirst`, `minDaysBetween` and `maxPerRequest`; there is no `phone` or `address`; `version` went up by one.
   - Open that company's Activity page and find the migration entry.
6. **Tell me:**
   - the counts from the dry run and from `--apply`;
   - any `Left alone` or `failed` count;
   - any prompt you answered No to.

   Then I remove the tolerant read and the migration command in a small follow-up commit (pre-launch checklist).

### Result — 2026-10-22 (owner, against `pilotbin-dev`)
- **Migration (step 4):** applied; 11 companies converted. The second dry run said `Nothing to migrate.`
- **Afterwards:** the tolerant read and `pnpm operator migrate-company-settings` were removed (D-070). The commands in steps 4 and 5 no longer exist. A company in the old shape would now be refused.
- **Not reported separately:** the dry run's per-field counts, any `Left alone` or `failed` count, and the steps 2 and 5 checks.

## 13. Phase 3 and 4a rollout: indexes, rules, functions, web (D-072–D-083, 2026-10-22)

Phase 3 so far goes out together: reference data, custom fields, items and the item list (D-072–D-076), employees creating items (D-077), the item screens (D-078–D-080), the names fix (D-082), and Phase 4a: `adjustStock` and the History indexes (D-083). Photos (slice 7) come after this rollout.

**Order matters:**
- Until an index is built, every item list that needs it fails with `FAILED_PRECONDITION`.
- So indexes go first, and nothing else goes out until all 38 are built.
- Then rules, then functions, then the web app.

Run from the repo root, after the commits are pushed. Credentials are as in §11 step 1 (`gcloud auth application-default login`, quota project `pilotbin-dev`).

### 13.1 Indexes, and wait until every one is built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
```
- **What it adds:** the 32 `items` composite indexes (D-076), and two for an item's History (D-083): `stockMovements (itemId, createdAt ↓)` and `auditLog (targetType, targetId, createdAt ↓)`. The members, invites and billing indexes (4) and the 5 `rateLimits` field exemptions are unchanged. That makes 38 composite indexes in all.
- **Deletion prompt:** if the CLI offers to delete indexes that aren't in `firebase/firestore.indexes.json`, answer **No**, and tell me what it lists.

**Confirm they're built.** Run this until it prints exactly one line, `38 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
- **While building:** you'll see a second line, e.g. `   9 CREATING` next to `  29 READY`. Wait a minute and run it again. On an almost empty database this usually takes a few minutes, and can take up to about 20.
- **`NEEDS_REPAIR`:** stop, and tell me.
- **A total other than 38:** stop, and tell me the lines.
- **In the console instead:** Firestore → **Indexes** → **Composite**. Every row must show **Enabled**, not **Building…**.

**What "still building" looks like** if something queries too early:
- **In the app:** the item list shows "We couldn't load the items. Check your connection and try again." Retrying won't help until the index is built.
- **In a direct query** (or the items check below, which prints `FAIL … (index-building)`): `FAILED_PRECONDITION` with the text:
  ```
  The query requires an index. That index is currently building and cannot be used yet. See its status here: https://console.firebase.google.com/v1/r/project/pilotbin-dev/firestore/indexes?create_composite=…
  ```
- **A missing index looks different:** "The query requires an index. You can create it here: …" (the check prints `(index-missing)`). Don't create it from that link. Tell me: the index belongs in `firestore.indexes.json`, and the guard test should have caught it.

### 13.2 Rules

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules
```
- **Members read:** categories, suppliers, locations, custom fields, items and stock movements.
- **Writes:** no client writes any of them, and stock movements are never updated or deleted.
- **Unchanged:** `uniq` and `events` stay closed.

### 13.3 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New callables (13):**
  - `createReferenceEntry`, `updateReferenceEntry`, `archiveReferenceEntry`, `restoreReferenceEntry`;
  - `createCustomField`, `updateCustomField`, `archiveCustomField`, `restoreCustomField`;
  - `createItem`, `updateItem`, `archiveItem`, `restoreItem`;
  - `adjustStock` (D-083: used, added or counted stock; no screen uses it until 4b).
- **Updated:** the existing 12 callables and `sweepTrials`.
- **Who may do what (D-077, amended by D-131 and D-135):** employees create items and categories, and set stock levels on new items while the company's "Set low-stock levels" switch is on (its default; off, `STOCK_LEVELS_MANAGERS_ONLY`). Editing items is the "Edit item details" switch (off by default); archiving and restoring stay with managers.
- **Deletion prompt:** answer **No** to any function deletion, and tell me what it lists.
- **List the deployed functions:**
  ```bash
  pnpm exec firebase functions:list --project pilotbin-dev
  ```
  It should list 26 functions, all in `northamerica-northeast2`: the 25 callables and `sweepTrials`.

### 13.4 The web app (local, against `pilotbin-dev`)

```bash
pnpm dev:web:cloud
```
- Use the same tree you deployed from.
- Open <http://localhost:3000>. A signed-in member now lands on **Items**.
- Hosting comes later; nothing is deployed for the web app.

### 13.5 The items check: `cloud-check-items`

- **What it does:**
  - **Setup:** creates three throwaway accounts (`cloud-check-<random>-manager`, `-employee` and `-outsider@example.com`) and two companies. The employee joins company A through a real invite; the outsider owns company B.
  - **Checks:**
    - the item callables;
    - the item list queries under the real indexes and rules, read over the Firestore REST API as the employee would read them;
    - the initial stock movement;
    - the item limit under parallel creates;
    - refusals for the outsider and for forged ID tokens;
    - the member list for managers only (D-096), from §16 on;
    - the order link (D-097), from §17 on;
    - `adjustStock` from two users at once (D-083);
    - a manager correcting an employee's change (D-091);
    - History's filters (D-100) and the Usage sums (D-101), from §20 and §21 on;
    - an employee's `leaveCompany` refused (D-102), from §22 on;
    - an employee-only account's `createCompany` refused (D-106), from §23 on;
    - the confirm-request flow at exactly 200 items, and a 201st refused (D-093, D-109), from §26 on;
    - an answer's counted part in Usage (D-109), from §32 on: received 10, counted 7, as the employee Used 3 of which counted 3;
    - who is asked (D-111), from §29 on: a request to the manager alone, which the employee can neither get nor list; the employee's two lists, the banner's sums and the item page's query under the real rules and indexes; a removed account refused (`MEMBER_NOT_FOUND`);
    - a field on some items (D-115), from §35 on: a manager creates it and sets it on one item; as the employee, that item shows it and a second doesn't; required with it refused on create and update;
    - one forced `integrityCheck` run (D-092), from §14 on.
  - **Cleanup:** deletes everything it made, even when a check fails.
- **How long:** about one to two minutes; from §14 on, about three to ten, because it waits for the integrity run.
- **Refuses:**
  - any project but `pilotbin-dev`;
  - emulator variables;
  - a key file in `GOOGLE_APPLICATION_CREDENTIALS`;
  - malformed inputs;
  - a non-interactive terminal.

  It never prints a token, a password, an ID or an email.
- **Left behind on purpose:** the accounts' trial claims (keyed hashes, D-057) and their rate-limit counters (removed by the TTL policy), as with the members check.

1. **Create an App Check debug token**, as in §9 step 5.A.2.
2. **Run it** in an interactive terminal:
   ```bash
   pnpm --filter @pilotbin/functions build:operator
   read -rs APP_CHECK_DEBUG_TOKEN && export APP_CHECK_DEBUG_TOKEN
   set -a; source apps/web/.env.cloud.local; set +a
   node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
   ```
   It asks twice, without echoing, for a password for the three throwaway accounts (at least 10 characters). Use a new one; it is never stored.

   **Leftovers of earlier runs (D-113).** Before its checks, it lists anything an earlier run made and couldn't delete, one `WOULD DELETE leftover company <id> (<name>)` or `WOULD DELETE leftover account <email>` line each, and deletes nothing. Only the check's own are listed: accounts named `cloud-check-<run>-manager|employee|outsider@example.com`, and companies named `Cloud check <run>`, `… a` or `… b` whose members are all accounts of that same run; each made at least two hours ago. Read the list; to delete exactly those, run again with `--sweep-leftovers` added after `--project pilotbin-dev`: it prints `DELETED leftover …` for each, then runs as usual. If it can't look, it says `leftovers not swept (…)` and runs anyway. No service-account key is used: the same credentials as §11 step 1.

   **A cleanup that failed** is the last `FAIL` line, followed by `LEFT BEHIND company <id>` and `LEFT BEHIND account <email>` lines naming what this run left; the next run lists them (once two hours old).
3. **Read the result:** one `PASS` or `FAIL` line per check, twenty-six from §35 on (twenty-five from §32, twenty-four from §29, twenty-three from §26, twenty-two from §23; twenty in all at first: twelve before §14, fourteen before §16, fifteen before §17, eighteen before §20, nineteen before §21: line 18 is new there).
   1. **Setup:** App Check token, three accounts, two companies, an employee by invite.
   2. **Create:** a manager and an employee create items; the employee's stock levels are stored while "Set low-stock levels" is at its default (on). The check then turns that switch off on its own throwaway company: the employee's levels are refused with `STOCK_LEVELS_MANAGERS_ONLY` and nothing is written; the switch is removed again (D-131, D-135).
   3. **SKU clash:** a live SKU is `SKU_TAKEN`, and an archived one `SKU_TAKEN_ARCHIVED`, in any case.
   4. **List queries, as the employee:**
      - name, lowest-quantity and recently-updated sorts;
      - a category facet;
      - low stock;
      - archived;
      - the search "pr", whose name branch and SKU branch each find their own item.

      Each must return exactly the expected items, in order.
   5. **Every list shape:** all 52 list shapes the app can ask for (64 queries) run under the real indexes; from §36 also the dashboard's queries (D-116): the three item counts and the two to-confirm sums as the employee and as the manager, and the open-requests list as the manager; from §37 also the low-stock list and recent activity as both (D-117).
   6. **The initial movement:**
      - it exists;
      - the employee and the manager read it;
      - neither can update, delete or create a movement (every attempt 403);
      - the movement is unchanged afterwards.
   7. **The item limit, three rounds:** the limit is set to one more than the current count (`limitOverrides.maxItems` on the test company only). The manager and the employee then create at the same moment. Each round, exactly one wins and the other gets `PLAN_LIMIT_EXCEEDED`.
   8. **`itemCount`:** it equals the active items, and there is one movement per item ever created.
   9. **Another company's member:** the outsider reads no item, list or movement of company A (403), but does read their own company.
   10. **Forged ID tokens:** the outsider's token rewritten to claim the manager's uid, and the same claims unsigned. Neither reads an item, a list or a movement, and `getEntitlement` refuses them (401).
   11. **The member list (D-096):** the employee reads their own member document (the control), and is refused (403) the manager's document and the list; the manager lists the members. Details: `(reads-allowed)` (the old rules are still deployed: §16.1), `(control-refused)`, `(httpStatus=N)`.
   12. **Order link, create (D-097):** first the check lifts its own item-limit override from line 7 (the first run on 2026-10-25 failed here with `(PLAN_LIMIT_EXCEEDED)` because it didn't). Then the employee creates "Link ink" with ` HTTPS://www.Example.com/ink ` (spaces and capitals on purpose). It must be stored as `https://www.example.com/ink`, and the item's one audit entry must say `orderLink: added` and not contain the address. Details: `(link-not-normalised)` (the functions aren't redeployed: §17.1), `(link-in-audit)`.
   13. **Order link, unsafe:** a `javascript:` link is refused with `INVALID_INPUT`, both on a new item (no item is created) and on the manager's edit of "Link ink" (its link is unchanged). `(writes-allowed)` means one went through.
   14. **Order link, employee:** the employee changing "Link ink"'s link, then clearing it, is refused with `PERMISSION_DENIED` each time, and the link is unchanged.
   15. **`adjustStock` from two users at once:**
       - the manager and the employee each use 1, six times, at the same time, on an item at 20 with a minimum of 10;
       - exactly 8 must be left;
       - the 12 movements must form one unbroken chain from 20 to 8;
       - there must be exactly one `item.low_stock` event, for the movement from 11 to 10;
       - one of the changes carries a note (D-086): it must be on exactly that movement, and in no event or audit entry.

       Before this, the check lifts its own item-limit override from line 7, if line 12 hasn't already.
   16. **Correcting a change (D-091):**
       - the employee uses 5 of a new item at 10;
       - the employee's own `correctMovement` on it is refused with `PERMISSION_DENIED`;
       - the manager corrects it to "used 3": applied once, the quantity is 7;
       - the same submission sent again returns `applied: false` and the same correction;
       - a second correction (to "used 4") is refused with `ALREADY_CORRECTED`;
       - the quantity is still 7, the item has exactly three movements, and the correction is `+2`, by the manager, pointing at the employee's change, with its note.
   17. **History's filters (D-100):** every chip, with and without Only mine and a 30-day range, runs under the real indexes: 24 queries as the manager; the employee's same 24 must run on movements and be refused (403) on the audit log. Details: `(index-building)` (§20.1: wait), `(index-missing)` (the indexes aren't deployed), `(reads-allowed)` (the employee read the audit log: the rules are wrong), `(httpStatus=N)`.
   18. **Usage (D-101):** the item page's sums, under the real index, as the employee: the stock race's item must show Used 12 and Received 0 (twelve uses of 1), the corrected item Used 3 ("used 5" corrected to "used 3"); the counted amounts 0. Details: `(index-building)` (§21.1: wait), `(index-missing)`, `(used=N)` or `(received=N)` (the functions aren't redeployed: §21.2), `(counted=N)`, `(httpStatus=N)`.
   19. **Leave (D-102):** the employee's `leaveCompany` is refused with `PERMISSION_DENIED`, and they stay an active member.
   20. **Create company (D-106):** an employee-only account's `createCompany` is refused with `PERMISSION_DENIED`; no company is made.
   21. **Confirm requests (D-093, D-109):** 201 items in a location refused with `CONFIRM_TOO_MANY_ITEMS`, nothing written; exactly 200 in a category sent without touching any item's `updatedAt` or `version`; the employee answers one; the manager cancels the rest.
   22. **Who is asked (D-111):** a request to the manager alone, which the employee can neither get nor list; the employee's two lists, the banner sums and the item page's query under the real indexes and rules; a removed account refused with `MEMBER_NOT_FOUND`.
   23. **Usage's counted part (D-109):** the employee receives 10, then answers a request by counting 7: as the employee, Used 3 (inside it), Received 10, of which counted 3 lower and none higher.
   24. **The integrity job, forced once (D-092):**
       - the check creates one more item at 4, then sets its quantity to 5 with the Admin SDK: drift on purpose, in its own company only;
       - it forces the job (`gcloud scheduler jobs run`, through the API) and reads the job's log lines from that moment;
       - **PASS** when a run reports that item (one ERROR line), reports no other item of the test company, and failed no company. Every other item there was changed only through the callables, so this also proves they match their movements under the real index.
       - The job only reads: forcing it is one extra run over `pilotbin-dev`. Drift in someone else's company on `pilotbin-dev` doesn't fail the check (the job's ERROR lines for it are still worth reading).
       - If the drift alert (§10) is set up on `pilotbin-dev`, it fires once for this run. That's expected.
   25. **Cleanup:** both test companies and the three accounts are deleted; anything that couldn't be is named on `LEFT BEHIND` lines after it (D-113).

   - Exit code 0 only if every line is `PASS`.
   - A `FAIL` detail comes from the closed allowlist (`scripts/lib/check-detail.mjs`), e.g. `(index-building)`, `(wrong-results)`, `(wins=2)`, `(quantity=9)`, `(chain-broken)`, `(note-leaked)`, `(httpStatus=403)`, `(PLAN_LIMIT_EXCEEDED)`.
   - **Line 24's details:** `(failed=N)` (a company couldn't be checked: usually the `stockMovements (itemId, delta)` index isn't built, see §14.1), `(false-mismatch)`, `(drift-not-reported)`, `(no-integrity-run-log)` (no run line in 8 minutes: check the scheduler job), `(logs-throttled)`, `(scheduler-run)` or `(httpStatus=404)` (the job doesn't exist yet: the functions aren't deployed).
   - **`(index-building)`:** go back to 13.1 and wait. **Anything else:** tell me the line.
4. **Delete the debug token** afterwards (§9 step 5.A.5).
5. **If cleanup printed `FAIL`:** delete what is left by hand:
   - Authentication → users `cloud-check-…@example.com`;
   - Firestore → the companies named `Cloud check <id> a` and `… b`, with their subcollections.
   - Or, from D-113: the `LEFT BEHIND` lines name them, and a run two or more hours later lists them as `WOULD DELETE leftover …`; run it with `--sweep-leftovers` to delete exactly those (step 2's note).

### 13.6 By hand in the app, after the rollout

Use the cloud-dev app (13.4) with two accounts you control: a **manager** (a company with no items yet) and an **employee** (invite them from **Members**, and accept in another browser profile).

**As the manager:**
1. **Items (empty):** the landing page after sign-in, with the empty state and **Add item**. On a phone width, the add button doesn't cover the list.
2. **Add item:**
   - **Errors:** save with no name and a starting quantity of `2.5` on a whole-number unit. Each field shows its error, and focus goes to the first.
   - **Then fill it in:**
     - a name and a SKU;
     - **Category → New category…**: name it, and it's selected;
     - **Unit → Other…**: a new unit and its decimals;
     - a starting quantity;
     - a minimum.
   - **Save:** the item's page opens.
3. **Add three or four more**, with different quantities, at least one below its minimum, and one in the same category.
4. **The list:**
   - **Search:** a name prefix, then a SKU prefix. Search sorts by name, and the screen says so.
   - **Show:** Low stock.
   - **Filter by:** the category.
   - **Sort:** Lowest stock first, then Recently updated.
   - No "We couldn't load the items" anywhere. If it appears, see 13.1.
5. **Item page:** the details, the stock section with its unit, and the custom fields if you added any.
6. **Edit:**
   - rename the item and change its SKU;
   - change the unit of an item with stock: the confirmation dialog says quantities won't be converted, then the save goes through.
7. **SKU clash:** add an item with another item's SKU in different case. It's refused, with its own message.
8. **Archive and restore:**
   - archive an item from its page; it leaves the list and appears under **Show → Archived**;
   - adding an item with the archived item's SKU gets the "An archived item already uses the SKU" message;
   - restore it.
9. **Activity:** the new category, the new unit, and the item's creation, edits, unit change, archive and restore are all there.
10. **Stock: the Update dialog** (D-087), on an item at, say, 12:
    - **Decrease with a note:**
      - **Update** opens with Quantity 12 and the line "Confirm quantity 12 box";
      - set it to 10: the line reads "Used 2 box: 12 → 10 box";
      - type a note: under the field it says "Visible to your team in History", and the counter counts up to 200. Then **Save**;
      - the notice reads "Used 2 box. Now 10 box.", and the stock and status update at once.
    - **Increase:** set it to 13, with no note: "Added 3 box: 10 → 13 box", then **Save**.
    - **Confirm with no change:** open **Update** and save as it is. The button says **Confirm**, and the notice reads "Confirmed 13 box."
    - **A conflict from a second tab:**
      - open the same item in a second tab, open **Update** in the first tab, and leave it open;
      - change the stock in the second tab;
      - back in the first tab, save a new quantity;
      - the dialog says the stock changed to the new number and offers **Apply my change to the new quantity** and **Keep my total**, each with its result shown first.

      Try **Apply my change** once and **Keep my total** once (open the conflict twice). Each saves what its line said.
11. **History** (D-085), at the bottom of that item's page:
    - newest first, with the date and time under each entry;
    - as a manager, it shows the item's creation, edits, archive, restore, unit change and every stock change;
    - the note appears under its entry, as plain text;
    - "Load more" appears only after 25 entries.
12. **Catalog:**
    - **Categories, suppliers, locations:** add, rename, archive and restore one of each, the supplier with an email and phone. No supplier email or phone appears in Activity.
    - **Custom fields:** add a choice-list field and archive one option. It shows on **Add item**, without the archived option.

**As the employee:**

13. **Items:**
    - lands on Items and sees the list;
    - **Show** has no Archived option;
    - an item's page has no **Edit**, **Archive** or **Restore**, but does have **Update**.
14. **Add item:**
    - no Minimum or Reorder fields;
    - **New category…** works;
    - the item saves and opens on its page.
15. **Update and History:**
    - **Update** works as for the manager;
    - History shows **stock changes only**: no edits, archives, restores or unit changes, and no "added the item" audit entry. It does show the item's first stock entry, "added the item (12 box)", from the initial movement;
    - notes show under their entries.
16. **Catalog:** only the managers-only notice.

**Then tell me:**
- the gcloud index count line, and how many functions `functions:list` showed;
- any prompt you answered No to;
- the items check output, all lines;
- anything in the by-hand list that didn't match.

**Afterwards:** the read-cost budget (D-076) is one page at most 25 reads. To see it, open Items on a company with more than 25 items, then compare Firestore → **Usage** → reads before and after (the console lags by a few minutes). It's a sanity check, not a gate.

### Result — 2026-10-23 (owner, against `pilotbin-dev`)
- **Indexes (13.1):** `38 READY`.
- **Functions (13.3):** 26 listed.
- **Items cloud check (13.5), three runs:**
  1. **12 of 12 `PASS`,** earlier on 2026-10-23, before the Update dialog, the note and History were deployed.
  2. **After the note commit, before the functions were redeployed:** every line passed except line 11 (the stock race), which failed with `INVALID_INPUT`. The check sends a note, and the cloud still ran the old `adjustStock`, whose strict input refused the new field. This was expected, not a fault.
  3. **After the functions were redeployed:** 12 of 12 `PASS`, the note check included.
- **By hand:** the Update dialog, the note and History work as expected in `pilotbin-dev` (owner). The other 13.6 items were not reported line by line.

## 14. Phase 4d rollout: corrections and the integrity check (D-091, D-092, 2026-10-23)

Two things go out: `correctMovement` with History's Correct action (D-091), and the daily `integrityCheck` job (D-092). **Order:** the index, then the functions, then the check. The rules are unchanged. Run from the repo root, after the commits are pushed; credentials as in §11 step 1. The Cloud Scheduler API is already enabled (§11 step 2).

### 14.1 The index, and wait until it's built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
```
- **What it adds:** one composite index, `stockMovements (itemId ↑, delta ↑)`, for the movement sum. That makes **39**.
- **Deletion prompt:** answer **No**, and tell me what it lists.

Run this until it prints exactly one line, `39 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
- **Until it's built,** each company the job reads fails its sum query (`failed` > 0 in the run line, and a WARN per company); nothing is written or harmed. That's why the index goes first.

### 14.2 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New:** the callable `correctMovement`, and the scheduled `integrityCheck`.
- **Updated:** the existing 25 callables and `sweepTrials`.
- **App Engine or deletion prompts:** answer **No**, and tell me (as in §11 step 4).
- **List them:**
  ```bash
  pnpm exec firebase functions:list --project pilotbin-dev
  gcloud scheduler jobs list --location northamerica-northeast2 --project pilotbin-dev
  ```
  Expect **28 functions** (26 callables, `sweepTrials`, `integrityCheck`) and two jobs: the existing `firebase-schedule-sweepTrials-northamerica-northeast2`, and `firebase-schedule-integrityCheck-northamerica-northeast2` with schedule `15 3 * * *`, time zone `UTC`, state `ENABLED`.

### 14.3 The items check

Run §13.5 as before; it now prints **fourteen** lines (12: corrections; 13: the integrity job, forced once). From §16 on, fifteen, with the member list as line 11.

### 14.4 By hand

As a manager, in the cloud-dev app (§13.4): on an item's History, **Correct** an employee's change, with a note. The correction appears at the top with the note, the original gets the "Corrected" tag, and there's no second **Correct** on it. As the employee: History shows the correction, and there's no **Correct** anywhere.

### 14.5 Alerts (optional on `pilotbin-dev`)

The two `integrityCheck` alerts of §10. Required in production, optional here; if you set them up on `pilotbin-dev`, the drift alert fires once for line 13 of the check.

**Then tell me:** the index count line; the function count and the two scheduler lines; any prompt you answered No to; the items check output, all lines; anything by hand that didn't match.

### Result — 2026-10-23 (owner, against `pilotbin-dev`)
- **Index (14.1):** `39 READY`.
- **Functions (14.2):** 28 listed. The scheduler job `firebase-schedule-integrityCheck-northamerica-northeast2` is `ENABLED`, `15 3 * * *` (UTC).
- **Items check (14.3):** 14 of 14 `PASS`, including line 12 (corrections) and line 13 (the forced integrity run: the seeded drift reported, nothing else in the test company, no failed company).
- **By hand (14.4):** done and passed (owner, 2026-10-27).
- **Alerts (14.5):** not reported; required before production (§10).

## 15. Phase 3 slice 7 rollout: item photos (D-094)

7a (back end), 7b (UI) and 7c (`cloud-check-photos`) are built. Run in this exact order, from the repo root, after the commits are pushed, in an **interactive terminal** (one prompt in step 2 only appears there). Credentials as in §11 step 1 (`gcloud auth application-default login`, quota project `pilotbin-dev`). No new index.

### 15.1 Config: the photo rate limit (dry run first)

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
- **The preview should show one line:**
  ```
    would set platformConfig/global.rateLimits: {"writesPerMinutePerUser":60,"companyCreationsPerHourPerUser":5,"invitesPerDayPerCompany":20} → {"writesPerMinutePerUser":60,"companyCreationsPerHourPerUser":5,"invitesPerDayPerCompany":20,"photoUploadsPerHourPerUser":60}
  ```
  The key order may differ. The left side is what `pilotbin-dev` has now; the right side is the seed.
- **Apply only if the left side's three values are 60, 5 and 20** (the right side differs from the left only by adding `photoUploadsPerHourPerUser: 60`). If any of the three differs, stop and tell me: `--set` replaces the whole map.
- **Then:**
  ```bash
  node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
  ```
  It prints `set    platformConfig/global.rateLimits = {…}`.
- **Why `--set`:** `--add-missing` adds only top-level keys, and `rateLimits` exists. Until this runs, `createUploadIntent` refuses with `INTERNAL`; nothing else is affected.

### 15.2 Rules: Firestore and Storage

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,storage
```
- **Firestore:** one new server-only path, `companies/{cid}/uploadIntents`. Clients are denied it.
- **Storage rules v1** replace deny-all. They allow exactly two things:
  - an upload into `staging/{cid}/{intentId}/` for that intent's own user;
  - members reading `companies/{cid}/items/{itemId}/photos/…`.
- **The one-time cross-service permission.** Because the Storage rules read Firestore (the membership and the intent), this first deploy asks:
  ```
  ? Cloud Storage for Firebase needs an IAM Role to use cross-service rules. Grant the new role? (Y/n)
  ```
  - **Answer `Y`.** It grants `roles/firebaserules.firestoreServiceAgent` to `service-<project number>@gcp-sa-firebasestorage.iam.gserviceaccount.com`, and prints `updated service account for cross-service rules...`.
  - **Without it, every upload is refused.** The CLI skips this question when not interactive, so run the deploy in a normal terminal.
  - **If the CLI asks about deleting anything:** answer **No**, and tell me.
- **Confirm the grant:**
  ```bash
  gcloud projects get-iam-policy pilotbin-dev --flatten=bindings --filter="bindings.role:roles/firebaserules.firestoreServiceAgent" --format="value(bindings.members)"
  ```
  It must print `serviceAccount:service-…@gcp-sa-firebasestorage.iam.gserviceaccount.com`.

### 15.3 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
pnpm exec firebase functions:list --project pilotbin-dev
```
- **New:** `createUploadIntent`, `attachItemPhoto` and `removeItemPhoto`.
- **Expect 31 functions:** 29 callables, `sweepTrials` and `integrityCheck`.
- **Deletion or App Engine prompts:** answer **No**, and tell me.

### 15.4 The staging lifecycle rule (once per project)

1. **Look first** (setting a lifecycle replaces all of the bucket's rules):
   ```bash
   gcloud storage buckets describe gs://pilotbin-dev.firebasestorage.app --format="json(lifecycle_config)"
   ```
   Expect `{}` (or `null`). If it lists any rule, stop and tell me.
2. **Set the one rule:** delete objects under `staging/` older than one day.
   ```bash
   printf '%s' '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["staging/"]}}]}' > /tmp/pilotbin-lifecycle.json
   gcloud storage buckets update gs://pilotbin-dev.firebasestorage.app --lifecycle-file=/tmp/pilotbin-lifecycle.json
   ```
3. **Confirm:**
   ```bash
   gcloud storage buckets describe gs://pilotbin-dev.firebasestorage.app --format="json(lifecycle_config)"
   ```
   It must show exactly one rule: action `Delete`, condition `age: 1` and `matchesPrefix: ["staging/"]`. In the console: Cloud Storage → the bucket → **Lifecycle** shows "Delete object · 1+ days since object was created · prefix staging/".

### 15.5 The photos check: `cloud-check-photos`

- **What it does:**
  - **Setup:** three throwaway accounts (`cloud-check-<random>-photos-manager`, `-employee` and `-outsider@example.com`), two companies (the employee joins company A by invite), and five items in company A.
  - **Proves on the real services:**
    - App Check refuses a signed-in upload and a signed-in direct read without its token, each next to the same request with the token succeeding;
    - a tokened URL is served without sign-in or App Check, as SECURITY §6.4 says (the line fails if not);
    - the add, replace and remove flow for a manager and for an employee;
    - refusals for an outsider, forged tokens, an expired intent, and a used intent;
    - two members replacing at once;
    - an archived item refusing changes.
  - **Cleanup:** deletes everything it made, the Storage files included, even when a check fails.
- **How long:** about two to four minutes.
- **Refuses:**
  - any project but `pilotbin-dev`;
  - a bucket other than its default;
  - emulator variables;
  - a key file;
  - malformed inputs;
  - a non-interactive terminal.

  It never prints a token, a password, an ID, an email or a URL.

1. **Create an App Check debug token** (§9 step 5.A.2).
2. **Run it** in an interactive terminal:
   ```bash
   pnpm --filter @pilotbin/functions build:operator
   read -rs APP_CHECK_DEBUG_TOKEN && export APP_CHECK_DEBUG_TOKEN
   set -a; source apps/web/.env.cloud.local; set +a
   node scripts/operator/dist/cloud-check-photos.mjs --project pilotbin-dev
   ```
   `apps/web/.env.cloud.local` must set `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=pilotbin-dev.firebasestorage.app`. It asks twice, hidden, for a password for the throwaway accounts.
3. **Read the result:** ten lines, each `PASS` or `FAIL`.
   1. **Setup.**
   2. **Upload without App Check:** refused (401/403), and the same upload with it succeeds.
   3. **Direct signed-in read without App Check:** refused, and the same read with it succeeds.
   4. **The tokened URL** with no ID token and no App Check: 200, and the served file has no Exif. `(httpStatus=…)` here means SECURITY §6.4 is wrong: tell me.
   5. **The manager's flow:** add (a GPS-tagged photo; the stored file has no Exif), replace (the old URL stops working: production answers 401, at once; `version` unchanged), and remove (the URL stops working). The item's photo folder holds exactly the current photo's two files at each step, no staging is left, and the audit has exactly added, replaced and removed.
   6. **The employee's flow:** the same.
   7. **Refusals:**
      - an outsider gets `PERMISSION_DENIED` and can't read company A's photo even with App Check;
      - forged tokens (resigned and unsigned) are refused by the callable (401), a direct read and an upload;
      - an upload to an intent whose time has passed is refused, and nothing lands in staging;
      - attaching a used intent again changes nothing and adds no audit entry;
      - someone else attaching that intent gets `ENTRY_NOT_FOUND`;
      - once replaced, the old intent is `UPLOAD_EXPIRED`.
   8. **The race:** the manager and the employee replace at the same moment. Exactly one of their photos is final, its folder holds exactly its two files, no staging is left, and the audit has added and replaced.
   9. **Archived:** an upload intent, an attach of an intent made before archiving, and a remove are all `ITEM_ARCHIVED`; no photo and no files.
   10. **Cleanup:** both companies, their Storage files (`companies/<id>/` and `staging/<id>/`, confirmed empty) and the three accounts.

   - Exit code 0 only if every line is `PASS`.
   - A `FAIL` detail comes from the closed allowlist (`scripts/lib/check-detail.mjs`), e.g. `(appcheck-not-enforced)`, `(control-refused)`, `(exif-kept)`, `(old-url-served)`, `(orphan-files)`, `(staging-left)`, `(race-state)`, `(storage-left)`, `(httpStatus=403)`, `(PERMISSION_DENIED)`.
   - **`(control-refused)` on line 2:** usually the cross-service grant (15.2) or the rules deploy is missing.
   - **`(exception:<step>:<kind>)`** says which step threw and what type of error it was (§9, the FAIL details). For example, `(exception:create-accounts:auth/invalid-password)` means the Admin SDK refused the throwaway password (the project's password policy), and `(exception:token-exchange:ECONNRESET)` means the network dropped the App Check exchange. Send me the line as printed.
4. **Delete the debug token** afterwards (§9).
5. **If cleanup printed `FAIL`:** delete what is left by hand:
   - Authentication: users `cloud-check-…-photos-…@example.com`;
   - Firestore: the companies `Cloud check <id> photos a` and `… b`;
   - Storage: `companies/<their ids>/` and `staging/<their ids>/`.

### 15.6 By hand on a real iPhone and an Android phone

**Before the phone test (once per session, D-095).** The phone opens the cloud-dev server at your computer's network address. There, App Check can't use reCAPTCHA, which only allows `localhost`, so the dev server uses a registered **debug token** instead:
1. **Register a debug token:** Firebase console → **App Check** → **Apps** → the web app → ⋮ → **Manage debug tokens** → **Add debug token**. Name it `phone-test <date>`, click **Generate token**, copy the value, and save.
2. **Put it in `apps/web/.env.cloud.local`** (git-ignored), on its own line:
   ```
   NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN=<the value you copied>
   ```
   It is a credential: never in `.env.local`, a commit or a chat.
3. **Find your computer's network address:**
   ```bash
   ipconfig getifaddr en0
   ```
   (Wi-Fi on a Mac; it prints something like `192.168.1.23`).
4. **Start the cloud-dev server, allowing that address:**
   ```bash
   DEV_ALLOWED_ORIGINS=<that address> pnpm dev:web:cloud
   ```
   Its start-up lines show a **Network** address, `http://<that address>:3000`.
5. **On the phone,** on the same Wi-Fi, open `http://<that address>:3000` and sign in.
   - If sign-in says the request is blocked (`API_KEY_HTTP_REFERRER_BLOCKED`), the `pilotbin-dev` browser API key restricts referrers. Add `http://<that address>:3000/*` to it for the test: Google Cloud console → APIs & Services → Credentials → the browser key. Remove it afterwards.
   - If any call still fails with an App Check error, check that step 1's token is saved in the console and step 2's line matches it exactly. Then restart step 4.

Then run the checks below. Test as an **employee**; repeat steps 1–2 as a **manager**.
1. **Portrait from the camera:** **Add photo** offers the camera and the library. Take a portrait photo; it is upright on the item page and in the list.
2. **Landscape from the camera:** upright too.
3. **From the library:** a photo uploads.
4. **iPhone, HEIC** (the default "High Efficiency" format): in Safari it uploads.
5. **Android, HEIC** (if you have one): "This browser can't open HEIC photos…".
6. **A large original** (12 MP or more, or a panorama): it uploads, or says "too large to process on this device". It never freezes the page.
7. **Replace, then Remove** (with the confirmation): the list shows the placeholder afterwards.
8. **Airplane mode mid-upload:** within about 30 s, "The photo didn't upload…" and **Try again**. Reconnect and tap **Try again**: the item has one photo, and History or Activity shows one "added a photo".
9. **Add item with a photo,** airplane mode during the photo: "Item saved, photo failed, try again." Reconnect, then **Try again**: one item, one photo.
10. **Screen reader:** VoiceOver (iPhone) and TalkBack (Android) announce the upload progress and "Photo added."; the photo is read as the item's name.
11. **Display:** dark mode, and large text with no clipped buttons.

**After the phone test (always):**
1. **Delete the debug token:** console → App Check → Apps → the web app → Manage debug tokens → delete `phone-test <date>`.
2. **Remove the `NEXT_PUBLIC_APP_CHECK_DEBUG_TOKEN` line** from `apps/web/.env.cloud.local`, and restart or stop the dev server.
3. **If you added the address to the API key's referrers** in step 5, remove it.

### 15.7 Then tell me

- the dry-run line from 15.1;
- the prompts in 15.2, and the grant check's output;
- the function count;
- both lifecycle `describe` outputs;
- the photos check output, all ten lines;
- anything by hand that didn't match, with the phone and OS version.

### First runs — 2026-10-24 (owner, against `pilotbin-dev`)
- **15.1–15.4 had already been rolled out.**
  - **Config:** the dry run showed `photoUploadsPerHourPerUser: 60` on both sides.
  - **Rules:** both were "already up to date". The cross-service grant was in place: `serviceAccount:service-585833052930@gcp-sa-firebasestorage.iam.gserviceaccount.com`.
  - **Functions:** all 31 skipped as unchanged.
  - **Lifecycle:** exactly the `staging/` rule.
- **First two check runs:** setup failed at `create-accounts`. The cause was the owner's Application Default Credentials having no quota project, which the Identity Toolkit API needs: the Admin SDK reported `auth/internal-error`, the server 403 with an ADC link.
  - **Fixed** with `gcloud auth application-default set-quota-project pilotbin-dev` (§11 step 1). A fresh `gcloud auth application-default login` clears it.
- **Third run:** 8 of 10 `PASS`. App Check on uploads and direct reads, the tokened URL, refusals, the race, archived items and cleanup all passed. Both flow lines failed `(old-url-served)`.
  - **A measurement showed the old URL was gone:** 200 before the delete, then **401** immediately and for 3 minutes, with no caching. The check had only accepted 404 or 403; it now accepts 401, 403 and 404 (D-094).
- **By hand (owner):** photo upload, the list thumbnails and remove work in the cloud-dev app.
- **Fourth run, after `e3e90e4`:** **10 of 10 `PASS`.** This also closes check 2's open Storage item (§4, 2026-10-20). App Check enforcement on Storage is now isolated from the rules: the same signed-in upload and direct read are refused without App Check and succeed with it.
- **Still to do:** the phone checks (15.6).

### Phone checks — 2026-10-25 (owner, against `pilotbin-dev`)
- **15.6, by hand on a real iPhone:** steps 1–4 and 6–8 done and passing (camera portrait and landscape upright, library, iPhone HEIC in Safari, a large original, Replace then Remove, airplane mode with Try again: one photo, one "added a photo").
- **Step 5, Android HEIC:** skipped (owner, 2026-10-26: no Android phone).
- **The App Check debug token** used for the phone (D-095) is deleted in the console.

## 16. Members for managers only (D-096)

One rules change, and the web app. **No functions change**, and no data changes. Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 16.1 Rules

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules
```
- **What changes:** `companies/{cid}/members/{uid}`. An active manager reads every member; any other active member reads only their own document. Listing the collection is managers only.
- **What keeps working:** the app's role and status check (each user's own document), the company switcher and onboarding (`users/{uid}/memberships`), accepting an invite and every callable (the server isn't subject to the rules), and the names in History, Activity and "Added by" (stored snapshots).
- **Order:** the rules can go before the web app. Until the new web app is in use, an employee who opens Members in the old app sees "That didn't work. Check your connection and try again." instead of the team; nothing else changes.

### 16.2 The items check

Run §13.5. It prints **fifteen** lines (eighteen from §17 on); line 11 is the member list. `(reads-allowed)` there means the old rules are still deployed.

### 16.3 By hand, in the cloud-dev app (`pnpm dev:web:cloud`)

1. **As an employee,** on a phone width and a desktop width: the navigation shows only **Items**. Type `/c/members/?company=<id>` into the address bar: the page shows "Only managers can manage members." and nothing else. Reload it a few times and watch: no names appear, even for a moment.
2. **As a manager:** Members is in the navigation; the team, emails, invites and role changes work as before.
3. **History and "Added by",** as the employee: the names are still there on an item's History and on its details.
4. **Promote the employee** from the manager's Members page while the employee has Items open: the employee's navigation gains Members within a few seconds, without a reload. Demote them again: it goes away.

### 16.4 Then tell me

The items check's fifteen lines, and anything from 16.3 that looked wrong.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Rules deployed;** `cloud-check-items` line 11 (the member list) `PASS` on both runs (see §17's result).
- **By hand (16.3):** done, all passing (owner, 2026-10-25).

## 17. The order link (D-097)

The functions and the web app. **No rules, index or data change** (an item without an order link is unchanged). Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 17.1 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **Changed:** `createItem` and `updateItem` accept `orderLink` and check it; every other function is redeployed unchanged (the bundle is shared).
- **App Engine or deletion prompts:** answer **No**, and tell me.
- **Order:** the functions first. Until they are deployed, the new web app's Save with an order link is refused with "Some details aren't valid" (the old server doesn't know the field); without a link, nothing changes.

### 17.2 The items check

Run §13.5. It prints **eighteen** lines; lines 12–14 are the order link.

### 17.3 By hand, in the cloud-dev app (`pnpm dev:web:cloud`)

1. **As an employee,** Add item: the **Order link (optional)** field is right under Name, with its hint. Type `javascript:alert(1)` and Save: the message is under the field and the field has focus. Use a real shop page instead (e.g. an Amazon product page), starting quantity 0, and Save.
2. **The item page:** "Out of stock", with **Where to order · amazon.ca** in the stock section, and **Order link: amazon.ca** in Details. Each opens the shop in a new tab. The full address shows nowhere on the page.
3. **On a phone:** the same; the button is easy to tap, and the shop opens in the browser (or the shop's app) without leaving Pilotbin's tab.
4. **As a manager,** Edit: change the link, then clear it; both save. The employee has no Edit.
5. **Activity** (manager): the entries read "…added the item “…” (0 each) with an order link", then "…updated the item “…” and changed the order link" and "…removed the order link". The address never appears.

### 17.4 Then tell me

The items check's eighteen lines, and anything from 17.3 that looked wrong.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Functions deployed.**
- **First run:** 15 of 18 `PASS`. Line 12 failed `(PLAN_LIMIT_EXCEEDED)`, and lines 13 and 14 were `(not-run)` after it. A fault in the check, not the app: line 7 leaves company A at its item limit through a test override, which the check lifted only at line 15. The check now lifts it before line 12 too (idempotently).
- **Second run, after the fix:** **18 of 18 `PASS`**, cleanup included.
- **By hand (17.3):** done, all passing (owner, 2026-10-25).

## 18. Duplicate an item (D-098)

**The web app only.** No functions, rules, index or data change: Duplicate fills in Add item, which saves through the existing `createItem`. It needs §17's functions (the copy carries the order link).

### 18.1 By hand, in the cloud-dev app (`pnpm dev:web:cloud`)

1. **The list,** on a phone and on a desktop: each active row has a "⋯" button at its right end; tapping the row elsewhere still opens the item. Archived rows (managers' Archived filter) have none.
2. **Keyboard** (desktop): Tab to a row's "⋯", press Enter: the menu opens on **Duplicate**. Escape closes it and focus is back on "⋯". Arrow Down opens it again; Enter on Duplicate opens the form.
3. **The form:** the name is "… (copy)" with the cursor in it; SKU empty; starting quantity 0; no photo; category, supplier, location, unit, decimals, minimum, reorder level, custom fields and order link as on the original (since D-146 there is no Decimals field, and a copy takes its unit's decimals, §57). A notice says it's a copy and nothing is saved until Add item. Go back without saving: no new item in the list.
4. **Save it,** then Duplicate the original again: the name is now "… (copy 2)".
5. **As an employee,** duplicate an item that has a minimum: the notice says the minimum and reorder level weren't copied, and the copy saves without them.
6. **An archived category:** archive the category of an item (Catalog), then Duplicate it: the category is empty and the notice names it.
7. **With a screen reader** (VoiceOver on the phone): the button reads "More actions for <item>, menu, collapsed"; the menu item reads "Duplicate".

### 18.2 Then tell me

Anything from 18.1 that looked wrong.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Web app only;** no deploy needed beyond §17.
- **By hand (18.1):** done, all passing.

## 19. The item page redesign (D-099)

**The web app only.** No functions, rules, index or data change.

### 19.1 By hand on a real iPhone and an Android phone (`pnpm dev:web:cloud`, §15.6 for the setup)

1. **The top:** the photo is a small square beside the name, SKU and status; a long name wraps under itself, never under the photo. No photo: the placeholder, same size.
2. **The viewer:** tap the thumbnail: the photo fills the screen width, upright, not cropped. Close returns to the page where you were. With VoiceOver (or TalkBack), the thumbnail reads "View the photo of <item>, button"; inside the viewer, swiping never leaves it until Close.
3. **The Photo menu** (under the thumbnail): Add photo offers the camera and the library; Replace and Remove appear once there is a photo; Remove asks first. Airplane mode mid-upload: "The photo didn't upload…" and Try again, as before (§15.6 step 8).
4. **The stock card:** quantity, status and **Update** together; on a phone the button is full width under the quantity. On a Low or Out item with an order link, **Where to order** is in the card.
5. **Details:** each label and its value on one line; a long supplier name wraps in its own column; empty values say "Not set"; no Decimals row (since D-146 not in Edit either, §57).
6. **The end of the page:** scroll to the bottom: History's last entry sits fully above the bottom bar, including with the home indicator (iPhone without a home button).
7. **Archived item, or an ended trial:** the photo shows and opens, with no Photo menu and no Update.
8. **Dark mode** (Settings → Display → Dark): readable everywhere, nothing pure black.

### 19.2 Then tell me

Anything from 19.1 that looked wrong, with a screenshot.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Web app only.**
- **By hand (19.1):** done, all passing, dark mode included. The debug token is deleted afterwards (§15's phone checks).

## 20. Organised item History (D-100)

The indexes and the web app. **No functions, rules or data change.** Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 20.1 Indexes, and wait until every one is built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
```
- **What it adds:** six composite indexes for History's filters: three on `stockMovements` (`itemId` with `source.type`, with `performedBy`, and with both; then `createdAt` descending) and three on `auditLog` (`targetType`, `targetId` with `action`, with `actorUid`, and with both; then `createdAt` descending). That makes **45**.
- **Deletion prompt:** answer **No**, and tell me what it lists.

Run this until it prints exactly one line, `45 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
- **Until they're built,** History's All view works as before; a filter shows "We couldn't load the history" with Try again. Nothing else is affected.

### 20.2 The items check

Run §13.5. It prints **nineteen** lines; line 17 is History's filters.

### 20.3 By hand, in the cloud-dev app, on a phone and on a desktop

1. **An item with some history** (a few Updates by two people, one with a long note, one corrected): entries sit under "Today", "Yesterday" and dates; each stock change shows its line ("−3 → 12 box") and the note under it; times are in the company's time zone.
2. **Chips:** Stock changes, Edits, Photos and Corrections each show only their kind; on a phone the chips scroll sideways inside their strip (the page doesn't).
3. **Only mine:** only your own entries, under any chip.
4. **Dates:** pick a single day: only that day's entries; the range shows as a chip, and its ✕ removes it. An end before the start is refused under the field.
5. **As an employee:** chips All, Stock changes and Corrections only; everyone's stock changes are there, no edits or photo entries.
6. **Screen reader:** changing a chip says "Showing N entries"; the chips read as toggle buttons ("pressed").

### 20.4 Then tell me

The items check's nineteen lines, and anything from 20.3 that looked wrong.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Rolled out** (owner).
- **By hand (20.3):** done, all passing. The owner also reviewed the screenshots (`history-…`).
- **The items check's nineteen lines:** not reported here.

## 21. Usage on the item page (D-101)

The index, the functions, then the web app. **No rules or data change**; movements written before this have no usage and don't count (no backfill, owner). Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 21.1 The index, and wait until it's built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
```
- **What it adds:** one composite index, `stockMovements (itemId ↑, usage.at ↑, usage.countedHigher ↑, usage.countedLower ↑, usage.received ↑, usage.used ↑)`: the shape the probe asked for (D-101). That makes **46**.
- **Deletion prompt:** answer **No**, and tell me what it lists.

Run until it prints exactly one line, `46 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```

### 21.2 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **Changed:** `createItem`, `adjustStock` and `correctMovement` store usage on every new movement (all four amounts) and `usageFrom` on the item.
- **App Engine or deletion prompts:** answer **No**, and tell me.

### 21.3 The items check

Run §13.5. It prints **twenty** lines; line 18 is usage.

### 21.4 By hand, in the cloud-dev app, on a phone and on a desktop

1. **An existing item:** the Usage card shows zeros and "Usage counts changes from the next stock change."; make an Update: the card moves, and the note becomes "Usage counts changes from <today>".
2. **A new item:** no "from" note; use 3, add 5: This month reads Used 3 and Received 5, and so does This year.
3. **A correction:** correct the use to 1: Used becomes 1 in the month of the use. "Earlier months can change when a correction is made." is always under the table.
4. **As an employee:** the same card.
5. **Dark mode and a phone width:** the table fits without sideways scrolling.

### 21.5 Then tell me

The items check's twenty lines, and anything from 21.4 that looked wrong.

### Result — 2026-10-25 (owner, against `pilotbin-dev`)
- **Rolled out** (owner).
- **By hand (21.4):** done, all passing. The owner also reviewed the screenshots (`usage-…`).
- **The items check's twenty lines:** not reported here.

## 22. Employees can't leave a company (D-102)

The functions only. **No rules, index or data change.** Run from the repo root after the commit is pushed; credentials as in §11 step 1.

**The web app:** the suspended screen without Leave (the commit before this one) and everything else on the web side need only a restart of `pnpm dev:web:cloud` on the new tree (§3: the web app isn't deployed anywhere yet).

### 22.1 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **Changed:** `leaveCompany` refuses employees with `PERMISSION_DENIED`, like any other manager-only callable. A manager still leaves, unless they are the last one (`LAST_MANAGER`).
- **Order:** any. The app no longer offers Leave to employees, so before the deploy the only way an employee leaves is a hand-made call.
- **App Engine or deletion prompts:** answer **No**, and tell me.

### 22.2 The items check

Run §13.5. It prints **twenty-one** lines; line 19 is the new leave line, line 20 the integrity run. `(writes-allowed)` on line 19 means the old functions are still deployed: that run's employee has then left company A, which the cleanup deletes anyway.

### 22.3 By hand, in the cloud-dev app (`pnpm dev:web:cloud`), on a phone

1. **A suspended company** (`suspend-company`, §11), as its manager: "Contact support" and **Manage members**, no Leave. As its employee: "Contact support" only, no buttons. **Switch company** in the header works for both. Unsuspend it afterwards.
2. **A manager with a second manager:** Members → **Leave company** works and lands on the company list. The last manager's Leave is refused with the last-manager message.

### 22.4 Then tell me

The items check's twenty-one lines, and anything from 22.3 that looked wrong.

### Result — 2026-10-26 (owner, against `pilotbin-dev`)
- **Functions deployed** (with §23's; one deploy).
- **The items check:** 22 of 22 `PASS` (line 19, leave, included).
- **By hand (22.3):** done, all passing.

## 23. The header, and only managers create more companies (D-105, D-106)

The functions, then a restart of the web app. **No rules, index or data change.** Run from the repo root after the commits are pushed; credentials as in §11 step 1.

### 23.1 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **Changed:** `createCompany` refuses a caller whose active memberships are all employee ones (`PERMISSION_DENIED`, nothing written). No membership yet, or a manager membership anywhere, works as before.
- **Order:** the functions first. The new web app already hides "Create another company" from employee-only people, so the order only matters for someone calling the old server directly.
- **App Engine or deletion prompts:** answer **No**, and tell me.

### 23.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3: nothing to deploy).

### 23.3 The items check

Run §13.5. It prints **twenty-two** lines: line 19 is leave, line 20 the new create-company line, line 21 the integrity run. `(writes-allowed)` on line 20 means the old functions are still deployed; the company that the old server made is deleted by the cleanup.

### 23.4 By hand, on a phone and on a desktop

1. **One company** (a manager with one): the header shows the company name as plain text, and the initials on the right. No "Switch company". Tap the initials: **My companies**, **Create another company**, **Sign out**.
2. **Create another company** from the menu: the company list opens with the form open. Create one: the header's company name is now a link with a chevron; tap it: the company list.
3. **An employee-only account** (invited as an employee, nothing else): the menu holds **My companies** and **Sign out** only; the company list has no "Create another company"; open `/companies/?create=1`: "Only managers can create a company."
4. **Screen reader** (VoiceOver or TalkBack): the initials read as "Account: <name>, menu"; the company link as "<company>, switch company".
5. **Dark mode and the phone width:** the header fits on one line, nothing scrolls sideways.

### 23.5 Then tell me

The items check's twenty-two lines, and anything from 23.4 that looked wrong.

### Result — 2026-10-26 (owner, against `pilotbin-dev`)
- **Functions deployed; the web app restarted.**
- **The items check:** 22 of 22 `PASS` (line 20, create-company, included).
- **By hand (23.4):** done, all passing.

## 24. The check-email page notices verification itself (D-108)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.**

### 24.1 By hand, on a phone (the invite flow)

1. Open an invite link on the phone and create an account; stay on "Verify your email". It says: "Keep this tab open. After you verify, you'll join automatically; if verifying elsewhere, open the invite link again."
2. Open the verification email **on the same phone** (another tab or the mail app), verify, then come back to the first tab: within a moment it says "Your email is verified. Taking you to your invitation…" and opens the invite. No tap.
3. Again with a new account, but leave the first tab in front and verify on a computer: within about 10 seconds the phone moves on by itself.
4. With VoiceOver or TalkBack on: the "Your email is verified…" line is read before the page changes.
5. **I've verified my email** still works on its own.

### 24.2 Then tell me

Anything from 24.1 that looked wrong.

### Result — 2026-10-26 (owner, against `pilotbin-dev`)
- **The web app restarted.**
- **By hand (24.1):** done, all passing.

## 25. Confirm requests, slice 1: rules and the index (D-093, D-109)

Rules and one index; **no functions change, and nothing writes the new fields yet.** Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 25.1 The web app first

Restart `pnpm dev:web:cloud` on the new tree (§3). The app's item and movement schemas are strict, so it must know the new optional fields **before** slice 2's functions ever write them; with nothing deployed for the web app, the restart is that step.

### 25.2 Rules and the index, and wait until it's built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,firestore:indexes
```
- **Rules:** members read `companies/{cid}/confirmRequests/{requestId}` and its `requestItems/{itemId}` (not `items`, D-109); no client writes. Nothing else changes.
- **Indexes:** one composite index, `confirmRequests (status ↑, createdAt ↓)`, which makes **47**; and one single-field exemption, `items.confirmRequestId`.
- **Deletion prompt:** answer **No**, and tell me what it lists.

Run until it prints exactly one line, `47 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
And check the exemption:
```bash
gcloud firestore indexes fields describe confirmRequestId --collection-group=items --project pilotbin-dev
```
It should show no indexes for that field.

### 25.3 The items check

Run §13.5 (22 lines once §23 is rolled out). No line changes in this slice; it must stay all `PASS`.

### 25.4 Then tell me

The index count, the exemption, and the items check.

### Result — 2026-10-26 (owner, against `pilotbin-dev`)
- **The web app restarted first; rules and indexes deployed.**
- **Indexes:** 47 READY. **The exemption** on `items.confirmRequestId` checked.
- **The items check:** 22 of 22 `PASS`.

## 26. Confirm requests, slice 2: send, answer, cancel, archive (D-093, D-109)

The functions only; **no rules, index or data change** (slice 1 shipped those). There is still no screen for it: slices 3 and 4 add the manager's and the members' UI. Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 26.1 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3). Nothing on screen changes yet.

### 26.2 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New:** `sendConfirmRequest` and `cancelConfirmRequest` (managers only; refused in a read-only or blocked company).
- **Changed:** `adjustStock` (a save on an item in an open request answers it, in the same transaction), `archiveItem` (takes the item out of its open request), `correctMovement` (a correction of an answer also corrects its counted part).
- **App Engine or deletion prompts:** answer **No**, and tell me.

### 26.3 The items check

Run §13.5. It now prints **twenty-three** lines; line 21 is the confirm-request flow. It seeds a category with exactly 200 items and a location with 201 in company A (quantity 0, so the integrity run stays clean), checks the 201 refused with nothing written, sends the 200 (no item's `updatedAt` or `version` touched), has the employee confirm one, and cancels the rest. A failure there with an HTTP status or `PERMISSION_DENIED` on the send most likely means the old functions are still deployed.

### 26.4 Then tell me

The items check's twenty-three lines.

### Result — 2026-10-26 (owner, against `pilotbin-dev`)
- **The web app restarted; functions deployed** (slice 2 and its follow-up, `5c78564`).
- **The items check:** 23 of 23 `PASS` (line 21, the confirm-request flow at exactly 200 items and a 201st refused, included).

## 27. Confirm requests, slice 3: the manager's screens (D-093, D-109)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change** (slice 2's functions are already deployed).

### 27.1 By hand, as a manager, on a phone and on a desktop

1. **Catalog → Categories:** a category's row has Edit and "⋯". The menu holds **Stock count request** and **Archive**, and stays on screen. Stock count request: the sheet shows the message ("Please confirm quantity. Thanks!", 32/300) and "Due in (days)" 7 with its date. Send: "Stock count request sent to the team for N items."
2. **The same category again:** "Nothing to send: every item here is already in an open stock count request."
3. **An item's page:** **Stock count request** sits with Edit and Archive; send for one item.
4. **Activity → Log:** "asked the team to confirm N items in a category"; the message itself is nowhere.
5. **Activity → Requests:** the request is Open, with its due date, "0 answered · N remaining" and "Sent by" you. **View N items**: each says Waiting.
6. **Answer one** (as an employee, or yourself): Update on the item and Save. The request shows the quantity, the name and the time, and "1 answered".
7. **Cancel request:** it asks first; afterwards the answer stays, the others say "Not answered", and the request is Cancelled.
8. **VoiceOver or TalkBack:** the "⋯" reads as "More actions for <name>, menu"; the sheet's fields read with their hints and counter; the result is announced; a disabled Stock count request reads its reason.
9. **Dark mode** on both, and no sideways scrolling on the phone.

### 27.2 Then tell me

Anything from 27.1 that looked wrong.

## 28. Confirm requests, slice 2a: who may read a request (D-110, D-111)

Rules and two indexes; **no functions change, and nothing writes the new fields yet** (slice 2b). Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 28.1 The read-only probe, before anything is deployed

Read the probe script I gave you first. It only reads, on a company ID no company has, and prints each query's outcome and, where Firestore asks for an index, only that index's field names:
```bash
node <the probe script> --project pilotbin-dev
```
Expected before the deploy: **1** (a member's open list) and **2** (the banner's sum) ask for `audienceKeys, status, createdAt` and `audienceKeys, status, remaining`, the two indexes this slice adds; **3** (the item page, `confirmRequestId` with `audienceKeys`) runs without a new index; **4** (`count()` inside a read-only transaction, D-110) runs; **5** (the deployed index) runs. Send me the five lines; if 1 to 3 ask for anything else, stop there.

### 28.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3), so the app knows the request's new optional fields before slice 2b writes them. Nothing on screen changes.

### 28.3 Rules and indexes, and wait until they're built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,firestore:indexes
```
- **Rules:** managers read every request and its items; another active member only a request whose `audienceKeys` hold `everyone` or their uid, and its items. **Requests made before this (no audience) become managers-only**; no employee screen reads them yet.
- **Indexes:** two composite indexes, `confirmRequests (audienceKeys CONTAINS, status ↑, createdAt ↓)` and `(audienceKeys CONTAINS, status ↑, remaining ↑)`, which make **49**.
- **Deletion prompt:** answer **No**, and tell me what it lists.

Run until it prints exactly one line, `49 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
Then run the probe again: all five lines should say OK.

### 28.4 The items check

Run §13.5. No line changes in this slice; it must stay 23 of 23 `PASS`.

### 28.5 Then tell me

The probe's lines (before and after), the index count, and the items check.

### Result — 2026-10-27 (owner, against `pilotbin-dev`)
- **The probe:** all OK. **Rules and indexes deployed:** 49 READY.
- **The items check:** 23 of 23 `PASS`.

## 29. Confirm requests, slice 2b: who is asked, on the server (D-110, D-111)

Functions and the web app; **no rules, index or data change** (slice 2a shipped those). Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 29.1 First, cancel the open dev requests

Requests made before this have no audience: after this slice nobody but managers can read them, so close them first. As a manager of each company that has any, in the app: **Activity → Requests**, open each **Open** or **Overdue** request, **Cancel request**, and confirm. Its items stop waiting; answers already given stay. Done and cancelled ones can stay (managers see them as "Everyone").

### 29.2 Functions, then the web app straight after

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **Changed:** `sendConfirmRequest` now requires who is asked (everyone, or 1–20 active members; anyone else is `MEMBER_NOT_FOUND`), writes it on the request with the request's own ID, allows **100** open requests (was 20), and puts the audience in its audit entry and event.
- **App Engine or deletion prompts:** answer **No**, and tell me.

Then restart `pnpm dev:web:cloud` on the new tree (§3) **right away**: the old web app sends no audience, which the new function refuses, and the old function refuses the new app's. Don't send a request between the two. The sheet still says "Asked the team…": the app sends to everyone until slice 3b's picker.

### 29.3 The items check

Run §13.5. It now prints **twenty-four** lines; line 22 is new: one request to the manager alone and one to everyone, then, as the employee, the manager-only request refused, the two open-request lists, the banner's two sums and the item page's query under the real rules and indexes, and a send naming a removed account (a member document the check seeds for the outsider, status `removed`) refused with `MEMBER_NOT_FOUND`. Line 21 now sends to everyone. A `PERMISSION_DENIED` or `INVALID_INPUT` on a send there most likely means the old functions are still deployed.

### 29.4 By hand (a minute)

As a manager: **Stock count request** on a category; it sends ("Stock count request sent to the team for N items."); **Activity → Log** shows it as before; **Activity → Requests** shows it Open. Cancel it.

### 29.5 Then tell me

The items check's twenty-four lines, and anything from 29.4 that looked wrong.

### Result — 2026-10-27 (owner, against `pilotbin-dev`)
- **The open dev requests cancelled first; functions deployed; the web app restarted.**
- **The items check:** 24 of 24 `PASS`.

## 30. Confirm requests, slice 3b: who is asked, the manager's screens (D-111)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change** (2a and 2b shipped those).

### 30.1 By hand, as a manager, on a phone (and once on a desktop)

Your company needs a few active members for this; an employee you invited is enough for most of it.

1. **Items:** an active item's "⋯" holds **Stock count request** then **Duplicate**, and the menu stays on screen. Choose Stock count request: the sheet opens on **Everyone**. Close it: focus is back on "⋯".
2. **Send to → Choose people** (on a desktop, the arrow keys move between the two): the list of people, nobody ticked, "0 selected". Tap **Send** with nobody ticked: "Choose at least one person, or send to everyone."
3. **Find people:** type part of a name, then part of an email: the list narrows; ticks you made stay.
4. **Tick two people, Send:** "Stock count request sent to 2 people for 1 item." On a phone, while the list scrolls, "N selected" and Send stay at the bottom.
5. **Another item's Stock count request:** it opens on **Choose people**, nobody ticked, with **Same people as last time (2)**; tap it: both ticked. Cancel.
6. **Activity → Log:** "asked 2 people to confirm 1 item". **Activity → Requests:** that request says "To:" with their names; an older request says "To: Everyone".
7. **An archived item** (Items → Archived): its "⋯" has Stock count request, off, with "This item is archived, so nobody can be asked about it."
8. **As your employee**, Items: "⋯" holds Duplicate only.
9. **VoiceOver or TalkBack:** the radios read as "Send to"; the list as "People to ask"; ticking announces the count; a box turned off at 20 reads its reason.
10. **Dark mode**, and no sideways scrolling on the phone. With a search typed on Items, the sort buttons wrap (they used to scroll sideways).

### 30.2 Then tell me

Anything from 30.1 that looked wrong.

### Result — 2026-10-27 (owner)
- **Pushed and green; the items check:** 24 of 24 `PASS`.
- **By hand (30.1):** done, 2026-10-27 (owner).

## 31. Confirm requests, slice 4: the members' screens (D-093, D-109, D-111)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.**

### 31.1 Set up (as the manager, a minute)

From an item's row menu on Items, **Stock count request → Choose people →** your employee **→ Send**, for two items; then once more for a third item, to **Everyone**.

### 31.2 By hand, as the employee, on a phone (and once on a desktop)

1. **Items:** "3 items to confirm" sits above the search. It isn't read out when the page opens.
2. **Tap it → To confirm:** the requests, soonest due first, each with "From <manager>", Due (or "Overdue · was due …" for an overdue one), how many items, the message. **See the items** lists them.
3. **An item:** the stock card shows "Please confirm quantity", the message, who asked and when it's due, and **Confirm N <unit>**. Tap it: "Confirmed N <unit>."; the row goes; History says "<you> confirmed N <unit>".
4. **Another item → Update:** the dialog says "Saving answers the request from <manager>". Save a different number: "Counted M <unit> (was N)."; History says "counted M <unit> (was N)".
5. **Back on Items** (switch away from the app and back if it doesn't change): the count went down; at 0 the banner is gone.
6. **As the manager:** Activity → Requests shows the answers; the manager's own banner shows only what was sent to everyone or to them (here: the third item).
7. **A second employee, if you have one:** no banner for the two items sent only to the first; their items show no "Please confirm quantity"; the third (to everyone) does.
8. **VoiceOver or TalkBack:** the banner reads "N items to confirm, link"; Overdue is read as words; Confirm reads with who asked and when.
9. **Dark mode**, and no sideways scrolling on the phone.

### 31.3 Then tell me

Anything from 31.2 that looked wrong.

### Result — 2026-10-27 (owner)
- **Pushed and green.**
- **By hand (31.2):** done, 2026-10-27 (owner).

## 32. Confirm requests, slice 5 and the final rollout of D-093 (D-109)

The web app and the cloud check; **no functions, rules, index or data change.** Run from the repo root after the commit is pushed; credentials as in §11 step 1.

### 32.1 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3).

### 32.2 The items check

Run §13.5. It now prints **twenty-five** lines; line 23 is new: an item seeded at 0, the employee receives 10, the manager asks the employee to confirm it, the employee counts 7; as the employee, Usage reads Used 3 (the counted difference inside it), Received 10, of which counted 3 lower and none higher. A `FAIL` there with `counted=` most likely means the old web schema or functions; with `used=6` the answer was added on top of Used.

### 32.3 By hand, on a phone and on a desktop (a minute)

1. **An item you confirmed without a change** (§31): its Usage has no "of which counted".
2. **An item answered with a different count:** under Used (a lower count) or Received (a higher one), "of which counted" with the difference, in this month and this year; Used or Received itself is unchanged by it (not added twice). Last month shows nothing on that line.
3. "Earlier months can change when a correction is made" is still there. Dark mode; no sideways scrolling.

### 32.4 D-093 is then fully rolled out

Tell me the items check's twenty-five lines and anything from 32.3. Not measured (D-111): what the send's `count()` locks in production, and how fresh the banner is with a page left open.

### Result — 2026-10-27 (owner)
- **The items check (32.2):** 25 of 25 `PASS`.
- **By hand (32.3):** done, 2026-10-27 (owner).
- **D-093 is rolled out to `pilotbin-dev`.**

## 33. `integrityCheck`: the scheduled run, and its alerts (D-092)

A procedure for you to run; nothing here has been created yet. Written for `pilotbin-dev`; for another project, change `--project` (and the region if it differs). Credentials as in §11 step 1. Your Owner role covers Cloud Scheduler, Logging and Monitoring.

### 33.1 The job

```bash
gcloud scheduler jobs describe firebase-schedule-integrityCheck-northamerica-northeast2 \
  --location=northamerica-northeast2 --project=pilotbin-dev \
  --format="yaml(schedule,timeZone,state,lastAttemptTime,status)"
```
Expect `schedule: 15 3,15 * * *` and `timeZone: America/Toronto` since D-175 (before: `15 3 * * *`, UTC), `state: ENABLED`, a `lastAttemptTime` at 03:15 or 15:15 Toronto time, and a `status` that is empty or `{}` (a failed attempt shows a `code`).

### 33.2 The 03:15 run, in the logs

1. **That the scheduler fired it:**
   ```bash
   gcloud logging read 'resource.type="cloud_scheduler_job" AND resource.labels.job_id="firebase-schedule-integrityCheck-northamerica-northeast2"' \
     --project=pilotbin-dev --freshness=3d --limit=10 \
     --format='table(timestamp,severity,jsonPayload.status,httpRequest.status)'
   ```
   One attempt a day at about 03:15 UTC, with no `ERROR` and an HTTP status of 200.
2. **The run line** (the job writes exactly one INFO line per run, counts only):
   ```bash
   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND severity=INFO' \
     --project=pilotbin-dev --freshness=3d --limit=10 \
     --format='table(timestamp,jsonPayload.companies,jsonPayload.itemsChecked,jsonPayload.mismatchesFound,jsonPayload.mismatchesConfirmed,jsonPayload.failed)'
   ```
   The scheduled run is the line timestamped between 03:15 and about 03:25 UTC (the job waits a minute for its second look). Lines at other times are the items check's forced runs (§13.5, line 24). Expect `failed` 0 and `mismatchesConfirmed` 0 on the scheduled line (the check's seeded drift is in its own company, deleted at its cleanup).
3. **Anything else it said** in those three days (mismatches are ERROR, a company it couldn't check is WARNING):
   ```bash
   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="integritycheck" AND jsonPayload.job="integrityCheck" AND severity>=WARNING' \
     --project=pilotbin-dev --freshness=3d --limit=20 \
     --format='table(timestamp,severity,jsonPayload.message,jsonPayload.companyId,jsonPayload.itemId,jsonPayload.code)'
   ```
   Lines here at the forced runs' times are the check's own; at 03:15, look the item up as §10 says.

### 33.3 The drift alert (log-based)

1. **An email channel for the operator** (once per project):
   ```bash
   gcloud beta monitoring channels create --display-name="Pilotbin operator" --type=email \
     --channel-labels=email_address=<the operator's address> --project=pilotbin-dev
   gcloud beta monitoring channels list --project=pilotbin-dev --format="value(name,displayName)"
   ```
   Note the channel's `name` (`projects/<number>/notificationChannels/<id>`).
2. **The policy file**, `integrity-drift-policy.json`, outside the repo (put the channel's name in it):
   ```json
   {
     "displayName": "integrityCheck drift",
     "combiner": "OR",
     "conditions": [
       {
         "displayName": "An integrityCheck mismatch",
         "conditionMatchedLog": {
           "filter": "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"integritycheck\" AND jsonPayload.job=\"integrityCheck\" AND severity=ERROR"
         }
       }
     ],
     "alertStrategy": { "notificationRateLimit": { "period": "3600s" }, "autoClose": "604800s" },
     "notificationChannels": ["projects/<number>/notificationChannels/<id>"],
     "documentation": {
       "content": "An item's quantity doesn't match its movements after a second look. The log line gives the company and item IDs. Look the item up, compare its History, and correct it from History if a person confirms it (runbook section 10). The job never repairs anything.",
       "mimeType": "text/markdown"
     }
   }
   ```
   (`notificationRateLimit` is required for a log-match condition: at most one email an hour.)
3. **Create it, and check:**
   ```bash
   gcloud monitoring policies create --policy-from-file=integrity-drift-policy.json --project=pilotbin-dev
   gcloud monitoring policies list --project=pilotbin-dev --format="table(displayName,enabled)"
   ```
4. **See it fire:** run the items check (§13.5). Its line 24 seeds a drift in its own company and forces a run: one email within a few minutes. (On `pilotbin-dev` it fires at every check run; you can disable it there afterwards with `gcloud monitoring policies update <policy name> --no-enabled --project=pilotbin-dev`.)

### 33.4 The missed-run alert: decided, deferred to Phase 10 (owner, 2026-10-27)

**Built as D-175 (2026-11-09):** twice a day (03:15 and 15:15 **Toronto** time, not UTC as option 1 said), the heartbeat `integrityCheck completed`, and the alerts' steps in RELEASE_RUNBOOK §12, which replace the weekly hand-check below once set up.

§10 specifies an alert when no healthy run line (INFO with `failed=0`) has been written for **36 hours**, as a metric-absence condition. **Cloud Monitoring caps a metric-absence window at 23.5 hours**, so it can't be built as written, and a 23.5-hour window on a daily job would fire between two normal runs. The options:
1. **Run the job twice a day** (03:15 and 15:15 UTC) and alert on 23.5 hours without a healthy run: the documented mechanism, but a functions change (the schedule) and twice the job's reads.
2. **Keep the daily run and check by hand** (33.2) on a set day each week, with no missed-run alert; the drift alert still covers what the job finds.
3. **A rolling 36-hour count** of healthy run lines as a threshold condition (for example a PromQL or MQL condition): possibly possible, not yet checked against the docs or tried.

**Decided (owner, 2026-10-27): option 1, in Phase 10.** `integrityCheck` will run twice a day, with an alert after 23.5 hours without a healthy run line; the schedule change and the alert are built and set up in Phase 10. **Until then, on `pilotbin-dev`: the weekly hand-check** (option 2): once a week, run 33.1 and 33.2 and confirm a healthy 03:15 run line for each day since the last check. 33.1 to 33.3 can be done now.

### 33.5 Then tell me

The job's `describe` line, the scheduled run's line (33.2 step 2), anything 33.2 step 3 showed at 03:15, whether the drift alert emailed. From then on, the weekly hand-check of 33.4.

## 34. Polish: order links, focus, Show password, the item page (D-114)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.**

### 34.1 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

1. **Add item → Order link:** type `shop.example.com/item` (no `https://`) and save: no error; the item's Details show `example.com` as a link that opens `https://shop.example.com/item`. Edit it to `http://shop.example.com/x`: saved as `https://…`. Type `javascript:alert(1)`: refused, "Use a web address, like shop.example.com/item…".
2. **Focus:** tap into any text field (sign-in, Add item, Settings): the ring is grey/slate, never red or orange, in light and dark.
3. **Red only when wrong:** on sign-in, tap Email, then Password, without typing: nothing red. Tap **Sign in** with both empty: both red, each with its message.
4. **Show password:** on sign-in, type a password, tap the eye: it shows; tap again: hidden. Show it, then tap **Sign in**: masked again. Show it, switch to another app and back: masked. With VoiceOver or TalkBack it reads "Show password, toggle button" and then "Hide password, toggle button, pressed".
5. **Password managers:** sign in with iCloud Keychain (iPhone) or Google Password Manager (Android/Chrome) filling the field; create an account and check the manager offers to save the password; both with the password shown and hidden.
6. **The item page** of a low item, as a manager and as an employee: "Low stock" once, under the name; none beside the button; the button reads "± Update", and VoiceOver reads it as "Update, button".
7. **Dark mode**, and no sideways scrolling on the phone.

### 34.2 Then tell me

Anything from 34.1 that looked wrong.

## 35. Custom fields on some items (D-115)

Functions and the web app; **no rules, index or data change, nothing to migrate** (a field without the new setting applies to all items, as before). Run from the repo root after the commit is pushed; credentials as in §11 step 1.

**Order matters: functions first, then the web app.** The new web app sends `appliesTo` when it creates a field (Catalog and the item forms); the old `createCustomField` refuses it, so creating any custom field fails until the functions are deployed.

### 35.1 Functions

```bash
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New:** none.
- **Changed:** `createCustomField` (takes and stores `appliesTo`; refuses required with `some`) and `updateCustomField` (changes `appliesTo`; refuses an edit that would leave a field required on some items).
- **App Engine or deletion prompts:** answer **No**, and tell me.

### 35.2 The web app

Then restart `pnpm dev:web:cloud` on the new tree (§3).

### 35.3 The items check

Run §13.5. It now prints **twenty-six** lines; line 24 is new: a manager creates a field on some items, creates one item with its value and one without; as the employee, the first shows it and the second doesn't; required with "some items" is refused on create and on update, and nothing is written. A `FAIL` there with `INVALID_INPUT` on its first call most likely means the old functions (35.1 not done); `writes-allowed` means a required "some" field got through.

### 35.4 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

1. **Catalog → Custom fields:** your existing fields show no "Only on items that have it" (they apply to all). Edit one: "On all items" is on. Turn it off: "Required for new items" turns off and greys out. Cancel.
2. **Edit an item** (a manager): the custom fields sit under Description, with **Add custom field** below them; no "Custom fields" card further down.
3. **Add custom field → Create a new field:** the notice says it's a company-wide change made at once; "Add this custom field to all items" is unticked. Name it, choose Text, tap **Create field**: the panel closes and the new field is there, with the cursor in it. Type a value and save.
4. **The item page:** the new field shows with its value, after Description. Another item's page doesn't show it; a field on all items with no value reads "—".
5. **Edit that other item → Add custom field → Use an existing field:** the new field is listed; the first item's form doesn't list it (it's already there). Cancel.
6. **Create a field with the box ticked:** it shows on every item's page ("—" where empty) and in Catalog without "Only on items that have it".
7. **Tap Create field twice quickly:** one field is made (Catalog shows one).
8. **As an employee:** Add item shows the fields under Description and no Add custom field button; the item page shows the field with its value.
9. **Dark mode**, and no sideways scrolling on the phone; the panel sits on the bottom edge on the phone, clear of the home indicator.

### 35.5 Then tell me

The deploy's function count, any prompt you answered No to, the items check's twenty-six lines, and anything from 35.4 that looked wrong. Delete the fields you made in 35.4 if you don't want them (archive them in Catalog; there is no delete).

## 36. The dashboard: counts, inventory checks, the Out of stock filter (D-116)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** The dashboard's queries run on indexes that are already READY.

### 36.1 The items check

Run §13.5 (rebuild the operator scripts first, as there). Still **twenty-six** lines; line 5 now also runs the dashboard's counts and sums as both users and the open-requests list as the manager. A `FAIL` on line 5 with `index-missing` or `index-building` names a missing index: tell me before creating one; `httpStatus=403` means a member was refused a dashboard query.

### 36.2 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

The dashboard has no menu entry yet: open it by its address, `/c/dashboard/?company=<your company ID>` (the ID is in any company page's address).

1. **As a manager:** five cards. Active items, Low-stock items and Out-of-stock items under **Stock**; Items to confirm and Open requests (with "Next due …" or "Overdue · was due …") under **Inventory checks**. Low and Out are tinted only when above 0.
2. **Each card opens its list, with as many rows as it says:** Low-stock → Items with **Low stock** on; Out-of-stock → Items with **Out of stock** on, lowest first, the sort greyed with "Out of stock lists the lowest stock first."; Items to confirm → To confirm; Open requests → Activity → Requests.
3. **Out of stock and search:** with Out of stock on, type a search: Out of stock greys out and the note says it's off while you search; clear the search: it's back.
4. **Compare with the console:** the three numbers match what you count in Items (an item at 0 that has a minimum is in both Low and Out; archived items are in neither).
5. **Come back to the page:** change an item's stock in another tab, switch back: the numbers change without a reload. With VoiceOver or TalkBack on, the change is read once, politely ("3 Out-of-stock items."); the first numbers, on arrival, are not.
6. **Offline:** turn on airplane mode and reload from the browser's cache, or switch away and back with the network off: each card says "Couldn't load" with Try again; network on, Try again brings the number back.
7. **As an employee:** four cards, no Open requests.
8. **A company with no items:** zeros, and "No items yet." with **Add item**.
9. **Dark mode**, and no sideways scrolling on the phone; each card is easy to tap.
10. **Usage tab (your read check):** load the dashboard a few times and compare the console's reads with DATABASE_SCHEMA §7.1 and §7.2 (rows marked *est.* are estimates).

### 36.3 Then tell me

The items check's twenty-six lines, anything from 36.2 that looked wrong, and the console's read numbers if you compared them.

## 37. Home first, the low-stock list and recent activity (D-117)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** Both new lists run on indexes that are already READY (the low-stock "Lowest stock first" index, and `createdAt`'s automatic index).

### 37.1 The items check

Run §13.5. Still **twenty-six** lines; line 5 now also runs the low-stock list and recent activity as both users. `index-missing` there: tell me before creating anything.

### 37.2 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

1. **Sign in:** you land on **Home** (the dashboard), as a manager and as an employee. Pick a company from the company list, and accept an invite: both open Home too.
2. **The phone bar, as a manager (D-204):** Home, Items, Scan, Activity, Tools, on one line, nothing scrolling sideways. Tap **Tools**: Restock, Import, Export and Print labels open above the bar. Open Restock: Tools looks current (bold, filled) and reads "Tools, Restock open". Tap your initials at the top right: your name and email, then Settings, Members, Catalog and Sign out. Open Settings: opened again, the menu marks Settings.
3. **As an employee:** Home, Items, Scan and Tools (Restock only); the account menu holds Sign out (and Text alerts when chosen).
4. **Desktop, as a manager:** Home, Items, Scan, Catalog, Activity and Tools in the sidebar; no More, no Members or Settings there. Rest the mouse on your name at the top right: the menu opens (name, email, Settings, Members, Sign out) and closes when the mouse leaves; a click keeps it open.
5. **Low stock:** the 10 lowest low items, lowest first, each with its minimum, "Out" at 0 or below. Tap a row: the item opens. **See all N**: Items with Low stock on, N matching the card. Tap **± Update** on a row: the Update dialog; save; the result is shown, the row and the counts change, and the change is at the top of Recent activity.
6. **Read-only company** (if you have one): ± Update is greyed, with the reason above the list.
7. **Recent activity:** the latest changes with who, what, the item, from → to and when; a correction and a confirm answer read as on the item's History. Tap a row: the item opens. A manager sees **See all in Activity**; an employee doesn't.
8. **Empty states:** a new company says "Nothing is low right now." and "No stock changes yet."
9. **Dark mode**, and no sideways scrolling.
10. **Usage tab:** compare a load's reads with DATABASE_SCHEMA §7.1 (7 to 25 for an employee, 8 to 125 for a manager).

### 37.3 Then tell me

The items check's twenty-six lines, and anything from 37.2 that looked wrong.

## 38. A vibrant dashboard, the bell, coloured navigation (D-118)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** The one new query, a manager's `count()` of the open requests (`status == 'open'`), uses Firestore's automatic single-field index; if the browser console ever shows a "requires an index" error for it, tell me before creating anything.

### 38.1 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

1. **Dashboard:** each box in its colour (Active green, Low amber, Out rose, Items to confirm blue, Open requests violet) with a 2 px border and an icon; the three stock cards are small squares in one row; the number readable, the label not cut off. Try the smallest phone you have (320 px if possible).
2. **Headings:** icons on Stock, Low stock, **Inventory check requests** (renamed) and Recent activity. Low-stock rows show **Out** or **Low**; recent activity rows show +N / −N / 0.
3. **The bell, nobody to act:** with no open requests, no bell for anyone.
4. **One kind:** ask one employee to confirm (Stock count request, chosen person). The employee's bell shows the count and goes straight to To confirm; the manager's shows 1 (open requests) and goes to Activity → Requests.
5. **Two kinds:** ask everyone. The manager's bell shows the total and opens a small menu with both entries; each opens its page. Over 99 shows "99+".
6. **Screen reader** (VoiceOver or TalkBack): the bell reads "Notifications, 3 items to confirm" (or both kinds, "menu button"); answer a confirm in another tab, come back to the first: the change is read out once; nothing is read on the first load.
7. **Navigation:** each entry's icon in its colour (Home blue, Items green, Catalog purple, Activity amber, Members teal, Settings slate). The current page is bold, with a filled icon and a bar (above it on the phone, at its left on desktop). Open Settings through More: More takes the slate hue and the bar.
8. **Dark mode** for all of the above, and no sideways scrolling.
9. **Usage tab:** Home costs the same as before (DATABASE_SCHEMA §7.1); other pages add 2 aggregations (3 for a manager), Items and Activity 0 (1 for a manager).

### 38.2 Then tell me

Anything from 38.1 that looked wrong.

## 39. Items polish 2 (D-119)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** Delete item uses the existing `archiveItem`; the photo on Add item uses the existing photo flow.

### 39.1 The items check

Run §13.5: still twenty-six lines, unchanged (Add item sends what it sent before; a new item's precision is its unit's, as when Decimals was left alone).

### 39.2 By hand, on a phone (and once on a desktop)

**Done 2026-10-28.**

1. **Row menu, as a manager:** Items → "⋯" on an active item: Stock count request, Duplicate, **Delete item**. Choose it: "Delete “…”?" with the history-kept sentence. Cancel: back on the "⋯". Delete: "Deleted “…”…", the row goes; Items → Archived shows it, and Restore on its page brings it back with its history.
2. **As an employee:** the "⋯" has Duplicate only.
3. **Read-only company** (if you have one): Delete item greyed with why; Add item greyed with why on Items and on the dashboard.
4. **Item page:** an item with no supplier, location, order link, reorder level or description shows none of those rows; an empty custom field shows nothing. Edit still shows every field.
5. **Add item:** the photo tile first (a small square, "Choose a photo"); tap it: the camera and library offer; the photo fills the tile; save: the item opens with its photo. The red asterisk on Name (and on a required custom field), and on the name in the "Other…" unit and "New category…" dialogs; Starting quantity unmarked. No "(optional)" anywhere on the form; no Decimals.
6. **Remove a field (×):** it goes; **Add field** lists it and puts it back. Leave Add item and come back: still removed on this phone; on another phone or as another person, all fields show. A private/incognito tab: all fields show.
7. **Duplicate** an item with a description after removing Description: the copy still shows the description; Decimals is there (until D-146, which removed it, §57).
8. **Update buttons:** "+ / −" before Update on the item page and on the dashboard's low-stock list; with VoiceOver/TalkBack it is read as "Update" (or "Update <item>").
9. **Dashboard:** Add item in the header (desktop) or the round + (phone), as on Items.
10. **Dark mode** for all of the above, and no sideways scrolling.

### 39.3 Then tell me

The items check's twenty-six lines, and anything from 39.2 that looked wrong.

## 40. Deactivating a company, slice A: the server (D-120)

**Done 2026-10-28** (the lifecycle check 8 of 8).

Functions only; **no rules, index or data change, and no web change** (slice B brings the screens). Until slice B, nobody can deactivate a company except the cloud check, on its own throwaway company.

### 40.1 Deploy

1. On the new tree: `pnpm build:functions`, then deploy every function at once (§13.3's command), so no old function meets a `deactivated` company. Two new functions: `deactivateCompany`, `reactivateCompany`; every company-scoped function changes (its entitlement check reads the company too).
2. Confirm **35 functions** are listed (33 before, plus the two new), all in `northamerica-northeast2`.

### 40.2 The lifecycle check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-lifecycle.mjs --project pilotbin-dev
```

It asks for one password (twice) for its two throwaway accounts. **Eight lines,** all `PASS`: the setup, deactivate, read-only (both members, reason "deactivated"), writes refused but reads allowed, deactivate again changes nothing, reactivate, the employee refused, and the cleanup.

### 40.3 The other checks, unchanged

Run §13.5 (the items check, 26 lines) and the trials check (§11): every write callable now also reads the company document, and both must still pass.

### 40.4 Then tell me

The eight lines, and the items and trials checks' results.

## 41. Stock cards, answers for managers, Sign out only (D-121)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** Rebuild the operator bundle (`pnpm --filter @pilotbin/functions build:operator`) before the next items check: its line 5 now runs the Low-stock count with `quantity > 0`, on the existing low-stock index.

### 41.1 By hand, on a phone (and once on a desktop)

1. **Dashboard, stock cards:** numbers and words in dark grey (light grey in dark mode), borders softer.
2. **Out of stock counted once:** an item at 0 with a minimum is in Out-of-stock only; the Low stock list still shows it, marked Out; "See all" opens Items → Low stock.
3. **An answer:** as an employee, answer a quantity check from To confirm, once matching and once with a new count and a note. As a manager who had opened Activity → Requests before on that phone: the bell shows "N requests with new answers"; the request's items say "Confirmed …" / "Updated … → …" with the note under it. Open Requests: the bell stops counting them.
4. **The account menu:** Sign out only.
5. **Dark mode**, and no sideways scrolling.

### 41.2 Then tell me

The items check's twenty-six lines, and anything from 41.1 that looked wrong.

## 42. Deactivating a company, slice B: the web (D-120)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change** (slice A is deployed).

### 42.1 By hand, on a phone (and once on a desktop)

1. **Deactivate:** as a manager, Settings → **Deactivate company**: "Deactivate <company>?" with the sentence about nothing being deleted; no name to type. Deactivate: "… is deactivated."
2. **The banner:** on every page, "… was deactivated by <you> on <date>. Changes are turned off for everyone." with **Reactivate**. The read-only notes say "This company is deactivated, so …", never "trial". No bell.
3. **As an employee:** the company list no longer shows it ("Your company has been deactivated. Ask a manager…" if it was the only one); opened by its address, the banner says "You can view it; changes are turned off…", and there is no Reactivate. VoiceOver/TalkBack reads the banner.
4. **The manager's company list:** "Show deactivated companies (1)" (open by itself if nothing else is active); **Reactivate** there; it goes back to the list.
5. **Trial ended while deactivated** (if you can arrange it with the operator script on a test company): after reactivating, the notes say "Your trial has ended, so …".
6. **Activity:** "deactivated the company", "reactivated the company".
7. **Dark mode**, and no sideways scrolling.

### 42.2 Then tell me

Anything from 42.1 that looked wrong.

## 43. Restock, slice 1: the server foundations (D-125)

Rules, indexes, the config and functions; **no web change** (the screens come with slices 3 and 4). Until then, nobody reaches the four new callables except the cloud check, in its own throwaway company. Run in this exact order, from the repo root, after the commit is pushed, in an **interactive terminal**. Credentials as in §11 step 1 (`gcloud auth application-default login`, quota project `pilotbin-dev`).

### 43.1 Rules and indexes, then wait until the indexes are built

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules,firestore:indexes
```
- **Rules:** every active member reads `purchaseRequests`, their `history` and `purchaseOrders`; no client writes them. Nothing else changes.
- **Indexes:** three new composite indexes on `purchaseRequests`: `(status, createdAt ↓)`, `(status, overdueFrom)`, `(status, closedAt ↓)`; and two field exemptions, `purchaseRequests.note` and `.decisionNote`. **52 composite indexes in all** (49 before).
- **Deletion prompt:** if the CLI offers to delete indexes or exemptions that aren't in `firebase/firestore.indexes.json`, answer **No**, and tell me what it lists.

**Confirm they're built.** Run this until it prints exactly one line, `52 READY`:
```bash
gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
```
- **While building:** a second line such as `   3 CREATING`. Wait a minute and run it again (usually a few minutes on a small database).
- **`NEEDS_REPAIR`, or a total other than 52:** stop, and tell me the lines.

### 43.2 Config: the seven restock rate limits (dry run first)

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
- **The preview should show one line,** `would set platformConfig/global.rateLimits: {…} → {…}`. The left side is what `pilotbin-dev` has now; the right side is the seed. The key order may differ.
- **Apply only if** the left side's four values are `writesPerMinutePerUser` 60, `companyCreationsPerHourPerUser` 5, `invitesPerDayPerCompany` 20, `photoUploadsPerHourPerUser` 60, and the right side adds exactly these seven: `reportLowStockPerHourPerUser` 60, `sendFollowUpPerHourPerUser` 30, `cancelPurchaseRequestPerHourPerUser` 60, `rejectPurchaseRequestPerHourPerUser` 120, `markOrderedPerHourPerUser` 60, `updateExpectedArrivalPerHourPerUser` 60, `receiveItemPerHourPerUser` 120. If anything else differs, stop and tell me: `--set` replaces the whole map.
- **Then:**
  ```bash
  node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
  ```
  It prints `set    platformConfig/global.rateLimits = {…}`.
- **Why before the functions:** each restock callable refuses with `INTERNAL` until its key is set. Nothing else reads them. Slice 2's three callables use keys already set here.

### 43.3 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New callables (4):** `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest`, `rejectPurchaseRequest`.
- **Changed:** `archiveItem` (cancels a pending low-stock report, refuses an item on order with `ITEM_ON_ORDER`), and the error details every callable may send (D-125); every function is redeployed.
- **Deletion prompt:** answer **No** to any function deletion, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev` should list **39 functions** (35 before, plus the four), all in `northamerica-northeast2`.

### 43.4 The restock check: `cloud-check-restock`

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-restock.mjs --project pilotbin-dev
```

It asks for one password (twice) for its two throwaway accounts. **Eleven lines,** all `PASS`:
1. the setup (accounts, the invite, a company, two items);
2. a member reports (pending, its first history entry, the item Reported, one audit entry and one event);
3. a second report is refused and names the first;
4. a follow-up too soon is refused with its time;
5. a non-reporter's follow-up is allowed and counts in the same limit (the reporter is then too soon);
6. the item's `updatedAt` and version are unchanged by the report and the follow-up;
7. Don't order needs a reason; with one, the report is rejected and the item cleared;
8. archiving cancels a pending report (`item_archived`) and clears the item;
9. the three tabs and the three counts run for the employee, on their indexes;
10. the history is in write order, and no note reaches history, audit entries or events;
11. the cleanup.

That is nine check lines between the setup and the cleanup. To reach a follow-up without waiting a day, the check moves its own report's `createdAt` two days back with the Admin SDK, in its throwaway company only. **An item on order refused by archive** is checked in slice 2, when an order can be made. `(index-building)` on line 9 means 43.1 isn't finished: wait, and run it again.

### 43.5 The other checks, unchanged

Run §13.5 (the items check) and the lifecycle check (§40.2): `archiveItem` and the error details changed, and both must still pass.

### 43.6 Then tell me

The `52 READY` line, the config dry run's two sides (values only), the function count, the restock check's lines, and the items and lifecycle checks' results.

## 44. Restock, slice 2: ordering and receiving on the server (D-125)

Functions and the config check only: **no rules or index change** (slice 1's three indexes serve slice 2) and **no web change**. Until slices 3 and 4, only the cloud check reaches the three new callables, in its own throwaway company. Run from the repo root after the commit is pushed, in an **interactive terminal**; credentials as in §11 step 1.

### 44.1 Config: the rate limits (dry run first)

Slice 2's three keys (`markOrderedPerHourPerUser` 60, `updateExpectedArrivalPerHourPerUser` 60, `receiveItemPerHourPerUser` 120) were seeded in §43.2. Confirm they are there:

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
- **Expected:** the dry run shows the left side equal to the right side: all eleven keys, with `markOrderedPerHourPerUser` 60, `updateExpectedArrivalPerHourPerUser` 60 and `receiveItemPerHourPerUser` 120. Then there is nothing to apply.
- **If the left side lacks any of the three** (and every other value equals the right side), apply it:
  ```bash
  node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
  ```
  Until a key is set, its callable refuses with `INTERNAL`.
- **If anything else differs,** stop and tell me: `--set` replaces the whole map.

### 44.2 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New callables (3):** `markOrdered`, `updateExpectedArrival`, `receiveItem`.
- **Changed:** `cancelPurchaseRequest` (a manager may now cancel an order), `correctMovement` (a delivery is `DELIVERY_NOT_CORRECTABLE`); every function is redeployed.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev` should list **42 functions** (39 before, plus the three), all in `northamerica-northeast2`.

### 44.3 The restock check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-restock.mjs --project pilotbin-dev
```

**Twenty-one lines,** all `PASS`: the setup (now three items), slice 1's nine, then slice 2's ten, then the cleanup:
1. an employee's Mark as ordered is refused;
2. a manager orders with a date: the item Ordered with `overdueFrom`, its `updatedAt` and version unchanged;
3. the arrival date changes, and the item's `overdueFrom` follows;
4. **archiving an item on order is `ITEM_ON_ORDER`** and changes nothing;
5. a partial delivery: a `delivery` movement, the quantity, received so far;
6. a delivery is `DELIVERY_NOT_CORRECTABLE`;
7. the complete delivery: received, the item cleared;
8. a second complete is refused;
9. an item nobody reported, ordered for earlier today: the overdue count finds it;
10. a manager cancels that order: cancelled, the item cleared, the overdue count back to 0.

### 44.4 The other checks

Run the items check (§13.5): `correctMovement` changed, and it must still pass.

### 44.5 Then tell me

The config dry run (values only), the function count, the restock check's lines and the items check's result.

## 45. Restock, slice 3: the report screens (D-126)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** It needs slice 1's functions and indexes, deployed in §43 (done). Slice 2 (§44) can go before or after: until it is deployed nobody can order, so the Ordered and Overdue states and the "orders overdue" bell line stay empty.

### 45.1 By hand, on a phone (and once on a desktop)

Use a test company with a few items, one with a reorder level ("Reorder up to"), and an employee as well as a manager.
1. **Item page, as the employee:** under the stock card, **Restock** says "Not reported." Report low stock: the sheet asks how many (prefilled with reorder-up-to minus the quantity), a note with its counter, and "Everyone in the company can read this.". Report: the card shows "Reported by <you>, <when>", the amount and the note; **Follow up** is off with "You can follow up from …"; **Withdraw report** is there.
2. **Items:** the row shows **Reported**. Another row's "⋯" has **Report low stock** (beside Duplicate); report it from there. On a reported row the "⋯" has **Follow up**; tapping it now says "You can follow up from …".
3. **Home:** no Restock section. In **Low stock**, each row with a report or an order shows a chip beside "Low"/"Out", the same size, with an icon: **Reported**, **On order** or **Overdue**. The "⋯" beside Update reports an item, or follows up one already reported.
4. **A second report:** on a second phone (or a second browser), open Items as the manager before the employee reports an item; after the employee reports it, report it again from the manager's list: "“…” already has a low-stock report." with **See the report**, which opens its card.
5. **The bell, as the manager**, on any page but Home: "N low-stock reports" (and "N orders overdue" once slice 2 has an overdue order), on Home too. Tapping it opens Items. **As the employee:** no restock line.
6. **Withdraw:** as the reporter (or a manager), Withdraw report, confirm: "Report withdrawn.", and the card offers Report low stock again.
7. **Settings → Follow-up timing** (manager): "Wait before allowing a follow-up (days)" with its sentence. Set it to 1; after a day, the employee's Follow up is on, and sends "Follow-up sent to the managers.".
8. **Archive** (manager) a reported item: the confirmation adds "Its low-stock report will be cancelled.".
9. **Read-only:** in a deactivated test company (Settings → Deactivate company), the Restock buttons and menu entries are off with "This company is deactivated, so restocking is turned off.". Reactivate afterwards.
10. **Dark mode**, no sideways scrolling, and VoiceOver/TalkBack reads the sheet's note hint and the "You can follow up from …" line with the button.

### 45.2 Then tell me

Anything from 45.1 that looked wrong.

## 46. The item page's top card, teal add buttons, the compact Stock row (D-122, D-124)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.**

### 46.1 By hand, on a phone (and once on a desktop)

1. **An item page:** the photo, name, SKU and status, then the stock, all in **one white card** (dark: the card colour); on a desktop the stock sits to the right of the photo and name, with a hairline between. The quantity shows **once**, large, with no "In stock" label above it (the status pill says it). A notice after Update appears under the card.
2. **Teal buttons:** Add item (the header button, the round + on a phone, and on an empty dashboard), Add on the item form, Add category/supplier/location, Add unit, Invite, Create company: teal with dark ink, in light and dark. No orange button is left (the bell's badge stays orange).
3. **The Items header icon** is teal on Items, Add item, Edit item and To confirm; the sidebar and bottom-bar Items tile keep their green.
4. **Home → Stock:** one compact row in a white card, three cells side by side (blue Active, indigo Low stock, violet Out of stock, colour only in the small icon tiles), each a link to its list, at least 44 px tall. At 0 the tile keeps its colour.
5. **Dark mode**, no sideways scrolling, VoiceOver/TalkBack reads "Quantity:" before the number on the item page.

### 46.2 Then tell me

Anything from 46.1 that looked wrong.

## 47. Restock, slice 4: the manager and receiving screens (D-128)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.** It needs slices 1 and 2 deployed (§43, §44: done).

### 47.1 By hand, on a phone (and once on a desktop)

Use a test company with two or three low items, one with a supplier, and an employee as well as a manager, each on their own phone (or browser).
1. **Report and follow up, as the employee:** report two items from their pages (§45.1). On Items, the header has a **Restock** link; it opens **Items → Restock** on **Reported**, showing both, newest first, with "Reported 2" on the tab. The employee reads "Managers mark reports as ordered." and has no Select.
2. **The bell, as the manager:** "2 low-stock reports" opens Items → Restock on **Reported** (the address ends in `tab=reported`).
3. **Order, as the manager:** **Select to order**; tick both; the bar at the top says "2 selected" and stays in view while scrolling. **Don't order** is off with two ticked. **Mark as ordered**: Mark as ordered with no date says "Choose the arrival date."; the date picker allows today up to a year ahead; the supplier is filled in when both items have the same one; each item's amount is prefilled. Save: "Marked 2 items as ordered.", the list empties, and **On order** says 2.
4. **On order:** both rows, soonest first, each "Ordered · <day>", the amount ordered and who ordered it. As the manager, the "⋯" has **Change arrival date** and **Cancel order**; as the employee there's no "⋯", only **Receive delivery**.
5. **A partial delivery, as the employee:** Receive delivery on one: the quantity is prefilled with what's left; "Is the order complete?" is No unless the quantity reaches the amount ordered; "A delivery can't be corrected afterwards, so make sure the quantity is right." sits above Save. Enter less than ordered, choose No, Save delivery: "Received N box. More is coming.", and the row says "N of M box received".
6. **The rest through Update, as the employee:** on that item's page the Restock card shows the order, "Received so far", "Ordered with 1 other item", and Receive delivery. Tap **Update**, raise the quantity: "**Is this the order arriving?**" appears with **neither answer selected**, and Save is off until one is chosen. Choose Yes: "Is the order complete?" appears (Yes when it reaches the amount ordered). Save delivery: "Received N box. The order is complete.", the quantity updates, and the card is back to "Not reported.". Lowering the quantity, or an item not on order, asks nothing.
7. **Closed:** the item is there, "Received <when> by <who>".
8. **Change arrival date, as the manager**, on the other order: "This date can change 10 more times."; pick a later day and a time; the row says "Expected at <time>". Make it overdue the honest way: if you have an order whose date has passed, its badge says "Overdue · was due …", it leads the On order list, the tab says "· 1 overdue", and the bell says "1 order overdue" (opening On order).
9. **Cancel order, as the manager:** "The order closes. What has arrived so far stays in stock.", an optional reason with its counter and "Everyone in the company can read this.". Cancel order: "Order cancelled.".
10. **Don't order, as the manager:** report an item again, Select it alone, Don't order: the reason is required ("Say why it won't be ordered."); then "Closed without ordering.", and Closed says "Not ordered".
11. **Archive:** on an item on order, Archive is off with "This item is on order. Receive or cancel the order first.".
12. **History and Activity:** the item's History says "received a delivery of N box of “…”", with no Correct button. Activity (manager) has a line for each step: reported, followed up, ordered 2 items (their names) arriving <day>, received, changed the arrival date (from → to), cancelled the order, decided not to order (with a reason). No note or reason text appears anywhere but on the report.
13. **Read-only:** in a deactivated test company, Items → Restock says "This company is deactivated, so restocking is turned off." and Select to order, Receive delivery, the "⋯" entries and the card's buttons are off. Reactivate afterwards.
14. **Dark mode**, no sideways scrolling at 390 px, the sheets as bottom sheets on the phone; VoiceOver/TalkBack reads each checkbox as "Select <item>", the radio groups by their question, and "Receive delivery: <item>" on each row.

### 47.2 Then tell me

Anything from 47.1 that looked wrong.

## 48. Employee permission switches, slice 1: the server and the shared reader (D-135, D-134)

Functions and web, **both, before slice 2**. Slice 1 adds the optional `settings.employees` to the company document's schema (strict on both sides) and nothing that writes it. Slice 2 adds the writer, and a running version that doesn't know the field would fail on the first company where a manager saves a switch. **No rules, indexes or config** (`git diff --stat main -- firebase/` is empty). This is also D-131's first deploy (its functions were never deployed, §16 Q13 of the design note).

### 48.1 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **No new or deleted callables.** Every function is redeployed.
- **Changed behaviour:**
  - `updateItem` now needs `edit_item_details` (managers; employees only with "Edit item details" on, off by default);
  - `createItem` and `createCustomField` check the switches;
  - `createCustomField` refuses `required: true` from an employee (D-134);
  - `receiveItem` checks its switch.
  With nothing stored, every company behaves as it did before, plus D-131 (employees set stock levels on new items and add optional custom fields).
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev` should show the same functions as before, all in `northamerica-northeast2`.

### 48.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3) right after 48.1. Nothing on screen changes for managers. An employee's Add item shows Minimum, Reorder up to and "Add custom field" (D-131).

### 48.3 The items check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
```

Line 2 (**Create**) changed:
- the employee's stock levels are now **stored**;
- the check then turns "Set low-stock levels" off on its own throwaway company, the employee's levels are refused with `STOCK_LEVELS_MANAGERS_ONLY`, and the switch is removed again.

Every line should be `PASS`.

### 48.4 By hand, on a phone

1. **As an employee,** Add item shows Minimum and Reorder up to; save an item with a minimum: it keeps it.
2. **Add custom field** from Add item works for the employee (an optional field). There is no way to make it required there.
3. **As an employee,** the item page has no Edit, as before.
4. **As a manager,** nothing has changed.

### 48.5 Then tell me

The items check's output, the functions list, and anything from 48.4 that looked wrong.

## 49. Employee permission switches, slice 2: the writer (D-135)

Functions first, then the web. **No rules, indexes or config** (`git diff --stat main -- firebase/` is empty). Slice 1 (§48) is deployed, so every running version already reads `settings.employees`, and it is safe for a manager to save one now.

### 49.1 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **No new or deleted callables.** `updateCompanySettings` now takes the five switches (managers only, audited); every function is redeployed.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev`: the same functions as before, all in `northamerica-northeast2`.

### 49.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3) after 49.1 (the old web never sends `employees`, so the order only matters for the new section). Settings gets **What employees can do**. Employees' screens don't change yet (slice 3): a switch that's off is enforced by the server, so an employee who tries gets the usual "you can't do this" message.

### 49.3 The items check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
```

It now prints **twenty-seven** lines:
- **Line 2 (Create)** checks only that the employee's levels are stored at the default. It no longer writes the company directly.
- **Line 25 is new.** Through `updateCompanySettings`:
  - the manager saves "Set low-stock levels" off: the employee's levels are refused with `STOCK_LEVELS_MANAGERS_ONLY`;
  - then "Add items" off: the employee is refused with `PERMISSION_DENIED`, and can't save the switches either;
  - the manager adds an item with levels throughout;
  - the switches go back to the defaults, and the employee adds an item again;
  - the audit's last entry names only the two switches that changed.

A `FAIL` on line 25 with `INVALID_INPUT` on its first save most likely means the old functions (49.1 not done).

### 49.4 By hand, on a phone

1. **As a manager,** Settings → **What employees can do**:
   - all on except **Edit item details**, each with its line, and the two fixed lines under them;
   - the words "permission", "capability" and "role" appear nowhere.
2. **The levels note:** turn **Add items** off. Under **Set low-stock levels**, "Applies when employees can add or edit items." appears, and the switch keeps its position. Turn **Add items** back on: the note goes.
3. **Save and Activity:** turn **Receive deliveries** off and Save: "Saved". Activity says "<you> stopped employees receiving deliveries". Turn it back on: "… let employees receive deliveries".
4. **Two managers:** on another browser, open Settings, change a switch and save. On the first, change a different section and save. It saves without asking. Changing the same section is the existing "Someone changed these settings" flow.
5. **An employee:** with **Add items** off, Add item still shows (slice 3 hides it), but saving says the existing permission message, and nothing is added. Turn it back on afterwards.
6. **Read-only:** in a deactivated test company, the section's switches are off, there is no Save, and the page's notice says why. Reactivate afterwards.
7. **Dark mode,** no sideways scrolling at 390 px; VoiceOver/TalkBack reads each switch with its label, its state and its line.

### 49.5 Then tell me

The items check's twenty-seven lines, the functions list, and anything from 49.4 that looked wrong. Put the switches back as they were (all on but Edit item details) if you changed them.

## 50. Employee permission switches, slice 3: the employee screens (D-135)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change** (`git diff --stat main -- firebase/` is empty; slices 1 and 2 are deployed, §48–§49). The items check is unchanged (twenty-seven lines).

### 50.1 By hand, on two phones (or browsers): a manager and an employee

Start with the switches at their defaults (all on but **Edit item details**).
1. **Defaults, as the employee:**
   - Items and the dashboard have **Add item** (the header pill from 1024 px, the round + on a phone), and a row's "⋯" has **Duplicate**.
   - Add item shows **Minimum** and **Add custom field** (D-136: Reorder up to is gone from every screen).
   - An item page has no **Edit**.
2. **Edit on, live:**
   - **As the manager,** Settings → What employees can do: turn **Edit item details** on and Save.
   - **On the employee's open item page,** **Edit** appears within a second or two, with no reload.
   - **Open it:** Name, SKU, Description, Order link, Category, Supplier, Location and the custom fields are there. The unit shows as text with "Only managers change the unit."; there are no Decimals. Minimum is there while **Set the minimum** is on (D-136).
   - **Change the name and save:** the item page shows the new name. As the manager, the item's History (Edits) and Activity name the employee.
3. **Add items off:**
   - **As the manager,** turn it off and Save.
   - **As the employee,** without reloading: Add item goes from Items and the dashboard (header and +), and **Duplicate** goes from the rows' "⋯".
   - **Typing the Add item address** says "Ask a manager to add items."
   - **In a company with no items,** the empty list and the dashboard say the same.
4. **Set the minimum off,** with Add items back on: Add item has no Minimum.
5. **Add custom fields off:**
   - **On Add item,** "Add custom field" becomes **Use an existing field**, which lists only the fields some items have. It is gone when there are none.
   - **The "Add field" menu** for fields taken off the form is unchanged.
6. **Receive deliveries off:** mark an item as ordered (as the manager). Then, as the employee:
   - **On order** has no **Receive delivery**, and says "A manager records deliveries in this company.";
   - the item's Restock card says the same;
   - **Update**, raising the quantity, never asks "Is this the order arriving?". It says "This item is on order. If this is the delivery, tell a manager so they can receive it and close the order." and saves as an ordinary change.
   - **The manager** still has Receive delivery.
7. **A save after a switch went off:**
   - **The setup:** as the employee, open Edit on an item and change the description. Before saving, as the manager, turn **Edit item details** off and Save.
   - **The employee's form** stays open. Save says "A manager has just turned this off for employees." and nothing is saved.
   - **Receive delivery** does the same: the sheet closes with that message.
8. **Read-only:** in a deactivated test company:
   - **Add item** is shown off with the deactivated reason, whatever the switches say;
   - **Receive delivery** is shown off with why;
   - **Settings' switches** are off, with no Save.

   Reactivate afterwards.
9. **Managers, throughout:** nothing changes for them, whatever the switches say.
10. **Dark mode,** no sideways scrolling at 390 px; VoiceOver/TalkBack reads the new lines.

### 50.2 Then tell me

Anything from 50.1 that looked wrong. Put the switches back to the defaults afterwards (all on but Edit item details).

## 51. Polish: the arrival date only, "Reorder up to" gone, restock steps in History (D-137)

**One index, then the web app.** No functions, rules or config change. `git diff --stat main -- firebase/` shows only `firestore.indexes.json`: one composite index, `purchaseRequests (itemId ↑, createdAt ↓)`, which makes 53 in all.

### 51.1 The index

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:indexes
```

- **Deletion prompt:** answer **No**, and tell me what it lists.
- **Wait until it's built.** Run this until it prints exactly one line, `53 READY`:

  ```bash
  gcloud firestore indexes composite list --project pilotbin-dev --format="value(state)" | sort | uniq -c
  ```

  - **While it builds** you'll see a second line, such as `1 CREATING`; wait a minute and run it again.
  - **Or in the console:** Firestore → Indexes → Composite; the new `purchaseRequests` index shows **Enabled**.

### 51.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3), **after** 51.1 shows `53 READY`.

**If the index isn't ready yet:**
- **All** (History's default) still shows the stock changes (and, for managers, the edits), without the restock steps.
- **Restock** shows "We couldn't load the history. Check your connection and try again." with Try again.
- The other chips are unaffected.

Once the index is built, Try again (or reopening the item) shows the steps.

### 51.3 By hand, on a phone

1. **Arrival date only:**
   - Mark as ordered and Change arrival date ask for a date only; there is no time field.
   - An order shows "Ordered · Thu 5 Nov", with no time, on the card, the On order tab and in Activity. That includes an older order that had a time.
   - Change arrival date with the same date says "That was already the arrival date." and doesn't count toward the 10 changes.
2. **"Reorder up to" is gone:**
   - Add item and Edit (managers and employees), the item page's Details and a Duplicate's copy have no Reorder up to.
   - Report low stock's "How many to order" starts empty, and so does Mark as ordered's amount for an item nobody reported.
   - Settings → What employees can do says **Set the minimum**.
   - An item that had a Reorder up to keeps it in the data; nothing shows it.
3. **Restock in History, as an employee:**
   - **Restock** is a chip. On an item that was reported, followed up, ordered, had its date changed, received in part and in full, the chip lists each step, newest first, with who and when: "reported low stock, asking for 6 box", "followed up", "marked it as ordered (8 box), arriving Thu 5 Nov", "changed the arrival date to Mon 9 Nov", "received 3 box; more is coming", "received 5 box; the order is complete".
   - The report's note appears nowhere in History.
   - **Under All,** the steps sit among the stock changes. A delivery appears once, as its stock change.
   - **"Only mine" and the dates** narrow the steps too. A step has no Correct button.
4. **As a manager:** the same steps, beside Edits and Photos.
5. **Dark mode,** no sideways scrolling at 390 px; VoiceOver/TalkBack reads each step as one line.

### 51.4 Then tell me

The `53 READY` line, and anything from 51.3 that looked wrong.

## 52. Employees' actions wait for the company's switches (D-138)

The web app only: restart `pnpm dev:web:cloud` on the new tree (§3). **No functions, rules, index or data change.**

### 52.1 By hand, on a phone, as an employee

1. **Add items off:** with **Add items** off (Settings, as a manager), open Items, the dashboard and an item's "⋯" on a slow connection (Chrome DevTools → Network → Slow 4G works too). Add item, the round + and Duplicate never appear, not even for a moment.
2. **An empty company:** with no items, "Ask a manager to add items." appears only once the page has loaded, never before something else.
3. **Edit turned on:** the item page's Edit appears once the switches arrive; nothing appears and then goes.
4. **Typing the Add item or Edit address directly:** "Loading the form…" (or "Loading the item…") first, then the form or the notice. Never "Ask a manager…" or "Only managers can edit items." followed by the form.
5. **Receive deliveries off:** an item on order never shows Receive delivery, even for a moment. The line "A manager records deliveries in this company." appears once loaded.
6. **As a manager,** everything shows at once.

### 52.2 Then tell me

Anything that appeared and then disappeared. Put the switches back to the defaults afterwards (all on but Edit item details).

## 53. Unit cost, slice A2: the server and the shared reader (D-136)

Rules, then functions, then the web. **No index, no config, no data change** (`git diff main -- firebase/firestore.indexes.json` is empty; the index count stays 53). No screen shows a cost yet (slice A3); this slice makes the server ready for it.

### 53.1 Rules first

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules --dry-run
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules
```
- **What changes:** two new read rules. `companies/{cid}/itemCosts/{itemId}`: active managers, and active members only while the company's `settings.employees.seeItemCosts` is exactly `true` (missing means off; nothing sets it yet). `…/itemCosts/{itemId}/costHistory/{entryId}`: active managers only. No client writes; everything else unchanged.
- **Why first:** the new functions write costs as soon as they run. With the old rules those documents are denied by default, so a manager could save a cost and never read it back (the items check's line 26 fails with `cost-read-refused`). Deployed first, the rules are harmless: nothing writes `itemCosts` until 53.2.

### 53.2 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **No new or deleted callables.** `createItem` and `updateItem` take an optional `unitCost` (managers only) and **refuse `reorderTarget`** (`INVALID_INPUT`); every function is redeployed.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev`: the same functions as before, all in `northamerica-northeast2`.

### 53.3 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3) **after 53.2**. The web (since D-137) never sends `reorderTarget`, so the order is safe either way. Settings → **What employees can do** now saves exactly the five switches (the sixth exists only in the schema until A3). Nothing looks different.

### 53.4 The items check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
```

It now prints **twenty-nine** lines:
- **Line 26 is new (unit cost):** the manager creates an item with a cost of 12.50; it's read back through the rules as the manager (REST, with App Check) and is exactly 1250; the audit says only `added`. With "See item costs" at its default (missing), the employee's read is refused (403), and the employee's own cost is refused with `PERMISSION_DENIED` on create and on edit; the cost is still 1250.
- **Line 27 is new ("Reorder up to"):** a manager's create and edit with `reorderTarget` are refused with `INVALID_INPUT`.

What a `FAIL` most likely means:
- line 26 `cost-read-refused`: the rules aren't deployed (53.1);
- line 26 or 27 `writes-allowed`, or line 26 `INVALID_INPUT` on the manager's create: the old functions (53.2 not done).

### 53.5 By hand, on a phone

1. **As a manager,** add an item and edit one: both save as before; there is no "Reorder up to" anywhere.
2. **Settings → What employees can do:** change a switch and Save: "Saved", and Activity names that switch only.
3. **As an employee,** add an item with a minimum (the default switches): it saves.

### 53.6 Then tell me

The items check's twenty-nine lines, the functions list, and anything from 53.5 that looked wrong.

## 54. Unit cost, slice A3: the writer and the screens (D-136)

Functions, then the web. **No rules, index, config or data change** (`git diff --stat main -- firebase/` is empty; slice A2's rules, §53, are deployed).

### 54.1 Functions first

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **No new or deleted callables.** `updateCompanySettings` now takes the currency and the sixth switch, "See item costs" (managers only, versioned, audited). Every function is redeployed.
- **Why first:** the new web sends the currency and all six switches. The A2 functions refuse both (`INVALID_INPUT`), so Settings' Currency and "What employees can do" saves would fail until this is deployed. The other way round is safe: the old web's five-switch save is still taken, and keeps "See item costs" as it is.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev`: the same functions as before, all in `northamerica-northeast2`.

### 54.2 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3) after 54.1.

### 54.3 The items check

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
```

It now prints **thirty** lines:
- **Line 25 (switches)** now expects all six switches stored after each save (the sixth stays off).
- **Line 28 is new ("See item costs"):** the manager turns it on through `updateCompanySettings`; the employee then reads line 26's cost through the rules (1250); the manager turns it off again, and the employee's read is refused (403). The switch is left off.

What a `FAIL` most likely means:
- line 25 `unexpected-result`, or line 28 `INVALID_INPUT` on the first save: the A2 functions (54.1 not done);
- line 28 `cost-read-refused`: the rules aren't A2's (§53.1).

### 54.4 By hand, on a phone (a manager and an employee, two browsers)

1. **Settings, as the manager:** **Currency** sits under Company profile, "US dollar (USD)", with "Costs already entered keep their numbers; they aren't converted." under it. **What employees can do** ends with **See item costs**, off, "See each item's unit cost on its page. Only managers can enter or change costs."
2. **A cost:** open an item. Details has **Unit cost** "—" with **Edit**. Tap Edit: **Unit cost** in Stock, after the quantities, with "$" inside the box and no line under it. Type `12,50`: "Enter an amount, like 12.50." Type `12.505`: "Use at most 2 decimals." Type `12.50` and save: "$12.50 per box".
3. **The currency:** choose Canadian dollar (CAD) and Save. The item reads "CA$12.50 per box": the same number.
4. **The employee:** the item page has no Unit cost row. Add item (and Edit, if it's on) has no Unit cost field. Duplicate of the costed item has no cost.
5. **Live, both ways:** with the employee's item page open, the manager turns **See item costs** on and saves. "CA$12.50 per box" appears without a reload. Turned off again, it goes.
6. **Duplicate as the manager:** the copy's form shows 12.50; Add item saves it with the cost.
7. **Clear it:** Edit, empty Unit cost, save: the row reads "—" again.
8. **Activity:** "added a unit cost to …", "changed the currency from USD to CAD", "let employees see item costs", "stopped employees seeing item costs", "removed the unit cost of …": never an amount.
9. **Never in the Items list.** **Dark mode**, no sideways scrolling at 390 px; VoiceOver/TalkBack reads "Unit cost" and its currency.

### 54.5 Then tell me

The items check's thirty lines, the functions list, and anything from 54.4 that looked wrong. Put the currency back to USD and "See item costs" off if you changed them.

## 55. Import, slice 3: upload and parse on the server (D-143)

Rules, config, functions, the bucket lifecycle, the web, then the check. **No index change** (`firestore.indexes.json` is unchanged) and **no screen yet** (slice 6): until then only the cloud check reaches the three new callables, in its own throwaway company. Run from the repo root after the commit is pushed, in an **interactive terminal**; credentials as in §11 step 1. Do the steps **in this order**.

### 55.1 Storage rules

```bash
pnpm exec firebase deploy --project pilotbin-dev --only storage --dry-run
pnpm exec firebase deploy --project pilotbin-dev --only storage
```
- **What changes:** one new `create` rule, for `importFiles/{cid}/{jobId}/source`: an active **manager**, with the intent at `companies/{cid}/uploadIntents/{jobId}` of kind `import_source`, made for that user, unused, unexpired, the size within its `maxBytes` and the content type equal to its own. Two Firestore reads, as for photos. No read, update, delete or list of `importFiles/` for anyone. The photo rules are unchanged (they now also check the intent's kind is `item_photo`, which every photo intent already is).
- **No cross-service prompt is expected:** Storage's rules already read Firestore (§15.1). If it asks again, answer **yes** and tell me.
- **Proof it went out:** the deploy prints `released rules firebase/storage.rules to firebase.storage`. Then read the live rules and look for the new path:
  ```bash
  TOKEN=$(gcloud auth print-access-token)
  RULESET=$(curl -s -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: pilotbin-dev" \
    "https://firebaserules.googleapis.com/v1/projects/pilotbin-dev/releases/firebase.storage/pilotbin-dev.firebasestorage.app" \
    | sed -n 's/.*"rulesetName": "\(.*\)".*/\1/p')
  curl -s -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: pilotbin-dev" \
    "https://firebaserules.googleapis.com/v1/$RULESET" | grep -o 'importFiles' | sort -u
  ```
  It must print `importFiles`. In the console: Storage → **Rules** shows `match /importFiles/{cid}/{jobId}/{file}` and today's publish time.

### 55.2 Firestore rules

```bash
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules --dry-run
pnpm exec firebase deploy --project pilotbin-dev --only firestore:rules
```
- **What changes:** three new read rules, for active managers only: `importJobs/{jobId}`, `importJobs/{jobId}/rows/{docId}` and `importTemplates/{templateId}`. No client writes; `meta/importLock` stays unreadable (only `meta/usage` is); collection-group reads stay denied.
- **Proof it went out:** the deploy prints `released rules firebase/firestore.rules to cloud.firestore`. Then read the live rules and look for the new path:
  ```bash
  TOKEN=$(gcloud auth print-access-token)
  RULESET=$(curl -s -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: pilotbin-dev" \
    "https://firebaserules.googleapis.com/v1/projects/pilotbin-dev/releases/cloud.firestore" \
    | sed -n 's/.*"rulesetName": "\(.*\)".*/\1/p')
  curl -s -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: pilotbin-dev" \
    "https://firebaserules.googleapis.com/v1/$RULESET" | grep -oE 'importJobs|importTemplates|rows/' | sort -u
  ```
  It must print `importJobs`, `importTemplates` and `rows/`. In the console: Firestore → **Rules** shows `match /importJobs/{jobId}` (with `match /rows/{docId}` inside) and `match /importTemplates/{templateId}`, published today.

### 55.3 Config: the import rate limits (dry run, then apply)

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
- **Expected:** the right side is the left side plus four keys: `createImportJobPerHourPerUser` 10, `runPreviewPerHourPerUser` 30, `commitImportPerHourPerUser` 5 and `downloadImportReportPerHourPerUser` 30. Every other key is equal on both sides (the eleven from §44.1).
- **Then apply it:**
  ```bash
  node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
  node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
  ```
  The second dry run must show both sides equal.
- **If anything other than the four new keys differs,** stop and tell me: `--set` replaces the whole map.

### 55.4 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New:** `createImportJob`, `startParse` (1 GiB, 120 s) and `cancelImport`. Every function is redeployed.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **List them:** `pnpm exec firebase functions:list --project pilotbin-dev`: **45 functions**, all in `northamerica-northeast2` (43 callables, `sweepTrials` and `integrityCheck`); `startParse` shows 1 GiB.
- **Proof it went out:**
  ```bash
  pnpm exec firebase functions:list --project pilotbin-dev | grep -E 'createImportJob|startParse|cancelImport'
  ```
  It must print exactly three lines, with `startParse` at 1024 MB.

### 55.5 The bucket lifecycle: `staging/` and `importFiles/` together

Setting a lifecycle **replaces all of the bucket's rules**, so the file holds both: `staging/` after 1 day (as today, §15.4) and `importFiles/` after 30 days.

1. **Read the current rules first:**
   ```bash
   gcloud storage buckets describe gs://pilotbin-dev.firebasestorage.app --format="json(lifecycle_config)"
   ```
   Expect exactly §15.4's one rule (`Delete`, `age: 1`, `matchesPrefix: ["staging/"]`). If it shows anything else, stop and tell me.
2. **Set both in one file:**
   ```bash
   printf '%s' '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["staging/"]}},{"action":{"type":"Delete"},"condition":{"age":30,"matchesPrefix":["importFiles/"]}}]}' > /tmp/pilotbin-lifecycle.json
   gcloud storage buckets update gs://pilotbin-dev.firebasestorage.app --lifecycle-file=/tmp/pilotbin-lifecycle.json
   ```
3. **Read them back:**
   ```bash
   gcloud storage buckets describe gs://pilotbin-dev.firebasestorage.app --format="json(lifecycle_config)"
   ```
   It must show **both** rules: `age: 1` with `staging/`, and `age: 30` with `importFiles/`. The console (Cloud Storage → the bucket → **Lifecycle**) lists two "Delete object" rules.

### 55.6 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3). Nothing on the screens changes yet; the restart only keeps it on the same commit as the functions.

### 55.7 The imports check: `cloud-check-imports`

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-imports.mjs --project pilotbin-dev
```
- **Setup:** two throwaway accounts (`cloud-check-<random>-imports-manager` and `-employee@example.com`, the employee joining by invite) and one company.
- **It prints seven lines:**
  1. setup;
  2. a manager uploads a small xlsx with the job's intent; `startParse` lists its one sheet (`Inks`, header row 1) and uses up the intent (a second upload to the path is refused);
  3. the employee is refused by `createImportJob` (`PERMISSION_DENIED`) and by Storage on a manager's open job's path;
  4. a second job while one is open is refused with `IMPORT_IN_PROGRESS`, naming the open job;
  5. cancel deletes the source and frees the lock (a new job can start);
  6. a zip bomb (a few kilobytes that inflate to 20 MB) is refused: the job `failed` with `IMPORT_FILE_UNSAFE`, its file deleted, the lock freed;
  7. cleanup: the company, its Storage and import files, and both accounts deleted, even when a line fails.
- **How long:** about one to two minutes. It refuses any project but `pilotbin-dev`, a bucket other than its default, emulator variables, a key file and a non-interactive terminal, before any request.
- **From slice 4 on (D-144) the same check prints nine lines** (§56.4): built from a tree with slice 4, its two new lines fail until §56.2 is deployed. Rolling out slices 3 and 4 together: do §55.1–§55.6, then §56.1–§56.3, and run the check once, at §56.4.

### 55.8 If the order is wrong

- **Functions before the Firestore rules (55.4 before 55.2):** nothing breaks on the server, but nobody can read a job: the screens (slice 6) would show nothing, and a manager reading `importJobs` directly is refused by the default deny. The check doesn't read jobs as a client, so it passes; deploy the rules.
- **Functions before the Storage rule (55.4 before 55.1):** `createImportJob` works, but every upload is refused by the old rules (403), so `startParse` refuses with `INVALID_INPUT` until the intent expires, and then fails the job with `UPLOAD_EXPIRED`. The check's line 2 fails with `httpStatus:403`. Deploy the Storage rules; nothing needs cleaning (the failed job freed its lock).
- **Functions before the config (55.4 before 55.3):** `createImportJob` refuses every call with `INTERNAL` (it fails closed without `createImportJobPerHourPerUser`); nothing is written. The check's line 2 fails with `INTERNAL`. Apply 55.3.
- **The lifecycle with only one rule (55.5 done as §15.4, or with only `importFiles/`):** the other prefix stops ageing out. Nothing fails today; files just stay. Set both again and read them back.
- **The rules after functions are rolled back:** harmless. The rules only allow reads of documents and an upload that the old functions never make an intent for.

### 55.9 Then tell me

The check's seven lines, the functions list (45, `startParse` at 1 GiB), the lifecycle read-back (both rules), and the seed dry run before and after.

## 56. Import, slice 4: the preview and saved mappings on the server (D-144)

**Functions only:** no rules, index or config change (`git diff --stat 7be8b7d -- firebase/ firestore.indexes.json scripts/seed/` is empty). Slice 3's rules already let managers read the row documents and templates, and `runPreviewPerHourPerUser` and `downloadImportReportPerHourPerUser` were seeded in §55.3. No screen yet (slice 6): until then only the cloud check reaches the four new callables. **§55 must be done first.** Run from the repo root after the commit is pushed, in an interactive terminal; credentials as in §11 step 1.

### 56.1 Confirm the config (dry run only)

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
- **Expected:** both sides equal, with `runPreviewPerHourPerUser` 30 and `downloadImportReportPerHourPerUser` 30 among the fifteen keys. **This is the proof §55.3 went out.** If they're missing, do §55.3's apply; until then `runPreview` and `downloadImportReport` refuse with `INTERNAL`.

### 56.2 Functions

```bash
pnpm build:functions
pnpm exec firebase deploy --project pilotbin-dev --only functions
```
- **New:** `runPreview` (1 GiB, 120 s), `downloadImportReport`, `saveImportTemplate` and `deleteImportTemplate`. Every function is redeployed.
- **Deletion prompt:** answer **No**, and tell me what it lists.
- **Proof it went out:**
  ```bash
  pnpm exec firebase functions:list --project pilotbin-dev | grep -E 'runPreview|downloadImportReport|saveImportTemplate|deleteImportTemplate'
  pnpm exec firebase functions:list --project pilotbin-dev | grep -c northamerica-northeast2
  ```
  The first must print exactly four lines, with `runPreview` at 1024 MB; the second **49** (47 callables, `sweepTrials` and `integrityCheck`).

### 56.3 The web app

Restart `pnpm dev:web:cloud` on the new tree (§3). Nothing on the screens changes yet.

### 56.4 The imports check: `cloud-check-imports`

`pnpm --filter @pilotbin/functions build:operator`, then, with `apps/web/.env.cloud.local` sourced and `APP_CHECK_DEBUG_TOKEN` set (§9):

```bash
node scripts/operator/dist/cloud-check-imports.mjs --project pilotbin-dev
```
It now prints **nine** lines: §55.7's seven, with two new ones after line 2:
- **Line 3 (preview):** `runPreview` on the parsed workbook: `preview_ready` with two New rows and no problems; the manager reads `rows/create_0001` through the rules (Firestore REST, with App Check); the company still has no items.
- **Line 4 (mappings):** the manager saves a mapping, lists it through the rules (exactly that one), the employee's list is refused (403), and deleting it leaves none.

What a `FAIL` most likely means:
- line 3 `INTERNAL`: §55.3's keys aren't there (56.1); line 3 or 4 `PERMISSION_DENIED` or a 404 from the callable: the functions aren't slice 4's (56.2);
- line 3 `httpStatus:403`: the Firestore rules aren't slice 3's (§55.2);
- line 3 `not-previewed`: tell me the line as printed.

### 56.5 If the order is wrong

- **The check before 56.2:** lines 3 and 4 fail (the callables don't exist yet); the rest pass. Deploy and run it again.
- **56.2 before §55:** `runPreview` refuses every job (there are none: `createImportJob` doesn't exist or uploads are refused), and the templates' list is denied by the old rules. Roll out §55 first.
- **Rolling back to slice 3's functions:** harmless. Row documents and templates already written stay readable by managers and are replaced or ignored.

### 56.6 Then tell me

The check's nine lines, the two `functions:list` outputs, and the config dry run.

## 57. Bug batch 1: no Decimals, no "No SKU" (D-146)

The web app only. **No functions, rules, index, config or data change** (`git diff --stat main -- functions/ firebase/ packages/` is empty).

### 57.1 Roll out

- **pilotbin-dev:** restart `pnpm dev:web:cloud` on the new tree (§3).
- **Production (Firebase Hosting):** [RELEASE_RUNBOOK](RELEASE_RUNBOOK.md) §2, after staging (§1, since D-149) (since D-147: `node scripts/build-web.mjs --project pilotbin-prod`, then deploy with `--project pilotbin-prod`; no hand-exported values).
- **Rolling back:** RELEASE_RUNBOOK §3 (Hosting → release history → Rollback, then the live check). Nothing stored changes either way.

### 57.2 Check it on a phone (390 px), then on desktop

1. **Items list:** an item with a SKU shows "Category · SKU" under its name; one without a SKU shows only its category; one with neither has no line under the name. "No SKU" appears nowhere, in search results too. On desktop the line shows only the SKU (the category has its column).
2. **Edit (a manager):** no Decimals field. Change the unit of an item with stock: the confirmation still asks "Change the unit to “…”? … Quantities won't be converted". After saving, a quantity shows at the new unit's decimals.
3. **Edit (an employee):** unchanged: the unit as text, "Only managers change the unit."
4. **Unit → Other…:** the dialog asks for **Decimal places**, with "0 for whole pieces, 2 for litres or metres." under it.
5. **Duplicate** an item in litres: no Decimals field; the saved copy's quantities take litre's decimals (2), whatever the original's.
6. **Add item:** unchanged (no Decimals since D-119).
7. **Dark mode,** no sideways scrolling at 390 px; VoiceOver/TalkBack reads the row's name and its line, and the dialog's "Decimal places" with its hint.

### 57.3 Then tell me

What each step showed, and anything that looks off.

## 58. Bug batch 2: no "N things need you" on the dashboard (D-148)

The web app only. **No functions, rules, index, config or data change** (`git diff --stat main -- functions/ firebase/ packages/` is empty).

### 58.1 Roll out

- **pilotbin-dev:** restart `pnpm dev:web:cloud` on the new tree (§3).
- **Staging, then production (Firebase Hosting):** [RELEASE_RUNBOOK](RELEASE_RUNBOOK.md) §1 (`--project pilotbin-dev`, `https://staging.pilotbin.com`, with §58.2 on staging), then §2 (`--project pilotbin-prod`), every step with its proof line: the live site before (`--live-only`), `node scripts/build-web.mjs --project <id>`, the same config as the live site (`--live`), `pnpm exec firebase deploy --only hosting --project <id>`, the live site after, then the phone check.
- **Rolling back:** RELEASE_RUNBOOK §3. Nothing stored changes either way.

### 58.2 Check it on a phone (390 px), then on desktop

1. **Dashboard, light mode:** the dark card shows the Today pill and "Stock", then a thin line and the three counts. No "… things need you", "1 thing needs you" or "All caught up" anywhere, and no empty band where it was.
2. **Loading** (a slow connection; Chrome DevTools → Network → Slow 4G works): the card shows its three count placeholders only; there is no "Checking what needs you…".
3. **To do** beside (desktop) or under (phone) the card: its rows as before; in a company with nothing to do, "Nothing needs you right now."
4. **Desktop (1280 px) with several To do rows:** the card keeps its own height at the top of its column; the counts sit just under the heading row, not at the bottom of a tall dark block.
5. **Dark mode** (both widths), no sideways scrolling at 390 px; VoiceOver/TalkBack reads the region as "Stock" and each count as "12 Active items".

### 58.3 Then tell me

What each step showed, and anything that looks off.

## 59. Bug batch 3 (part 1): "Stock count request" (D-150)

The web app only. **No functions, rules, index, config or data change.**

### 59.1 Roll out

- **Staging, then production:** [RELEASE_RUNBOOK](RELEASE_RUNBOOK.md) §1 (`--project pilotbin-dev`, `https://staging.pilotbin.com`, with §59.2 on staging), then §2 (`--project pilotbin-prod`), every step with its proof line.
- **Rolling back:** RELEASE_RUNBOOK §3. Nothing stored changes either way.

### 59.2 Check it on a phone (390 px), then on desktop

1. **Items, as a manager:** an active item's "⋯": **Stock count request**, Report low stock, Duplicate, Archive item (Delete item before D-154), each on one line; the menu stays on screen.
2. **Choose it:** the sheet's title is "Stock count request for “<item>”". Send to one person: "Stock count request sent to 1 person for 1 item."
3. **The same item again:** "Nothing to send: every item here is already in an open stock count request."
4. **An item's page (manager):** the header has Edit, **Stock count request** (an icon on the phone, labelled on desktop, on one line) and "⋯".
5. **Catalog → a category's "⋯":** Stock count request, then Archive.
6. **Activity → Requests** in a company with none: "No requests yet. Send a stock count request from a category, a location or an item."
7. **Off, with why:** an archived item's "⋯" (and a read-only company's): Stock count request, greyed, with its reason wrapped under it, the menu no wider than the label.
8. **Restock** (Items → Restock, and an item's Restock panel): no "Stock count request" anywhere.
9. **Dark mode** (both widths), no sideways scrolling; VoiceOver/TalkBack reads the page's button as "Stock count request".

### 59.3 Then tell me

What each step showed, and anything that looks off.

## 60. Bug batch 4: "New supplier…" and "New location…" on the item form (D-152)

The web app only. **No functions, rules, index, config or data change** (the existing `createReferenceEntry`, managers only for suppliers and locations).

### 60.1 Roll out

- **Staging, then production:** [RELEASE_RUNBOOK](RELEASE_RUNBOOK.md) §1 (`--project pilotbin-dev`, `https://staging.pilotbin.com`, with §60.2 on staging), then §2 (`--project pilotbin-prod`), every step with its proof line.
- **Rolling back:** RELEASE_RUNBOOK §3. Suppliers and locations made meanwhile stay (they are ordinary Catalog entries).

### 60.2 Check it on a phone (390 px), then on desktop

1. **Add item, as a manager:** "Where it belongs": Supplier ends with **New supplier…**, Location with **New location…**, Category still with New category….
2. **New supplier…:** the Catalog's "Add a supplier" dialog (Name, Contact name, Email, Phone, Notes). **Cancel:** the dropdown shows what it showed before, and the dropdown has focus. Again, fill Name and Email, **Add supplier:** the dialog closes, the supplier is selected, and everything already typed on the form is still there.
3. **A taken name** (an existing supplier's name in other capitals, then an archived one's): the dialog stays open with "There's already a supplier called …" or "An archived supplier already uses the name …".
4. **New location…:** "Add a location" (Name, Notes); save: selected.
5. **Edit and Duplicate** an item: the same two options, working the same.
6. **As an employee:** no "New supplier…" or "New location…" (New category… still there).
7. **Catalog:** unchanged; the new supplier and location are listed there.
8. **Dark mode** (both widths), no sideways scrolling; with VoiceOver/TalkBack the dialog's title and fields are read, and closing returns to the dropdown.

### 60.3 Then tell me

What each step showed, and anything that looks off.

## 61. Bug batch 5: "Archive item" (D-154)

The web app only. **No functions, rules, index, config or data change.**

### 61.1 Roll out

- **Staging, then production:** [RELEASE_RUNBOOK](RELEASE_RUNBOOK.md) §1 (`--project pilotbin-dev`, `https://staging.pilotbin.com`, with §61.2 on staging), then §2 (`--project pilotbin-prod`), every step with its proof line.
- **Rolling back:** RELEASE_RUNBOOK §3. Nothing stored changes either way.

### 61.2 Check it on a phone (390 px), then on desktop

1. **Items, as a manager:** an active item's "⋯" ends with **Archive item** (red), on one line. No "Delete" anywhere in the menu.
2. **Choose it:** "Archive “<name>”?", "Archiving hides the item from your lists and keeps all its history. Its SKU stays reserved. A manager can restore it from Archived.", **Archive item** and Cancel. Cancel: focus back on "⋯".
3. **Archive it:** "Archived “<name>”. Its history is kept, and a manager can restore it from Archived."; the item is under Archived, with Restore.
4. **An item's page:** its "⋯" has **Archive item**, with the same dialog and message; on an item on order it is off, with why.
5. **A reported item:** the dialog adds "Its low-stock report will be cancelled."
6. **Read-only company:** Archive item greyed, "… archiving items is turned off."
7. **Activity:** "archived the item “<name>”", as before. **Dark mode**, both widths.

### 61.3 Then tell me

What each step showed, and anything that looks off.

## 62. Import, slice 5: the commit through Cloud Tasks (D-153)

Server only (the screens are slice 6). **No rules, index or config change:** `commitImportPerHourPerUser` (5) was seeded in §55.3, and resume shares it. **New:** the Cloud Tasks API, the `importChunk` queue, and three functions (`commitImport`, `resumeImport`, `importChunk`): **52 functions** after the deploy (49 before; **54** since D-160 added the site forms' two).

Do these in order. Each step ends with what it must print; if it prints anything else, stop and tell me.

### 62.1 The Cloud Tasks API

```bash
gcloud services enable cloudtasks.googleapis.com --project pilotbin-dev
gcloud services list --enabled --project pilotbin-dev --filter=name:cloudtasks --format='value(config.name)'
```
**Proof:** `cloudtasks.googleapis.com`.

### 62.2 The rate limit is there

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
**Proof:** both sides equal, with `commitImportPerHourPerUser: 5` on both. (Without it, `commitImport` and `resumeImport` refuse with `INTERNAL`: they fail closed.)

### 62.3 Deploy every function

All of them, not only the three new ones: the import job document gains fields (the commit's), and every import function reads it with the strict schema, so an older `runPreview` or `cancelImport` would refuse a committing job.

```bash
pnpm exec firebase deploy --only functions --project pilotbin-dev
```
**Proof:** `✔  Deploy complete!`. The deploy creates the `importChunk` queue.

### 62.4 The new functions are there

```bash
pnpm exec firebase functions:list --project pilotbin-dev
```
**Proof:** 52 rows (**54** since D-160), among them `commitImport` and `resumeImport` (callable) and `importChunk` (task queue), all in `northamerica-northeast2`.

### 62.5 Who may call them

RELEASE_RUNBOOK §4's loop, with `--project pilotbin-dev` in both commands. **Proof:** exactly

```
PRIVATE: importchunk
PRIVATE: integritycheck
PRIVATE: sweeptrials
```

So `commitimport` and `resumeimport` allow `allUsers` (as every callable; App Check and the callable wrapper protect them), and `importchunk` does **not**. To see it directly:

```bash
for s in commitimport resumeimport importchunk; do
  echo "$s: $(gcloud run services get-iam-policy $s --project pilotbin-dev --region northamerica-northeast2 \
    --flatten=bindings --filter='bindings.role=roles/run.invoker' --format='value(bindings.members)')"
done
```
**Proof:** `commitimport` and `resumeimport` list `allUsers`; `importchunk` lists only a service account, never `allUsers`. On dev that is `serviceAccount:585833052930-compute@developer.gserviceaccount.com`, and it survives full functions redeploys. If `importchunk` prints an empty value (with `WARNING: The following filter keys were not present in any resource : bindings.role`), it has **no binding: grant it**. That is what `pilotbin-prod`'s first deploy left (RELEASE_RUNBOOK §8.2 step 3).

### 62.6 The queue and its settings

```bash
gcloud tasks queues list --location northamerica-northeast2 --project pilotbin-dev
```
**Proof:** one queue for `importChunk` (its name contains `importchunk`). Then `gcloud tasks queues describe <that name> --location northamerica-northeast2 --project pilotbin-dev` shows `maxConcurrentDispatches: 10`, `maxDispatchesPerSecond: 5.0` and `maxAttempts: 5` (minimum backoff 10 s, maximum 300 s).

### 62.7 The functions' service account

The functions run as the default compute service account, `<project number>-compute@developer.gserviceaccount.com` (585833052930 on dev), unless the console says otherwise (Cloud Run → `importchunk` → Security). It needs:
- **Cloud Tasks Enqueuer** (`roles/cloudtasks.enqueuer`) on the project: `commitImport`, `resumeImport` and each task enqueue the next task.
- **Service Account User** (`roles/iam.serviceAccountUser`) on itself: Cloud Tasks calls `importChunk` with an OIDC token for this account.
- **Cloud Run Invoker** (`roles/run.invoker`) on `importchunk` only (§62.5 shows it), never `allUsers`. Check it, don't assume it: in `pilotbin-prod` the deploy left `importchunk` with no invoker binding at all, and it had to be granted (RELEASE_RUNBOOK §8.2 step 3, §8.6).
- Firestore and Storage access, as every function already has (Editor on dev, or Datastore User and Storage Object Admin).

```bash
SA=585833052930-compute@developer.gserviceaccount.com
gcloud projects get-iam-policy pilotbin-dev --flatten=bindings \
  --filter="bindings.members:serviceAccount:$SA" --format='value(bindings.role)'
gcloud iam service-accounts get-iam-policy $SA --project pilotbin-dev \
  --flatten=bindings --format='value(bindings.role)'
```
**Proof:** the first lists `roles/cloudtasks.enqueuer` (or `roles/editor`, which includes it); the second lists `roles/iam.serviceAccountUser` (or the project's `roles/editor` covers it). If either is missing, tell me before granting anything. In production don't count on `roles/editor`: RELEASE_RUNBOOK §8.2 grants both by name.

### 62.8 The cloud check

```bash
pnpm --filter @pilotbin/functions build:operator
node scripts/operator/dist/cloud-check-imports.mjs --project pilotbin-dev
```
(With `apps/web/.env.cloud.local` sourced and a registered App Check debug token, as §55; delete the token afterwards, D-149.) **Proof:** every line `PASS`, now ten: the eight from §55–§56, then `a manager commits a previewed file through Cloud Tasks: …`, then `cleanup: …`. The new check makes two items, previews a file that adds one and updates both, changes one item's stock after the preview, commits, and checks: the job `completed_with_errors` with 2 applied and 1 changed meanwhile; CC-A at 9, CC-B at 6 (5 + 1, never the file's 7), the new item at 4; the two import movements and two `item.imported` entries, none for CC-B; the `import.completed` event; the manager reading the results through the rules; the lock freed. Cleanup deletes it all.

### 62.9 If the order is wrong

- **Functions before the API (§62.1):** the deploy can't create `importChunk`'s queue and fails for it. A `commitImport` that runs meanwhile can't enqueue, so the job **pauses** (`retries`): nothing is written, and Resume works once the API is on and the functions are deployed.
- **Without Cloud Tasks Enqueuer (§62.7):** the same pause; grant it, then Resume.
- **Only the three new functions deployed (§62.3):** the older import functions refuse jobs with the new fields (`INTERNAL`); deploy all of them.
- **`importchunk` public (§62.5 shows it missing from the PRIVATE lines):** stop and tell me; redeploy it from this commit (`--only functions:importChunk`), which has no `invoker`.

### 62.10 Rolling back

Let no commit be running (cancel it, §7 of the note: it stops before its next document and keeps what is written), then deploy the previous commit's functions. Jobs already committed keep their items, movements and audit entries; a job left `committing` or `paused` by the rollback stays that way until this slice is deployed again.

### 62.11 Then tell me

Each step's output, the cloud check's lines, and how long the check's commit took (the line's time).

## 63. Import, slice 6: the screens, and the commit's result (D-159)

**Web:** Items → Import, Past imports, the steps from File to Preview (6a), and the confirm sheet, progress, Stop and Resume, and the result (6b). **Functions:** the end of a commit writes `result` on the job; `downloadImportReport` serves the final report after a clean preview (it refused it before); a resume is audited (`import.resumed`). The preview's duplicate problem names what is duplicated (6a, shared). **No rules, index, config or IAM change; no new function: still 52 (54 since D-160).**

Do these in order. Each step ends with what it must print; if it prints anything else, stop and tell me.

### 63.1 Deploy every function

All of them: the import job document gains `result`, and every import function reads the job with the strict schema, so an older one would refuse a finished job.

```bash
pnpm exec firebase deploy --only functions --project pilotbin-dev
```
**Proof:** `✔  Deploy complete!`.

### 63.2 Still 54 functions

```bash
pnpm exec firebase functions:list --project pilotbin-dev
```
**Proof:** 54 rows (52 before D-160 added `joinWaitlist` and `sendContactMessage`).

### 63.3 The cloud check

```bash
pnpm --filter @pilotbin/functions build:operator
node scripts/operator/dist/cloud-check-imports.mjs --project pilotbin-dev
```
(With `apps/web/.env.cloud.local` sourced and a registered App Check debug token, as §55; delete the token afterwards, D-149.) **Proof:** every line `PASS`, **twelve since D-166** (ten before). The commit line now also checks the result on the import (1 new, 1 updated, 1 changed meanwhile, that row listed), the final report's row count (1), and that the manager downloads the report: its preview had no problems, which is the case the old download refused. Then two lines from D-166, before cleanup, the owner's staging case: `add: new items in two units start at the file quantity …` (a file of 40 `box` and 6.5 `kg` new, CC-BASE 3 + 5 = 8, a `pcs` row not imported; the job `completed_with_errors` with 3 applied; the three import movements, none for `pcs`) and `ignore: new items in two units start at 0 …` (both new items at 0, with their movements; the job `completed`). Each frees the lock. Against functions older than D-166 both fail with `not-committed`: every task fails, and the check cancels the paused job so the next line can run. `not-previewed` means the preview's counts were not the expected ones (new, updated, problem), usually a unit the check's company doesn't have: it takes the project's `defaultUnits`, so the files use only `box` and `kg`, which both the current list and the one before D-070 have (the first run on dev, with `litre`, failed both lines this way).

### 63.4 The web app on staging

Right after §63.1, so the screens and the functions match: RELEASE_RUNBOOK §1 (staging, `pilotbin-dev`), from this commit. **Proof:** as §1 says.

### 63.5 By hand, on your phone (staging)

As a manager of a test company:
1. **Items:** Restock, Import and the + button fit the header (it may wrap; you said you'd check).
2. **Import → Import items:** choose a small `.csv` (a few rows, one SKU twice). Columns shows the suggestions; Options has no quantity mode chosen and Run preview off until you choose one.
3. **Preview:** the duplicate says "Same SKU (…) as row …. Neither row will be imported."; an update says "(empty) →" for a field that was blank.
4. **Import…:** the sheet's summary, then Import. The progress, then the result, with the counts.
5. **Activity:** "started an import: …" and "finished an import: …" with **View import**; the item's History says "… by import".
6. **Past imports:** the import with its counts.

### 63.6 If the order is wrong

- **The web before the functions (§63.4 before §63.1):** an import finished by the old functions has no `result`; its result screen shows the progress counts instead, and nothing else changes. Deploy the functions.
- **The functions before the web:** the 6a-or-older web app reads a finished job with the old strict schema and says the import doesn't exist. Deploy the web app.

### 63.7 Rolling back

Let no commit be running, then deploy the previous commit's functions and web app together (RELEASE_RUNBOOK §3). Imports finished by this slice keep their `result`, which the old strict schema doesn't know: after the rollback, their page and their report download refuse (`INTERNAL`) until this slice is deployed again. Imports not yet committed, and the items, movements and audit entries already written, are unaffected.

### 63.8 Then tell me

Each step's output, the cloud check's lines, and what you saw on your phone.

## 64. Excel export: items and stock history (D-173)

**Functions and web; config: one rate limit. No rules, index, Storage, lifecycle, IAM or Cloud Tasks change. One new callable: 54 → 55.**

Do these in order. Each step ends with what it must print; if it prints anything else, stop and tell me.

### 64.1 The rate limit (before the functions)

`exportData` refuses (INTERNAL) until `rateLimits.exportsPerHourPerUser` is set.

```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
**Proof:** one line, `would set platformConfig/global.rateLimits: <now> → <seed>`, whose only difference is `exportsPerHourPerUser: 10` on the right. Any other difference: stop (RELEASE_RUNBOOK §7.0 step 3's rule). Then:
```bash
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
```
**Proof:** the second dry run shows both sides equal.

### 64.2 Deploy every function

```bash
pnpm exec firebase deploy --only functions --project pilotbin-dev
```
Answer **No** to any prompt to delete functions. **Proof:** `✔  Deploy complete!`.

### 64.3 Fifty-five, and still three private

```bash
pnpm exec firebase functions:list --project pilotbin-dev | grep -c northamerica-northeast2
```
**Proof:** `55`. Then RELEASE_RUNBOOK §4's loop with `--project pilotbin-dev`: exactly `PRIVATE: importchunk`, `PRIVATE: integritycheck`, `PRIVATE: sweeptrials`. Then §8.6's invokers loop (with `pilotbin-dev`): `importchunk` lists the compute service account, never `allUsers`.

### 64.4 The cloud check

```bash
pnpm --filter @pilotbin/functions build:operator
node scripts/operator/dist/cloud-check-exports.mjs --project pilotbin-dev
```
(With `apps/web/.env.cloud.local` sourced and a registered App Check debug token, as §55; delete the token afterwards, D-149.) **Proof:** six `PASS` lines: setup; the manager's file read back with one `export.created`; the history sheet with the note; the employee refused; **the largest answer** (6,500 items with long descriptions: a file of about 9.5 MB, 12.7 MB in base64, back whole: this is the callable's real response size on `pilotbin-dev`); cleanup. The last check writes 6,500 items into its own throwaway company and deletes them with it.

### 64.5 The web app on staging

Right after §64.2: RELEASE_RUNBOOK §1 (staging, `pilotbin-dev`), from this commit. **Proof:** as §1 says.

### 64.6 By hand, on your phone (staging)

As a manager of a test company:
1. **Items:** **Export** in the header, next to Import. It opens "Export to Excel": Current items (chosen), Current items and stock history, Include archived items (off), "Unit costs are included."
2. **Current items → Export:** "Preparing your file…", then the phone saves `Pilotbin-<company>-<date>.xlsx` and the page says "Saved …". Open it (Excel, Numbers or Google Sheets): one sheet, Items, a frozen header, the costs in the company's currency.
3. **With history, Last 12 months:** a second sheet, Stock history, with dates in the company's time and the notes.
4. **Activity:** "exported N items to Excel", tagged Export.
5. **As an employee:** no Export on Items.

### 64.7 If the order is wrong

- **The web before the functions:** pressing Export fails ("That didn't work…"), nothing else changes. Deploy the functions.
- **The functions before the rate limit:** every export fails (INTERNAL). Do §64.1.

### 64.8 Rolling back

The web app first (RELEASE_RUNBOOK §3.1), then the functions from the previous commit (54 again; answer **Yes** only to deleting `exportData`). Nothing is stored, so there is nothing to clean up; the audit entries stay. The rate-limit key is harmless.

### 64.9 Then tell me

Each step's output, the cloud check's six lines, and what you saw on your phone.

## 65. Deletion tools, slice 2: `delete-company` dry run and `--verify` (D-177)

Read-only: neither mode writes anything. (`--apply` is slice 3, §66.) `pilotbin-dev` only;
production is added in slice 6. Your own Application Default Credentials, never a key file.

1. **[P]** `gcloud auth application-default login` (if needed), then:
   ```bash
   pnpm delete-company --project pilotbin-dev --company <32-hex company ID> --reason test_data
   ```
   **Proof:** `Running as <your email>`; then counts only: members by role and status, open work,
   documents per purge phase (nested ones as `+ N rows` and so on), files and bytes under the three
   Storage prefixes, a total, and `Dry run: nothing was deleted.` No name, email, note or company
   name is printed.
2. **The bucket:** read from `firebase/web-apps.json` (`pilotbin-dev.firebasestorage.app`); a
   `--bucket` that differs is refused.
3. **Optional, the requester check (Q6):** add `--requester <email>`; it prints only whether that
   address is an active manager of the company.
4. **Verify:** `pnpm delete-company --project pilotbin-dev --company <id> --verify`. On a live company
   it prints `Not clean:` and exits 1 (expected until slice 3 deletes anything). It scans every user
   for a leftover membership (one read per user, Q14).

## 66. Deletion tools, slice 3: `delete-company --apply`, and `cloud-check-deletion` (D-177)

Not run yet: written for the owner to run on `pilotbin-dev`. `pilotbin-prod` is refused before any
network call (slice 6). Nothing is deployed: the tools run on your machine with your own
Application Default Credentials.

**66.1 The cloud check first** (throwaway data only). Since D-178 slice 5 it needs §70's Stripe
test setup (the `starter_monthly` price, `STRIPE_SECRET_KEY` a **test** key) and your account
needs `secretmanager.versions.access` on that secret (Owner has it):
1. **[P]** `gcloud auth application-default login` (if needed), then:
   ```bash
   pnpm --filter @pilotbin/functions build:operator
   node scripts/operator/dist/cloud-check-deletion.mjs --project pilotbin-dev
   ```
2. Type `run` when asked. It creates three accounts
   `cloud-check-<run>-deletion-manager|shared|employee@example.com` and two companies named
   `Cloud check deletion <run> a|b` with new random IDs (checked unused); deletes company A with
   delete-company's own `--apply` and `--verify`; checks B, its files and the accounts are
   untouched; then deletes B's employee with delete-user's own `--apply` and `--verify` (slice 4);
   then cleans up B and the accounts. Company A pays through a Stripe **sandbox** subscription
   (test card `pm_card_visa`); deleting A must cancel it and keep the customer without our
   company ID; the check deletes its own sandbox customer at the end. **Proof:**
   `cloud-check-deletion: 17 of 17 checks passed.` and `Cleaned up run <run>`. A's tombstone and the two operator entries stay (Q15; no personal
   data).
3. If it stops before cleaning up, the line `Run <run>: company A <id>, company B <id>` names what
   it made: delete them with the tool (`--reason test_data`), and the two accounts in the console.

**66.2 Deleting a real company on dev** (on a request):
1. The dry run, with the requester's email for a customer's request (Q6):
   ```bash
   pnpm delete-company --project pilotbin-dev --company <id> --reason user_request --requester <email>
   ```
   **Proof:** `Requester: is an active manager of this company.` and the counts. If an import is
   committing, wait (it must finish or stall for 15 minutes).
2. `--apply`: the same command with `--apply`. Type `delete <first 8 characters of the ID>`.
   **Proof:** `Fenced: …`, one `deleted <phase> <n>` line per phase, `Deleted. Run --verify …`.
   `test_data` and `abuse` need no requester; `owner_request` and `user_request` do.
3. If it stops (`Stopped during phase …`): the company stays blocked for everyone; run the same
   command again (it resumes from that phase, asks to confirm again, writes no second audit entry).
4. `pnpm delete-company --project pilotbin-dev --company <id> --verify`. **Proof:** `Clean: nothing
   of this company is left.`

## 67. Deletion tools, slice 4: `delete-user` (D-177)

Not run yet. `pilotbin-dev` only (`pilotbin-prod` is refused before any network call; slice 6).
Only on a request from the account's own email (Q6). The cloud check (§66) covers it on throwaway
data first.

1. **The dry run:**
   ```bash
   pnpm delete-user --project pilotbin-dev --email <the requester's email> --reason user_request
   ```
   **Proof:** the account (and its sign-in methods), the profile, each membership by company ID and
   role, invites to the email, site entries and the allowlist, as counts. No email or name printed.
2. **If it says "the last manager … with other active members":** stop. The company promotes
   another manager first, from its own members page (Q7). **If it says "the only member":** the
   company is deleted too, only with `--delete-sole-companies` (each company asks its own
   confirmation; a customer's request also checks they manage it).
3. **`--apply`:** the same command with `--apply` (and `--delete-sole-companies` if needed); type
   `delete <first 8 characters of the uid>`. **Proof:** one line per company (`removed` /
   `scrubbed` / `unchanged`), invites scrubbed, site entries deleted, `account: deleted`,
   `Deleted. Run --verify now, and again after HH:MM UTC`.
4. If it stops halfway: run the same command again (each step checks first).
5. **Verify twice:**
   `pnpm delete-user --project pilotbin-dev --uid <uid> --email <email> --verify`, now and again
   an hour later (a sign-in token can stay valid for up to an hour and recreate an empty profile
   until slice 5). **Proof:** `Clean: nothing of this account is left`. A waitlist or contact entry
   without an account is `pnpm site-forms --delete <email>`.

## 68. Deletion tools, slice 5: `ensureProfile` and a deleted account (D-177)

A functions change: `ensureProfile` and `createCompany` check the Auth account exists before they
**create** a profile. Not deployed yet. (Production: RELEASE_RUNBOOK §13.)

1. **[P] The grant first** (once per project). Find the account `ensureprofile` runs as (and
   check `createcompany` names the same one):
   ```bash
   gcloud run services describe ensureprofile --project pilotbin-dev --region northamerica-northeast2 --format='value(spec.template.spec.serviceAccountName)'
   ```
   Nothing printed means the default, `585833052930-compute@developer.gserviceaccount.com`. Then:
   ```bash
   gcloud projects add-iam-policy-binding pilotbin-dev --role=roles/firebaseauth.viewer --member=serviceAccount:<that account> --condition=None
   ```
   **Proof:** `gcloud projects get-iam-policy pilotbin-dev --flatten=bindings --filter='bindings.role=roles/firebaseauth.viewer' --format='value(bindings.members)'` lists it. Without it every
   first sign-in fails (the check can't read Auth).
2. **[R] Deploy** both, as RELEASE_RUNBOOK's functions deploy does, with
   `--only functions:ensureProfile,functions:createCompany --project pilotbin-dev`.
3. **Proof, on staging:** a new account signs up and gets its profile (Firestore console:
   `users/<uid>` exists). Then the cloud check (§66) still passes 14 of 14.
4. For production: RELEASE_RUNBOOK §13.


## 69. QR labels: the print and phone check (D-179)

A web-only change: the label landing page `/i/` and Items → Print labels. No functions, rules,
indexes or config change. Labels made on staging point at `https://staging.pilotbin.com`; labels
made in production point at `https://app.pilotbin.com`, so print a fresh sheet in each.

1. **[R] Release the web app to staging** as RELEASE_RUNBOOK's web steps do.
2. **[P] Set up on staging:** a company with five items (one with a long name, one with accents,
   such as "Crème brûlée ramekins", two with a SKU); an employee in it (a second account); and a
   second company, under a third account, with one item of its own.
3. **[P] A trial print on plain paper:** as the manager, Items → **Print labels** → "All active
   items" → "Sheet: Avery 5160…" → **Make PDF**. Open the PDF and print it with the scale at
   **Actual size / 100%** (never "Fit to page" or "Shrink to fit"; on a Mac: Scale 100%; in
   Chrome's dialog: More settings → Scale → Default or 100). Lay the paper on a real Avery 5160
   sheet and hold both up to a light.
   **Proof:** every code and its text sits inside its label's outline, with white around the
   code on all four sides. If everything is shifted the same way, note by how much (in mm) and
   tell me; if it's scaled, check the scale setting.
4. **[P] The real sheet:** print the same PDF on the Avery 5160 sheet.
   **Proof:** as in step 3, on the sheet itself; peel one label off and its code is whole.
5. **[P] Finishing a part-used sheet:** on that sheet's leftovers (or a fresh one), choose two
   items, set **Start at label** to the first free position (1 is the top left, then across each
   row), and print. **Proof:** the two labels land on the free positions.
6. **[P] Single labels (if you have a label printer):** "Single labels, 2 × 1 in" → Make PDF →
   print at 100% on 2 × 1 in (or 2¼ × 1¼ in) labels. **Proof:** one label per page, centred,
   the code whole.
7. **[P] Scan with phones** (the iPhone Camera app, and an Android phone's Camera or Google
   Lens), from 10 to 30 cm, in normal room light:
   1. **Signed in** as the employee in the phone's browser (Safari or Chrome): scan a label.
      **Proof:** the item opens on its page, its name at the top and **Update** in view without
      scrolling; nothing opens by itself; Update works.
   2. **Signed out:** sign out in that browser, then scan. **Proof:** the sign-in page; after
      signing in, the same item opens (not Home).
   3. **Archived:** as the manager, archive one labelled item, then scan its label as the
      employee. **Proof:** "This label doesn't match an item you can open", with "Signed in as
      <your email>".
   4. **Another company:** sign in as the second company's manager and scan a label of the
      first company. **Proof:** the same screen, word for word, with no company or item name.
   5. **Switch account:** on that screen tap **Switch account**, sign in as the employee.
      **Proof:** the item opens.
   On iPhone, a Pilotbin icon on the home screen has its own sign-in: the Camera app opens Safari,
   so sign in once in Safari.
8. **Production, after the production web release:** repeat steps 3–4 with a few real items, and
   step 7.1 once. **Proof:** the codes open `https://app.pilotbin.com/…`.
9. **[P] The in-app scanner (D-179 §9, slice 4),** on staging, on an iPhone (Safari) and an
   Android phone (Chrome). The release must carry the app's `Permissions-Policy: camera=(self)`
   (`firebase.json`); the marketing site keeps `camera=()`.
   1. As the employee: the bottom bar has **Scan**; tap it. **Proof (D-185):** on a phone the
      camera starts at once (no Start camera button): the browser asks for the camera now; while
      the question is up the page says "Starting the camera…" with **Close**; allow it; the view
      fills the width; point at a label: the item opens on its page, as in step 7.1. On a computer
      the page still has **Start camera**. On iPhone the reader is the built-in
      WebAssembly one (the first scan can take a second while it loads).
   2. **Another company's label** (as the second company's manager): **Proof:** "This item was not
      found in this company." and nothing of the other company.
   3. **A QR that isn't ours** (any product or Wi-Fi QR): **Proof:** "This QR code isn't a
      Pilotbin item label."
   4. **Refused:** deny the camera when asked (or turn it off for the site in the browser's
      settings). **Proof:** the message saying how to allow it again, and **Type the item name
      instead** still searches Items.
   5. Lock the phone while the camera is on, unlock. **Proof:** the camera light went out while
      locked; unlocked, the camera comes back on by itself (D-185). **Close** goes back to the page
      you came from. A refused camera shows **Try again** and **Type the item name instead**.
   6. As a manager on a phone: **Catalog** is now in **More**; on a computer it stays in the
      sidebar.

## 70. Stripe billing in test mode on `pilotbin-dev` (D-178)

Slices 1–3: functions (`stripeWebhook`, `createCheckoutSession`, `createPortalSession`,
`getBillingPlans`), rules, the `billingEvents` TTL, plans and config, the web app and the site's
pricing page. **Test mode only on `pilotbin-dev`:** the code refuses a live key here (live keys
are for `pilotbin-prod` only, D-199; production's steps are RELEASE_RUNBOOK §16). Every Stripe
step is in a Stripe **sandbox**, never live mode.

**In Stripe (sandbox)**

1. **[P] A sandbox:** in the Stripe Dashboard, create a sandbox named `pilotbin-dev` and switch
   to it. Everything below is inside it.
2. **[P] Adaptive Pricing off:** Settings → Payments → Adaptive Pricing → off. (Checkout also
   turns it off per session; this keeps the Dashboard the same.)
3. **[P] One product, six prices:** Product catalogue → **Add product** "Pilotbin". Add six
   **recurring** prices. For each: the **USD** amount first (it's the default currency), then
   **+ Add a price by currency** → **CAD**, the same amount. Set **tax behaviour: exclusive** on
   both currencies (it can't be changed later). Under the price's advanced options, the **lookup
   key** exactly as below:

   | Lookup key | Interval | USD | CAD |
   |---|---|---|---|
   | `starter_monthly` | monthly | 29.00 | 29.00 |
   | `starter_yearly` | yearly | 288.00 | 288.00 |
   | `ultra_monthly` | monthly | 49.00 | 49.00 |
   | `ultra_yearly` | yearly | 492.00 | 492.00 |
   | `premium_monthly` | monthly | 79.00 | 79.00 |
   | `premium_yearly` | yearly | 792.00 | 792.00 |

4. **[P] Customer portal:** Settings → Billing → **Customer portal**:
   - on: payment methods, invoice history, customer information (email, billing address, tax ID);
   - **cancel subscriptions: at the end of the billing period**, with cancellation reasons;
   - **switch plans:** product "Pilotbin", all six prices; prorate upgrades and **invoice
     immediately**; downgrades and shorter intervals **at the end of the billing period**;
   - business information, and the links `https://www.pilotbin.com/terms` and
     `https://www.pilotbin.com/privacy`. Save.
5. **[P] Failed payments:** Settings → Billing → Subscriptions and emails → **Smart Retries**,
   retry for **2 weeks**, then **cancel the subscription**. Customer emails: successful payments,
   failed payments (with the link to update the card), expiring cards.
6. **[P] A restricted key:** Developers → API keys → **Create restricted key**, named
   `pilotbin-dev functions`, with **Write** on Customers, Checkout Sessions and Customer portal,
   and **Read** on Subscriptions and Prices; nothing else. (Subscriptions covers
   `/v1/subscription_schedules` too, which the "Changes to … on …" notice reads, D-196.) Keep the
   page open for step 7.

**In Google Cloud and Firebase (`pilotbin-dev`)**

7. **[P] The key:** `firebase functions:secrets:set STRIPE_SECRET_KEY --project pilotbin-dev`
   and paste the `rk_test_…` key at the prompt (never in chat or a file).
8. **[P] A placeholder signing secret** (the real one exists only once the endpoint does, step
   13): `firebase functions:secrets:set STRIPE_WEBHOOK_SECRET --project pilotbin-dev`, value
   `whsec_placeholder`. Until step 13 the webhook answers 500 and Stripe retries.
9. **[P] Plans and config:**
   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --doc plans/starter --overwrite          # dry run
   node scripts/seed-config.mjs --project pilotbin-dev --doc plans/starter --overwrite --apply
   node scripts/seed-config.mjs --project pilotbin-dev                                          # dry run: creates plans/ultra, plans/premium
   node scripts/seed-config.mjs --project pilotbin-dev --apply
   ```
   Then `billingSessionsPerHourPerUser`: check `platformConfig/global.rateLimits` in the console
   first (`--set rateLimits` replaces the whole map with the seed's values), then
   `node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply`, or add the one
   key (`billingSessionsPerHourPerUser: 10`) in the console. **Proof:** the console shows
   `plans/starter` (200 items, 3 members, active), `plans/ultra` (500, 7), `plans/premium`
   (2,000, 15), and the rate limit.
10. **[R] Deploy** to `pilotbin-dev`: Firestore rules and indexes (the `billingEvents` TTL),
    all functions, and the web app to staging, as RELEASE_RUNBOOK does for each. Then
    RELEASE_RUNBOOK §4's loop: the same three `PRIVATE:` lines, and **`stripewebhook` not among
    them** (it must be public).
11. **[P] The endpoint's address:**
    ```bash
    gcloud run services describe stripewebhook --project pilotbin-dev --region northamerica-northeast2 --format='value(status.url)'
    ```
12. **[P] The webhook in Stripe:** Developers → Webhooks → **Add destination**: that URL, API
    version **`2026-09-30.endive`**, events exactly: `checkout.session.completed`,
    `customer.subscription.created`, `customer.subscription.updated`,
    `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, and (D-196)
    `subscription_schedule.created`, `subscription_schedule.updated`, `subscription_schedule.released`, `subscription_schedule.canceled`, `subscription_schedule.completed`. An endpoint made before D-196: edit it and add the five
    `subscription_schedule.*` events (Developers → Webhooks → the destination → Edit
    destination → events); the URL and signing secret stay, so nothing to redeploy.
13. **[P] The real signing secret:** reveal it, `firebase functions:secrets:set
    STRIPE_WEBHOOK_SECRET --project pilotbin-dev`, paste the `whsec_…` value, then redeploy
    only `stripeWebhook` (`--only functions:stripeWebhook --project pilotbin-dev`), so it reads
    the new version.
14. **[P] Open billing on dev:** in the console, `platformConfig/global` → `featureFlags` → add
    `billingCheckout` (boolean) `true`. Leave `stripeTax` unset (off).

**The test on staging.pilotbin.com** (a test company of your own; card numbers are Stripe's
test cards, any future expiry, any CVC, any postal code)

15. **Subscribe during the trial:** as a manager of a company whose time zone (Settings →
    Company) is Canadian, e.g. America/Toronto: Settings → **Billing and plan**. **Proof:** the
    prices say CAD and there is no currency choice. Choose Ultra, Yearly → **Subscribe** (confirm your sign-in if asked) → on Stripe's page pay
    with `4242 4242 4242 4242`. **Proof:** back on the billing page, "Payment received. Updating
    your plan…" turns into **Ultra · Yearly**, "Renews …" at your trial's end (the rest of the
    trial was kept); Stripe shows the subscription **trialing** in **CAD**; Activity shows "The
    subscription changed".
16. **Manage billing:** opens Stripe's portal. Switch to Starter monthly (a downgrade: it's
    scheduled for the period's end) and back; **check the portal shows CAD prices** (Stripe's
    docs don't say how the portal picks a currency on a plan switch; this checks it).
17. **3D Secure:** a second test company, Subscribe with `4000 0025 0000 3155`, approve the test
    authentication. **Proof:** subscribed as in step 15.
18. **A failed payment:** in that company's portal, change the card to `4000 0000 0000 0341`
    (accepted, then declined), then upgrade the plan (charged at once). **Proof:** the billing
    page says "Payment failed: update your card by …" (7 days), changes still work; put back
    `4242…` in the portal → active again.
19. **Cancel:** portal → cancel. **Proof:** "Ends …" on the billing page, still active. In the
    Stripe Dashboard, cancel it **immediately** → "Ended", and the company is read-only.
20. **Duplicates:** Dashboard → Webhooks → an event → **Resend**. **Proof:** the function's log
    says `duplicate`; nothing changes.
21. **Automatic currency (D-178 follow-up):** a second test company with time zone
    America/New_York: its billing page shows **USD** and Checkout charges USD. Then change the
    first (CAD, subscribed) company's time zone to America/New_York. **Proof:** its billing page
    still says it's billed in CAD, the portal still shows CAD, and a plan switch in the portal
    stays in CAD. On www.pilotbin.com's pricing page (once the site is released) a plan button
    opens sign-up with `plan` and `billing`; the billing page starts on that plan and period, in
    the company's own currency (the link's `currency` is ignored).

## 71. Email alerts on `pilotbin-dev` (D-180)

E1–E4: `dispatchNotifications` (every 5 minutes), `unsubscribeEmail`, `updateNotificationSettings`,
`resendWebhook`, two collection-group indexes and two TTL policies, the web app (`/u/`, Settings →
My notifications) and the site's wording. Nothing sends until `platformConfig.notifications.enabled`
is true **and** the four `rateLimits` keys exist. **Release the site's new wording only after email
is live in production** (it says managers get emails).

**Resend**

1. **[P]** Sign up at resend.com and turn on two-step authentication. (The Free plan, 100 emails
   a day, is enough for dev; choose **Pro** before launch, D-180 Q4.)
2. **[P]** Domains → **Add domain** `pilotbin.com`, region **us-east-1** (Resend has no Canadian
   region), the return-path subdomain left at its default, `send`. Keep the page with its DNS
   records open.

**Namecheap** (Domain List → pilotbin.com → **Manage** → **Advanced DNS**)

3. **[P] Check Mail Settings first:** it must be **Custom MX** (the MX records that make
   hello@ and support@ work). If it's a Namecheap preset instead, stop and tell me: changing it
   would break the existing mail.
4. **[P] Add Resend's records exactly as Resend shows them**, one row each, **Host** = only the
   part before `.pilotbin.com` (Namecheap adds the domain):
   - **MX** on host `send` (Resend's value and priority), as a new row next to the existing MX
     records, which stay as they are;
   - **TXT** on host `send` (Resend's SPF value, `v=spf1 include:amazonses.com ~all` or what it
     shows);
   - **TXT** on host `resend._domainkey` (the DKIM value, pasted whole);
   - if Resend shows **CNAME** records instead (domains added after August 2026 may), add those.

   **Don't touch** the root (`@`) SPF, the existing DKIM, the existing MX or `_dmarc`.
5. **[P] DMARC:** read the existing `_dmarc` TXT. **Don't add a second.** If it's `p=none` with a
   report address, leave it for 2–4 weeks, read the reports, then move it to `p=quarantine`.
   Resend signs as `pilotbin.com`, so DMARC passes by DKIM.

**Resend again**

6. **[P] Verify** the domain (DNS can take up to 72 hours; "Restart verification" after that).
7. **[P]** The domain's settings: **open tracking off**, **click tracking off**.
   **Check** (D-182, the alert's Order link must reach the shop unchanged): Resend has no
   per-email switch, so this domain setting is the only one. Domains → `pilotbin.com` shows both
   off and no tracking subdomain. After the dev email check, the received alert's **Order from …**
   link points straight at the shop's address, not at a `links.`/tracking host.
8. **[P]** API Keys → **Create API key**: name `pilotbin-dev`, permission **Sending access**,
   domain `pilotbin.com`. Keep it on screen for step 9 only.

**Google Cloud and Firebase (`pilotbin-dev`)**

9. **[P]** `firebase functions:secrets:set RESEND_API_KEY --project pilotbin-dev`, paste the
   `re_…` key at the prompt.
10. **[P]** The link key, generated and set without ever showing it:
    ```bash
    openssl rand -base64 48 | tr -d '\n' | firebase functions:secrets:set NOTIFY_LINK_KEY --project pilotbin-dev --data-file=-
    ```
    (Changing it later breaks every unsubscribe link already sent: set it once.)
11. **[P]** `firebase functions:secrets:set RESEND_WEBHOOK_SECRET --project pilotbin-dev`, value
    `whsec_placeholder` (the real one exists only once the endpoint does, step 15).
12. **[P] Config:** check `platformConfig/global.rateLimits` in the console, then either add the
    four keys by hand (`alertEmailsPerDayPerUser: 30`, `alertEmailsPerDayPerCompany: 300`,
    `alertEmailsPerDayGlobal: 1500`, `unsubscribesPerHourPerUser: 20`) or run
    `node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply` (it replaces the
    whole map with the seed's values). Then add the map `notifications`:
    `{ enabled: true, emailAllowlist: ["@pilotbin.com", "delivered@resend.dev"] }`. **The
    allowlist is dev only:** production gets `{ enabled: true }` and nothing else.
13. **[R] Deploy** to `pilotbin-dev`: Firestore rules and indexes (two new collection-group
    indexes, two TTL policies), all functions, the web app to staging. Wait for the indexes to
    finish building (Firestore → Indexes).
14. **[R]** RELEASE_RUNBOOK §4's loop: **four** `PRIVATE:` lines now (with
    `dispatchnotifications`), and `resendwebhook` **not** among them.
15. **[P] The webhook:** its URL,
    ```bash
    gcloud run services describe resendwebhook --project pilotbin-dev --region northamerica-northeast2 --format='value(status.url)'
    ```
    then Resend → **Webhooks** → **Add endpoint**: that URL, events **`email.bounced`** and
    **`email.complained`**. Copy its signing secret into
    `firebase functions:secrets:set RESEND_WEBHOOK_SECRET --project pilotbin-dev`, then redeploy
    only `resendWebhook` (`--only functions:resendWebhook --project pilotbin-dev`).

**The check on staging** (as a manager whose sign-in address is `@pilotbin.com`)

16. **A low-stock email:** an item with a low-stock level of 5 and 6 in stock → Update to 4.
    **Proof:** within 5 minutes one email from `alerts@pilotbin.com`, "Low stock: …"; in Gmail,
    "Show original" says `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`; it reads well in Gmail light
    and dark and in Outlook; the footer says "Sent by Pilotbin, operated by 1000750296 Ontario
    Incorporated, Ontario, Canada." (D-193).
17. **No second email:** report the same item low (as an employee). **Proof:** no new email
    for that item within 12 hours.
18. **Unsubscribe:** the email's link → "Stop these emails" → done. **Proof:** Settings → My
    notifications shows **Off**, Activity shows the unsubscribe; turn it back on there.
19. **The webhook reaches us:** Resend has no "send a test event" button. Send one email to its
    bounce test address instead, with the project's own key read from Secret Manager (never
    printed, never pasted):
    ```bash
    RESEND_KEY=$(gcloud secrets versions access latest --secret=RESEND_API_KEY --project pilotbin-dev)
    curl -s https://api.resend.com/emails -H "Authorization: Bearer $RESEND_KEY" -H "Content-Type: application/json" -d '{"from":"Pilotbin <alerts@pilotbin.com>","to":["bounced@resend.dev"],"subject":"Webhook test","text":"Test"}'
    echo
    unset RESEND_KEY
    gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="resendwebhook"' --project pilotbin-dev --freshness=10m --limit=20 --format=json | grep -E '"(message|outcome|reason)"'
    ```
    **Proof:** `{"id":"…"}`; in Resend the endpoint shows `email.bounced` answered 200; the log
    says `resendWebhook` with `unknown_delivery` (not one of our emails), and no log line
    anywhere shows an address. `signature_invalid` means the secret isn't this endpoint's: check
    the endpoint's URL is this project's `resendwebhook` (dev and prod endpoints sit side by side
    in one Resend account). The same test on prod ran 2026-11-15 (`unknown_delivery`).
    **Setting the secret:** `functions:secrets:set RESEND_WEBHOOK_SECRET` takes the name; the
    `whsec_…` value goes only at its hidden prompt, never on the command line (it would land in
    the shell history).

## 72. Low-stock texts (SMS) on `pilotbin-dev` (D-180 §12, D-202)

S1–S3: four callables (`getSmsStatus`, `startSmsVerification`, `confirmSmsVerification`,
`removeSmsPhone`), texts in `updateNotificationSettings` and in `dispatchNotifications`, and one
public HTTP function, `twilioInbound`. **Nothing texts until all of these are true:** email alerts
are on (§71), `featureFlags.smsAlerts` is `true`, `platformConfig.sms.fromNumber` is set, the five
`rateLimits.sms…` keys exist, the company is on a plan with `features.smsAlerts` (Ultra or
Premium, D-202), a manager has turned the company's texts on (Settings → Notifications → My
notifications → the Low-stock texts switch) and Twilio's two credentials exist in Secret Manager **and** the functions'
service account can read them. Until then Settings shows nothing about texts and `twilioInbound`
answers 503. D-202 adds two manager callables, `getSmsAlertSettings` and
`updateSmsAlertSettings` (both must not show as `PRIVATE:`).

Twilio's credentials are **not bound** to any function (no `defineSecret`): the functions read them
from Secret Manager when a text is due. So deploys never ask for them, and texts simply stay off
until steps 9–10.

**Twilio (start early: toll-free verification takes days to weeks)**

1. **[P]** Sign up at twilio.com, turn on two-step authentication, and **upgrade** the account
   (a trial account only texts verified numbers, with a "trial account" prefix).
2. **[P]** Phone Numbers → Buy a number → **Toll-free**, with **SMS**. Note it in E.164
   (`+18…`).
3. **[P]** Messaging → Services → **Create** "Pilotbin alerts"; add the toll-free number to its
   sender pool. **Opt-out management → Advanced Opt-Out:** keep STOP and START; set the **HELP**
   reply to exactly: `Pilotbin low-stock alerts. Manage them at app.pilotbin.com. Reply STOP to
   stop. support@pilotbin.com` (our function then stays silent on HELP, so nobody gets two).
4. **[P] Toll-free verification** (the number's page, or Regulatory Compliance → Toll-free
   verifications). Business: the operator's legal name (`OPERATOR_LEGAL_NAME`, once confirmed), operating as
   Pilotbin, the business address Twilio asks for (it needs a full one: there's none yet, D-186,
   so verification waits for it), www.pilotbin.com, support@pilotbin.com. Use case:
   **account notifications**, "low-stock alerts to business users who opt in". Opt-in: **web
   form**; paste the consent words (`SMS_CONSENT_TEXTS['sms-2026-11-22']` in `packages/shared/src/schemas/sms.ts`: an unticked checkbox, with Terms and Privacy links)
   and attach a screenshot of Settings → My notifications showing them (from step 13).
   Sample message (D-202: the item's name, no link): `Pilotbin: Red tape is low at Bakery Co.
   (2 rolls left). Reply STOP to stop.` Volume: under 1,000 a month. Until it is
   approved, texts to Canada and the US fail (error 30032).
5. **[P] Spending:** turn **auto-recharge off** and keep a small balance (that is Twilio's only hard
   limit); add a usage trigger (Usage → Triggers) on SMS spend at US$10 that emails you.
6. **[P] Logs:** in Messaging settings, turn on whatever redaction or shortest retention of
   message bodies and numbers Twilio offers, and tell me what it offers (the privacy policy must
   say how long Twilio keeps them).

**The project**

7. **[P]** Seed the new values (dry run first, then `--apply`):
   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits
   node scripts/seed-config.mjs --project pilotbin-dev --doc plans/premium --set features
   node scripts/seed-config.mjs --project pilotbin-dev --doc plans/ultra --set features
   ```
   `--set rateLimits` replaces the whole `rateLimits` with the seed's values: if you've tuned any
   on dev, add the five `sms…` keys by hand instead (`smsAlertsPerDayPerUser` 10,
   `smsAlertsPer30DaysPerCompany` 300, `smsAlertsPerDayGlobal` 1000,
   `smsVerificationsPerHourPerUser` 3, `smsVerificationsPerDayPerPhone` 10).
   **Proof:** `plans/premium.features.smsAlerts` and `plans/ultra.features.smsAlerts` are `true`.
8. **[R]** Deploy functions (and the web app) as usual. **Proof:** §4's check in RELEASE_RUNBOOK
   still shows the same `PRIVATE:` lines; `twilioinbound` is **public by design** (like
   `resendwebhook`) and must not appear as `PRIVATE:`.
9. **[P] The credentials** (typed at the prompt, never in chat or a file; finish each with
   Return then Ctrl-D):
   ```bash
   gcloud secrets create TWILIO_ACCOUNT_SID --project pilotbin-dev \
     --replication-policy=user-managed --locations=northamerica-northeast2 --data-file=-
   gcloud secrets create TWILIO_AUTH_TOKEN --project pilotbin-dev \
     --replication-policy=user-managed --locations=northamerica-northeast2 --data-file=-
   ```
   The Account SID starts `AC`; the auth token is 32 hex characters (Console → Account info).
10. **[P] Let the functions read them** (they run as the default compute service account):
    ```bash
    SA="$(gcloud projects describe pilotbin-dev --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
    for s in TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN; do
      gcloud secrets add-iam-policy-binding "$s" --project pilotbin-dev \
        --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
    done
    ```
11. **[P] The webhook address:**
    `gcloud functions describe twilioInbound --region northamerica-northeast2 --project pilotbin-dev --format='value(url)'`.
    In Twilio, the Messaging Service → Integration → **Send a webhook**, incoming messages, to that
    exact URL (POST). In the console, `platformConfig/global` → add `sms` (map): `fromNumber`
    (string, the toll-free number in E.164) and `inboundUrl` (string, the **same** URL, character
    for character: Twilio signs it).
12. **[P] Switch texts on for dev:** `platformConfig/global` → `featureFlags` → add `smsAlerts`
    (boolean) `true`.

**The check on staging** (your own Premium test company, §70; your own mobile number)

13. Settings → My notifications → **Low-stock texts** → your number → **Text me a code**.
    **Proof:** a text within a minute; the code and **Agree and turn on texts** turn them on; the
    consent words are on screen (screenshot for step 4).
14. An item drops below its level. **Proof:** within 5 minutes a text with a link and no item
    name; the link opens the item (signed in).
15. Reply **HELP**: one reply, the text from step 3. Reply **STOP**: Twilio's own confirmation;
    Settings says you replied STOP, and the next low item sends no text. Reply **START**: texts
    can be turned on again.
16. **Proof in the logs:** `twilioInbound` lines show outcomes only; no line anywhere shows a
    number or a message.

**Production** waits for the legal review (the consent words, the privacy policy naming Twilio as
in use, CASL) and toll-free verification. Then steps 7–12 with `--project pilotbin-prod`.
**Turning texts off** at any time: `featureFlags.smsAlerts` → `false` (nothing texts; numbers and
consent stay).

## 73. Material costs on Home, on `pilotbin-dev` (D-195)

What it adds: two collections the stock changes write (`movementCosts`, `usageMonths`, managers
only), three composite indexes (55 → 58), the backfill command, and the new Home. No new function
(still 68), no new secret, no new dependency. Run every block from `~/Documents/Pilotbin-release`
at the commit being released; `[P]` is a step for you (the owner).

**Order: rules and indexes, then functions, then the backfill, then the web app.** The functions
write the new documents only once the rules exist; Home reads them only once the indexes are
**Enabled**.

1. **[P] Rules and indexes:**
   ```bash
   pnpm exec firebase deploy --only firestore:rules,firestore:indexes --project pilotbin-dev
   gcloud firestore indexes composite list --project pilotbin-dev --format='value(state)' | sort | uniq -c
   ```
   **Proof:** `released rules`, then the indexes deploy completes; the count reaches `58 READY`
   (a few minutes; wait for it). **Stop:** a prompt to delete indexes or field overrides: answer
   **N**.
2. **[P] Functions, all of them** (answer **N** to any delete prompt):
   ```bash
   pnpm exec firebase deploy --only functions --project pilotbin-dev
   pnpm exec firebase functions:list --project pilotbin-dev | grep -c northamerica-northeast2
   ```
   **Proof:** `check-operator-final: functions/lib is fine for pilotbin-dev`, `Deploy complete!`,
   then `68`.
3. **[P] The backfill: a dry run, the write, a dry run again.**
   ```bash
   pnpm backfill-analytics --project pilotbin-dev
   pnpm backfill-analytics --project pilotbin-dev --apply
   pnpm backfill-analytics --project pilotbin-dev
   ```
   **Proof:** `Running as` your address; per company, counts only (items, changes priced and
   unpriced, writes, deletes, unchanged; never an amount or a name). The last dry run says
   `would write 0, would delete 0` for cost documents and months, `unreadable 0`, `changed
   meanwhile 0`. **Stop:** `unreadable` above 0 (send me the line), or a refusal. `changed
   meanwhile` above 0 only means a stock change happened during the run: run `--apply` again.
4. **[P] The web app:** RELEASE_RUNBOOK §1 (the build checks, deploy, and checks after).

**The check on staging** (a manager of a company with unit costs and stock changes)

5. Home, at 1280 px: the stock box and, under it, **Material costs** and **Top items by cost**;
   **Recent activity** on the right, level with the stock box. The period shows **This month**.
   **Proof:** the bars (one per day) grow on load; rounded totals above them ("$250", "$1.2K"),
   the exact amount when you hover over one; today dashed; the note "*Amounts above the bars are
   rounded…".
6. **Periods:** Last 30 days, This year (one bar per month), Last year, and **Custom…** (two dates,
   then **Show**). Each shows its total, "vs the N days before", and its top items. Reload: the
   same period (remembered on this device). **Chart ↔ Table:** the same totals, exact; back to
   Chart, the bars grow again.
7. **Partial and the first-cost rule:** with an item used without a unit cost, the amber note and
   **Add unit costs**, which lists it and opens its edit page. Add a cost there and save, then
   Home again: the item has left the list and its earlier use is priced at that cost.
8. **A stock change** (Update on an item with a cost), then Home again: this month's total grows by
   its cost.
9. **On a phone** (390 px): one column in the order stock, Material costs, Top items, Recent
   activity; the totals above the bars stand on end; Top items shows 5, then **Show all 10**. With
   reduced motion on (iOS: Settings → Accessibility → Motion), nothing animates.
10. **As an employee:** the stock box and Recent activity only, no cost cards. (The rules refuse
    employees `movementCosts` and `usageMonths`; the rules tests cover it.)

**Production:** the same steps with `--project pilotbin-prod` in RELEASE_RUNBOOK's order (rules
and indexes, functions, backfill with prod's typed confirmation, web app last).

## 74. Tab switches inside the running app (D-206)

What it changes: the navigation (bar, sidebar, Tools), the account menu's Settings, Members and
Catalog, and the bell open their page inside the running app instead of loading the page again.
**The web app only:** no functions, rules, index, secret or data change. `[P]` is a step for you
(the owner).

1. **[P] Staging:** RELEASE_RUNBOOK §1 (the build checks, deploy, and checks after).

**The check on staging** (a manager of a company with a few items; Chrome on a desktop first)

2. **No page load on a switch:** open Home. Open DevTools → **Network**, tick **Preserve log**,
   clear the list, then click **Items** in the sidebar. **Proof:** Items shows at once, with the
   sidebar and header still in place (no full-screen "Loading…"); the list has **no** request of
   type `document`, nothing named `accounts:lookup` and no `ensureProfile`; one `getEntitlement`.
   (Before D-206 each switch was a `document` load with `accounts:lookup` and `ensureProfile`.)
3. **Every way in:** click through Home, Items, Scan, Catalog and Activity; Tools → Restock;
   your initials → Settings, then Members; the browser's Back. **Proof:** each page shows in well
   under a second, the current entry is marked, and the full-screen "Loading…" never shows.
4. **Unsaved Settings:** in Settings change the company name, don't save, click **Home**.
   **Proof:** "You have unsaved changes in Settings. Leave without saving them?" **Cancel**: still
   Settings, the new name still typed. Click Home again and **OK**: Home.
5. **On a phone** (Safari): the same through the bar, **Tools** and your initials. Then lock the
   phone for a minute, come back and switch tabs. **Proof:** the page shows; if a page's own
   loading text stays, it ends within about 10 seconds (the 2026-11-17 restart of a dead
   connection), never the full-screen "Loading…".
6. **Still a page load (expected):** opening the app, a reload, and another company from the
   Premium menu show the full-screen "Loading…" briefly, as before.

**If a switch is ever slow again:** keep DevTools open with Preserve log, reproduce it, sort the
list by **Time** (slowest first) and send me a screenshot of it. Not a HAR file or copied headers:
those can hold a sign-in token.

7. **[P] Production:** RELEASE_RUNBOOK §2, then steps 2 to 5 on `app.pilotbin.com`.

## 75. Search by any word of the name, on `pilotbin-dev` (D-214)

What it adds: `nameWords` on items (written by the functions with every name), eight composite
indexes (58 → 66) and a field override, the `backfill-search` command, and the web app's search
(the start of any word; no lost letters when typing fast). No new function (still 68), no rules
change, no secret, no dependency. `[P]` is a step for you (the owner).

**Order: indexes, then functions, then the backfill, then the web app.** The new search finds an
item by name only once the indexes are **Enabled** and the item has `nameWords`; the web app goes
last so the search never runs before both.

1. **[P] Indexes:**
   ```bash
   pnpm exec firebase deploy --only firestore:indexes --project pilotbin-dev
   gcloud firestore indexes composite list --project pilotbin-dev --format='value(state)' | sort | uniq -c
   ```
   **Proof:** the deploy completes; the count reaches `66 READY` (a few minutes; wait for it).
   **Stop:** a prompt to delete indexes or field overrides: answer **N** and tell me what it lists
   (RELEASE_RUNBOOK §7.0 step 4: never `--force`). Then RELEASE_RUNBOOK §7.0 step 4's TTL check.
2. **[P] Functions, all of them** (answer **N** to any delete prompt):
   ```bash
   pnpm exec firebase deploy --only functions --project pilotbin-dev
   pnpm exec firebase functions:list --project pilotbin-dev | grep -c northamerica-northeast2
   ```
   **Proof:** `check-operator-final: functions/lib is fine for pilotbin-dev`, `Deploy complete!`,
   then `68`. Then RELEASE_RUNBOOK §4 (every callable is public).
3. **[P] The backfill: a dry run, the write, a dry run again.**
   ```bash
   pnpm backfill-search --project pilotbin-dev
   pnpm backfill-search --project pilotbin-dev --apply
   pnpm backfill-search --project pilotbin-dev
   ```
   **Proof:** `Running as` your address; per company, counts only (items, writes, unchanged; never
   a name). The last dry run says `would write 0`, `unreadable 0`, `changed meanwhile 0`.
   **Stop:** `unreadable` above 0 (send me the line), or a refusal. `changed meanwhile` above 0
   only means an item was renamed during the run: its rename wrote its own keys; run the dry run
   again to see 0.
4. **[P] The items check** (§54.3's setup):
   ```bash
   pnpm --filter @pilotbin/functions build:operator
   node scripts/operator/dist/cloud-check-items.mjs --project pilotbin-dev
   ```
   **Proof:** every line `PASS`. The search line now expects "pr" to find **Alpha primer** (a later
   word) and Primer gray by name, and Beta brush by SKU; the shapes line runs every search shape on
   the new indexes. **A `FAIL` with `index`** means step 1's indexes aren't `READY` yet.
5. **[P] The web app:** RELEASE_RUNBOOK §1 (the build checks, deploy, and checks after).

**The check on staging** (a company with an item named like "Blue ink")

6. **Any word:** on Items, type `ink`: **Blue ink** is listed. `blue i` finds it too; `nk` doesn't.
   A SKU still matches from its start only.
7. **Fast typing:** type `blue ink` quickly, pause in the middle once (after `blu`), then keep
   typing. **Proof:** the field reads `blue ink`, and the list and the address follow it.
8. **Back:** open the item, then **All items**: the search is still `blue ink`. Clear the field:
   the whole list again.

**Production:** the same steps with `--project pilotbin-prod` in RELEASE_RUNBOOK's order
(indexes, functions and §4, the backfill with prod's typed confirmation, the items check is
dev-only, web app last with RELEASE_RUNBOOK §2).
