# Legal update: what's true, what the review asks, what the pages get wrong, and the plan

Status: **Parts 1–3: phase 1, analysis (2026-11-13). Part 4: phase 2, the pages redrafted
(D-186, D-187), not released; `TERMS_VERSION` unchanged.** Parts 1–3 describe the pages and code
as they were at `4761e75`; line numbers refer to that commit. Inputs: the
review PDF *Pilotbin Privacy & Terms Legal Review and Action Plan* (2026-11-13), D-171, D-174,
[legal-release.md](legal-release.md), the pages in `apps/site/src/index.html` (privacy lines
4066–4380, terms 4381–4547, the D-174 text on `main`, not yet deployed), and the code, config and
runbooks at `4761e75`. Nothing here is legal advice.

**How facts are marked.** *Code*: read in the repo. *Config*: the seed (`scripts/seed/config.json`),
`firebase.json` or `firestore.indexes.json`. *Owner-checked*: recorded in DECISIONS from the owner's
console check. *Unverified*: a cloud or vendor setting nobody has checked; the owner checks it
before any page relies on it.

---

## Part 1. What's true today

### 1.1 Services, what each receives, where it processes

| Service | Used for | What it receives | Where | Basis |
|---|---|---|---|---|
| **Cloud Firestore** | All app and site-form data | Everything in DATABASE_SCHEMA: profiles, companies, members, items, movements, audit, invites, site forms, trial claims, rate counters, delivery records | `northamerica-northeast2` (Toronto) | D-011; dev's location checked by the runbook command, prod's **unverified** (`firebase firestore:databases:get "(default)" --project pilotbin-prod`) |
| **Cloud Functions (2nd gen, Cloud Run)** | Every write and every callable | Request payloads, the caller's uid, token claims | `northamerica-northeast2` | Code (`FUNCTIONS_REGION`), runbook commands |
| **Cloud Storage** | Item photos and thumbnails, the photo `staging/`, import files and problem reports | Image and spreadsheet contents | Bucket `pilotbin-prod.firebasestorage.app`; region **unverified** (ENVIRONMENT_SETUP §5 says "same region"); soft-delete retention **unverified** (newer buckets keep deleted objects 7 days by default) | Config, ENVIRONMENT_SETUP |
| **Cloud Tasks** | The import commit chain | Company ID and job ID | `northamerica-northeast2` | RELEASE_RUNBOOK §8.6 |
| **Cloud Scheduler** | `integrityCheck`, `sweepTrials`, `dispatchNotifications` | Nothing personal | `northamerica-northeast2` | RELEASE_RUNBOOK §12 |
| **Firebase Authentication** | Sign-in, verification and reset emails | Email, password hash or Google link, name from Google, sign-in metadata, IP at sign-in | Google's global infrastructure (not region-bound) | Firebase product behaviour |
| **Firebase App Check + reCAPTCHA Enterprise** | Every app request; site forms on submit | Browser and device signals; Google's cookies | Google, global | Code (`callable.ts` enforces on callables; the site loads it only on submit, `site.ts:87`). Firestore and Storage enforcement in **prod unverified** (a console switch; dev's is on, CLOUD_DEV_RUNBOOK §2) |
| **Firebase Hosting** | The app and the site | Request metadata (IP, user agent, URL) | Google's CDN, global | Config |
| **Cloud Logging** | Function, Cloud Run, Auth and request logs | uid and companyId on our lines (the logger strips emails and payloads); IP and user agent on Cloud Run request logs | Bucket location **unverified** (`_Default` is `global` unless changed); `_Default` keeps 30 days and `_Required` (admin audit) 400 days, both GCP defaults, **unverified in prod** | deletion-tools §2.4 L1 |
| **Error Reporting** | Groups ERROR log lines | The log lines above | Google | Automatic for Cloud Run; no SDK |
| **Cloud Monitoring** | Alert policies ("prod error", the integrity heartbeat) | Log-based metrics only | Google | RELEASE_RUNBOOK §12 |
| **Resend** | Low-stock alert emails (D-180) | Recipient email, subject and body (item name, quantity, company name, the order link) | US (`us-east-1`) | CLOUD_DEV_RUNBOOK §71; **not live in prod** until `platformConfig.notifications.enabled`; Resend's own retention **unverified** |
| **Stripe** | Checkout, the portal, invoices (D-178) | Company name, the subscribing manager's email, `metadata.companyId` (code: `stripe-gateway.ts:178–180`); the card, billing address and tax ID go to Stripe directly | US and elsewhere | Code; live keys in `pilotbin-prod` only since D-199 (RELEASE_RUNBOOK §16); the Privacy policy's Payments line says what Stripe receives |
| **Twilio** | Low-stock texts (D-180 §12) | Phone number, message (company name and a link, no item name) | US | Built, **off**: `featureFlags.smsAlerts` absent, no number, no credentials |
| **The mailbox behind hello@, support@ and privacy@** | Replies to contact messages, support, privacy requests | Whatever people write | **Unknown**: Namecheap "Custom MX" points somewhere; the provider isn't recorded anywhere | CLOUD_DEV_RUNBOOK §71 step 3 |
| **Google Fonts, analytics, session replay, pixels, crash reporting** | **None.** No analytics SDK in `apps/web` or `apps/site`; the site serves its own fonts | — | — | Code (the only match is a package-name string inside the Firebase SDK bundle) |
| **Anthropic (AI column matching)** | **Not built** (design only) | — | — | `design/ai-column-matching.md`, no code |
| **The operator's workstation** | `site-forms --export` CSVs, operator tool output | Waitlist and contact CSVs (by the owner's choice) | The owner's machine | Code (`site-forms.ts`) |

### 1.2 Retention as implemented

| Data | What the code or config does | Enforced by | Notes |
|---|---|---|---|
| Company data (items, movements, audit, requests, orders, members, invites, import rows, costs) | Kept while the company exists, in every state (full, read-only, deactivated, suspended) | Nothing deletes it except `delete-company` | No end date for a company that never converts |
| Stock history and the company audit log | No client or callable update or delete (S-4); corrections are new movements | Rules + code (`correctMovement` writes a compensating movement) | Deleted only by `delete-company` (the one fenced exception, D-177) |
| Trial-prevention hashes (`trialClaims`) | `{kind, keyVersion, firstClaimedAt, lastClaimedAt, claimCount}`, HMAC IDs | **Nothing.** No `expiresAt`, no TTL policy, no cleanup job | DATABASE_SCHEMA §334 and D-057 say "3 years, cleanup job later": **not built, so they're kept indefinitely today** |
| Rate-limit counters | `expiresAt` TTL | TTL policy `rateLimits.expiresAt` | Within about a day of the window |
| Site contact messages | `deleteAt` = 12 months | TTL `siteContactMessages.deleteAt` | Replies in the mailbox aren't covered |
| Waitlist entries | Kept | Nothing; `site-forms --delete` on request | No "unsubscribed" state (see 1.9) |
| Beta allowlist | Kept | `beta-access --remove`; deleted with the user | — |
| Alert delivery records | 30 days | TTL `notificationDeliveries.expiresAt` (`DELIVERY_RETENTION_MS`) | — |
| Resend webhook events | `expiresAt` | TTL `notificationWebhookEvents.expiresAt` | — |
| Stripe webhook events | `expiresAt` | TTL `billingEvents.expiresAt` | — |
| `stripeCustomers/{id}` | Kept, no personal data | Nothing | Kept after company deletion (deletion-tools §11.4 item 32) |
| Profile `emailStatus` (bounced or complained) | Kept on `users/{uid}` | Deleted with the user | — |
| SMS opt-outs (`smsOptOuts/{phone}`) | Kept, even after account deletion | Nothing | SMS is off; no entries exist |
| Item photos | Removing or replacing deletes the photo and thumbnail after the transaction | Code (`photos.ts:374`, best-effort: a failed delete is logged and the files stay) | Archived items keep their photos; bucket soft delete **unverified** |
| Photo uploads never attached | Deleted after 1 day | Bucket lifecycle `staging/` | Set in prod by the 07caeb3 release (RELEASE_RUNBOOK §8.2 step 6) |
| Import source file and problem report | Deleted 30 days after upload; at once on cancel or refusal | Lifecycle `importFiles/` + code (`import-jobs.ts:431`, best-effort) | — |
| Import rows (cell values) | Kept with the job while the company exists | Nothing (cleanup deferred, DATABASE_SCHEMA §10) | — |
| Exports | Never stored: the file is built and returned (D-173) | Code | Only `export.created` with counts is audited |
| Firestore backups | PITR 7 days; daily kept 14 days; weekly (Sundays) kept 98 days, **28 days since 2026-11-14 (D-194; dev differs on purpose: Monday weekly, 45 days, test data)**; delete protection **off** | Owner-checked 2026-11-10 (D-177) | No restore drill has been run; no restore runbook that re-applies deletions exists (slice 6, not built) |
| Logs | `_Default` 30 days, `_Required` 400 days (GCP defaults) | **Unverified in prod** | Data Access audit logs for Firestore and Storage: ENVIRONMENT_SETUP §10 says enable in prod; **unverified** |
| `deletedCompanies`, `operatorAuditLog` | Kept indefinitely, no personal data (except the operator's own email) | Nothing (Q15 default) | — |

### 1.3 What the deletion tools (D-177) delete, de-identify and keep

**`pnpm delete-company`** (operator, dry run by default, `--apply` interactive, `--verify`):
- **Deletes:** every subcollection under `companies/{cid}` (`COMPANY_PURGE_PHASES`: invites,
  members, confirm requests, purchase requests and orders, import jobs and rows, templates, upload
  intents, notification deliveries, events, item costs, **stock movements**, items, suppliers,
  categories, locations, custom fields, uniqueness guards, meta, billing, **the audit log**), the
  company document, its three Storage prefixes, and every member's mirror.
- **Changes:** lowers the creator's `companiesCreatedCount`; cancels the Stripe subscription at once
  (no refund) and clears `metadata.companyId` on the customer.
- **Keeps:** members' accounts and profiles; `trialClaims`; the `deletedCompanies` tombstone; an
  `operatorAuditLog` entry (counts, reason code, the operator's email); `stripeCustomers`; the
  Stripe customer and its invoices; logs and backups until they expire.

**`pnpm delete-user`:**
- **Deletes:** the Auth user (refresh tokens revoked), `users/{uid}` recursively (profile,
  memberships, notification settings, `private/sms`), their waitlist, contact messages and
  allowlist entry.
- **De-identifies:** each `members/{uid}` → `removed`, email `deleted-member@deleted.invalid`, name
  `Former member`; every invite to their email is scrubbed (pending ones revoked).
- **Keeps:** the name snapshots in each company's history (`performedByName`, `actorName` and so
  on: Q1, pending legal); free text that may name them; `trialClaims`; `smsOptOuts`; a
  `member.removed` audit entry per company (uid, no name); an `operator.user_deleted` entry with no
  uid or email.
- **Refuses:** the last manager of a company with other active members; deletes a sole-member
  company only with `--delete-sole-companies`.
- `ensureProfile` and `createCompany` refuse to recreate a deleted account's profile (slice 5).

**Where they run: `pilotbin-dev` only.** `DELETION_PROJECTS = ['pilotbin-dev']`
(`functions/src/operator/guards.ts:16`); production is refused before any network call. Slice 6
(production, plus the restore step that re-applies deletions) isn't built. **Today no account or
company in production can be deleted with the tools.**

**Tests:** unit (guards, no personal data in output, phase order, resume), emulator
(`tests/integration/delete-company.test.ts`, `delete-user.test.ts`: delete, then verify clean,
isolation fingerprints of a second company), and `cloud-check-deletion` on dev (run by the owner;
whether it has passed recently isn't recorded). No E2E: there is no UI.

### 1.4 Invitation security

| Control | As built | Test |
|---|---|---|
| Expiry | `inviteExpiryDays` (seed 7); an expired invite is marked `expired` on use and refused | `invites.test.ts:255`, `:324`, `:412` |
| Single use | Accepted invites are refused for anyone else; the same user gets the same company back | `:185`; removed member can't reuse, `:203` |
| Bound to the invited email | Caller's **verified** email must equal the invite's (lower-cased); unverified callers refused | `:267` (forwarded link → `INVITE_EMAIL_MISMATCH`), `:274` |
| Secret | 32-byte random token; only its SHA-256 is stored; constant-time compare | `:125`; `core/invite-token.ts` |
| Revocation | Managers revoke; a re-invite replaces the old link | `:226`, `:215` |
| Role | Always from the invite; a role in the accept request is rejected | `:312` |
| Uniform denial | Unknown, wrong token, revoked, used, expired, blocked, deleted: all the same `INVITE_INVALID` | `:324` |
| Logging | `invite.created`, `invite.replaced`, `invite.revoked`, `invite.accepted` in the company audit log, actor from the server | `:125` (audits without the email) |
| Limits | `invitesPerDayPerCompany`; pending invites count against `maxMembers`; inviting a manager needs a recent sign-in | `:426`, `:392`, `:462` |
| Delivery | No email is sent: the manager shares the link | Code |
| E2E | Wrong account, tampered, revoked, malformed links | `journey-2-invite.e2e.test.ts:235` |

### 1.5 Tenant isolation

- **Callables:** every company-scoped operation re-reads membership, role and status server-side;
  the company ID is never trusted alone; forged claims are ignored. `tests/integration/tenant-isolation.test.ts`
  runs every operation against members of A, B, outsiders, removed and demoted members, forged
  claims, smuggled roles; a coverage guard fails CI if an operation isn't listed (`:727–:749`).
  Denied calls write nothing (`:1068`).
- **Firestore rules:** `tests/rules/firestore-rules.test.ts` (42 tests) and a coverage gate
  (`rules-coverage-gate.test.ts`); collection-group reads denied; server-only collections deny all.
- **Storage rules:** `tests/rules/storage-rules.test.ts` (17 tests).
- **Feature-level isolation:** exports (B's items never in A's file), deletion (fingerprints of
  the other company), emulator isolation (`emulator-isolation.test.ts`).
- **CI:** the emulator suite runs nightly and on demand (D-172), not on every push.

### 1.6 Operator access

- **No in-app admin:** no admin role, claim or callable (D-024).
- **The owner's own Google account** (ADC, no key files; `guards.ts` refuses
  `GOOGLE_APPLICATION_CREDENTIALS`) runs the operator tools, and has full console access to both
  projects. **Console reads of customer data are not logged by Pilotbin**, and Data Access audit
  logs in prod are **unverified**.
- **Logged in `operatorAuditLog`:** trial extension, suspend, unsuspend, settings migration,
  company deletion, user deletion. **Not logged:** `site-forms --export/--delete`, `beta-access`,
  `seed-config`, console browsing.
- **One operator** (the owner); no written access policy; no dedicated operator service account
  (Q13: later).

### 1.7 Dev/prod separation

- Separate Firebase projects (`pilotbin-dev`, `pilotbin-prod`), separate secrets, separate web app
  configs (`firebase/web-apps.json`); `build-web` refuses a build for the other project.
- Cloud checks and the deletion tools refuse prod; dev data is synthetic (staging uses dev's data).
- Stripe: sandbox for dev; no live account. Resend: **one account and one verified domain for
  both**, separate API keys (RELEASE_RUNBOOK prod checklist). Same owner account on both projects.

### 1.8 Account and company deletion, export: end to end?

| Flow | Exists | Tested end to end |
|---|---|---|
| Company export (items, history; `.xlsx`) | Yes, managers, every access mode | **Yes**: E2E journey 29; emulator round trip; `cloud-check-exports` on dev |
| A person's own data (access request) | **No tool.** Export covers a company's items, not "everything about me" | No |
| Account deletion | Operator tool, **dev only** | Emulator + dev cloud check; no prod path |
| Company deletion | Operator tool, **dev only** | Emulator + dev cloud check; no prod path |
| Leave a company | Members page; the last manager can't | `members.test.ts:166` |
| Deactivate / reactivate | Managers | `company-lifecycle.test.ts` |

### 1.9 Trial end and failed payment

- **Trial:** 30 days (`trialDays`), one per person by HMAC of the normalised email and of the uid
  (`repeatTrialDays` 0: a second company starts read-only). At the end `sweepTrials` sets
  `trial_expired`; `resolveAccessMode` returns `read_only` (`entitlement/resolve.ts:29–32`):
  see and export, no changes. **No end date**: data stays until someone asks for deletion.
- **Failed payment (code):** `past_due` keeps `full` until `graceEndsAt` (`graceDays` 7), then
  `read_only` (`resolve.ts:38–39`). `canceled` is full until the period end, then read-only.
- **Failed payment (Stripe):** retries for 2 weeks then cancel, receipts, portal rules (upgrade
  now, downgrade at period end) are **Stripe dashboard settings** configured only in the dev
  sandbox (CLOUD_DEV_RUNBOOK §70 steps 4–5). **No live account exists.**
- **Price-change emails (30 days' notice):** no code sends them; it would be a manual step.
- **Taxes:** `stripeTax` off; GST/HST registration undecided (legal-release Q15).

### 1.10 CASL: the waitlist and contact forms

- **Wording shown** (`SITE_CONSENT_TEXTS`, `packages/shared/src/schemas/site-forms.ts:14–17`):
  - Waitlist (`waitlist-2026-11-1`): "By joining, you agree that Pilotbin may email you about early
    access and the launch. We store your email and your answer in Canada and never sell them. To
    unsubscribe or have them deleted, email hello@pilotbin.com."
  - Contact (`contact-2026-11-1`): "We use what you send only to reply to you, and keep it for 12
    months. It's stored in Canada."
- **Affirmative act:** pressing "Join the waitlist" with the wording directly under the button. No
  separate checkbox; the email field is the only required field.
- **Stored per waitlist entry** (`siteWaitlistDocSchema`): email, the optional answer,
  `consentVersion`, `consentText` (the server's text for that version, never the browser's),
  `page` (the source), `createdAt`, `lastSubmittedAt`, `submissions`. A repeat submission
  **overwrites** version, text and page with the latest, so an earlier consent's wording and source
  are lost if the wording changes. No IP, no user agent.
- **Contact messages** store the same consent fields plus `deleteAt` (12 months).
- **Sending:** Pilotbin sends **no** waitlist email from code. Any launch email would be sent by
  hand from the mailbox or a tool not chosen yet, from the CSV export.
- **Unsubscribe:** reply or email hello@; the owner runs `site-forms --delete`. No one-click link,
  **no suppression list** (a deleted entry leaves no record that the address opted out).
- **Sender identification:** the mailing address is the placeholder `[PO BOX ADDRESS TO BE
  CONFIRMED]` (`packages/shared/src/constants/operator.ts:6`), rendered literally on both pages
  and in alert email footers.

### 1.11 The terms-acceptance gate (D-171)

- `ensureProfile` records `termsVersion` and `termsAcceptedAt` (server time) on `users/{uid}`;
  accepts only `TERMS_VERSION`. **The method** (sign-up box or the accept screen) **isn't
  recorded**.
- The screen is UX only: callables don't check agreement.
- Not in production if prod's functions are still `10bb914` (see the prod release checklist).

---

## Part 2. Every recommendation in the review

**A** = can be stated now from verified facts. **B** = the owner decides (question, suggested
default). **C** = for the lawyer. **D** = a control or procedure that doesn't exist or isn't
tested. **Stage:** 1 = blocks opening sign-up (Stage 1 in the review: before expanding the beta);
2 = blocks taking payment only; 3 = enterprise, neither.

### 2.1 Operator and privacy contact

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.1a | Legal operating name; registered business name | **A** + **B** | A: Sasan Baho, sole proprietor (D-174). B: *Register "Pilotbin" as an Ontario business name?* Default: yes, before payment (legal-release Q16) | 1 (name) / 2 (registration) |
| 2.1b | Complete mailing address | **B** | *Which PO box?* Default: a Canada Post PO box, set in `OPERATOR_MAILING_ADDRESS` | 1 |
| 2.1c | Privacy Officer title and monitored email | **B** | *Name a Privacy Officer?* Default: "Privacy Officer: Sasan Baho", privacy@pilotbin.com. Also: which mailbox provider (1.1) | 1 |
| 2.1d | A process to acknowledge, verify, respond | **D** | No written procedure or log (1.8). Needed: steps, identity check (from the account's email), a request log with dates, a 30-day clock | 1 |

### 2.2 Security and breach response

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.2a | Describe safeguards without claiming unbuilt ones | **A** | Verified: tenant isolation tests, App Check on callables, TLS, Google's encryption at rest, no key files, invite hashing, least-privilege rules. Not claimable: "monitoring" beyond the alert policies, "periodic review" | 1 |
| 2.2b | **Breach and incident-response procedure** | **D** | SECURITY §16 lists a minimum (security@, security.txt, severity, suspend, key rotation, notification template, review) but **none exists**: no security@ mailbox recorded, no `/.well-known/security.txt`, no RROSH assessment steps, no OPC report template, no breach record kept 24 months, no customer-notice template | 1 |
| 2.2c | Which breach duties apply (PIPEDA, provinces) | **C** | Lawyer: the notification triggers and timing for the policy, a future DPA and the plan | 1 |

### 2.3 International processing and providers

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.3a | List providers actually used and why | **A** (after checks) | 1.1 is the list. Before stating: confirm prod's Firestore and Storage location, the log bucket location, and the mailbox provider | 1 |
| 2.3b | Processing outside Canada, foreign laws | **A** | Auth, App Check/reCAPTCHA, Hosting CDN, Resend (US), Stripe (US), Twilio (US, when on), likely logs | 1 |
| 2.3c | Pilotbin accountable when providers process | **A** | Statement of accountability (fact: the operator controls the providers) | 1 |
| 2.3d | Internal subprocessor register | **D** | Doesn't exist; 1.1 can seed it as a doc kept with the release runbook | 1 |
| 2.3e | No Canada-only promises | **A** | The waitlist and contact consent texts say "stored in Canada" (Part 3) | 1 |
| 2.3f | Quebec transfers (Law 25 assessment) | **C** | legal-release Q3 | 1 |

### 2.4 Retention and deletion

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.4a | "Can't be edited or deleted" not absolute | **A** | Fact: deleted with the company; corrections are new entries | 1 |
| 2.4b | Employee leaves: revoke at once, keep only needed audit | **A** | Removal and leaving take effect on the next request (`tenant-isolation.test.ts:991`); the history keeps their name | 1 |
| 2.4c | Account deletion: deleted, de-identified, kept, why | **A** (text) + **D** (prod) | 1.3 is the answer; the tool refuses prod (slice 6) | 1 |
| 2.4d | Company closure: export, retrieval window, delete | **B** + **D** | *A retrieval window after a deletion request?* Default: none (export first, Q5); D: prod tool | 1 |
| 2.4e | Trial expiry: how long read-only, never converts | **B** | *Delete never-converted companies after N months?* Default: keep while the beta lasts, then decide (e.g. 12 months read-only, a warning email, then deletion); no auto-delete job exists | 2 |
| 2.4f | Audit history: correction, de-identification, access | **C** + **D** | Q1 (names after deletion); slice 7 (anonymise) unbuilt; access: managers only (rules) | 1 |
| 2.4g | Trial hashes: purpose, why 3 years, access, destruction | **C** + **D** | Lawyer: 3 years defensible (Q2). D: **no cleanup**, so "3 years" is untrue today; needs `expiresAt` + a TTL policy (and a backfill of `lastClaimedAt + 3y`) | 1 |
| 2.4h | Backups and logs schedule | **B** + **C** + **D** | B: *Shorten the weekly backup from 98 to 35 days?* Default: yes (Q5). **Done: 28 days in prod, 2026-11-14 (D-194).** D: verify log retention and location; no restore runbook | 1 |
| 2.4i | Removed photos/imports: copies, thumbs, temps, caches, backups | **A** + **D** | A: photo + thumbnail deleted; staging 1 day; imports 30 days. D: verify bucket soft delete; failed deletes are only logged (orphans possible); import rows kept | 1 |
| 2.4j | **A retention schedule** (the whole lifecycle) | **D** | 1.2 is a draft; it needs to be a maintained doc, with the gaps closed | 1 |

### 2.5 Information uploaded by customers

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.5a | Companies need authority to provide personal info | **A** (policy text) / **C** (role) | Lawyer: is Pilotbin a service provider for company data (Q17) | 1 |
| 2.5b | No patient records, card data, passwords, government IDs | **B** | *Prohibit sensitive data in the Terms?* Default: yes; nothing in the product blocks it (free text, photos) | 1 |
| 2.5c | Dental clinics and regulated data | **C** + **B** | *Will Pilotbin market to dental clinics?* Default: not until the lawyer answers | 1 |

### 2.6 Individual privacy requests

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.6a | How to submit access, correction, deletion | **A** | Email privacy@ (existing) | 1 |
| 2.6b | Identity verification, employees of customers | **A** + **B** | A: from the account's own email (Q6). B: *For an employee's request about a company's records, refer to the company first?* Default: yes, with Pilotbin handling the account itself | 1 |
| 2.6c | Limits by law and retention | **A** | From 1.3's "keeps" | 1 |
| 2.6d | Complaint route and regulator | **A** | OPC (existing); provinces per 2.7 | 1 |
| 2.6e | Track the 30-day deadline | **D** | No request log (2.1d) | 1 |
| 2.6f | Access request: produce a person's data | **D** | No tool assembles "everything about me" (profile, memberships, audit lines, site forms) | 1 |

### 2.7 Not only PIPEDA

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.7a | Which federal and provincial laws apply (AB, BC, QC Law 25) | **C** | Lawyer; legal-release Q3, Q4 (French) | 1 |
| 2.7b | Quebec sign-ups before French versions | **B** | *Exclude Quebec until French exists?* Default: yes (Q4) | 1 |

### 2.8 Keep the policy in sync

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 2.8a | Analytics, crash reporting, pixels | **A** | None used (1.1) | 1 |
| 2.8b | Invitation emails | **A** | None sent (manager shares the link) | 1 |
| 2.8c | Payments | **A** (when live) | Stripe flows described; true only once billing opens | 2 |
| 2.8d | AI features | **A** | None built; ai-column-matching §5 must update the policy first | 3 |
| 2.8e | Product analytics on customer data | **B** | *Will Pilotbin aggregate customer data?* Default: no, and say so | 1 |
| 2.8f | A process that keeps them in sync | **D** | A release-checklist line: "new provider, data or retention → policy and register" (SECURITY §15 has a review rule, not the policy step) | 1 |

### 3.1–3.8 Terms of service

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 3.1 | Customer Data, Personal Information, Pilotbin IP; a limited licence | **C** (drafting) | Lawyer drafts the definitions and licence | 2 |
| 3.2a | Customer representations (authority, lawful content) | **C** | — | 2 |
| 3.2b | Proportionate indemnity | **C** | — | 2 |
| 3.3 | Liability cap and exclusions (zero during the free beta) | **C** | Q12 | 2 (and advisable before Stage 1) |
| 3.4a | Export: when, formats | **A** | `.xlsx`, any time, every access mode (D-173) | 2 |
| 3.4b | Export after cancellation or termination | **A** + **B** | A: read-only keeps export. B: *Export after a suspension for abuse?* Default: yes (`blocked` allows export today) | 2 |
| 3.4c | Data during read-only | **A** | Kept, visible, exportable | 2 |
| 3.4d | When data is deleted or de-identified | **B** + **D** | 2.4d, 2.4e | 2 |
| 3.4e | Backups' residual copies | **A** (after 2.4h) | — | 2 |
| 3.4f | Records kept for legal reasons | **A** | 1.3 | 2 |
| 3.4g | Requesting deletion; confirming completion | **D** | Prod tool, plus a confirmation step (`--verify`, then a reply) | 1 |
| 3.5 | Suspension: non-payment, fraud, compromise, notice, cure, appeal | **B** + **C** | B: *Notice before suspending for non-payment?* Default: 7-day grace then read-only (built); suspension (`blocked`) only for abuse, by the operator, logged. C: wording | 2 |
| 3.6 | IP and feedback | **C** | — | 2 |
| 3.7 | Confidentiality | **C** | — | 2 |
| 3.8a | Price and taxes | **B** + **C** | B: final prices (site says "confirmed before launch"); GST/HST registration and Stripe Tax (Q15) | 2 |
| 3.8b | Billing and renewal | **A** (code) + **D** | A: monthly or yearly, auto-renew. D: the live Stripe account and its settings don't exist | 2 |
| 3.8c | Failed payment | **A** (code) + **D** | A: 7 days then read-only. D: Smart Retries and emails in the live account | 2 |
| 3.8d | Cancellation | **A** + **D** | A: at period end. D: the live portal configuration | 2 |
| 3.8e | Refunds | **B** + **C** | Q9 | 2 |
| 3.8f | Price changes (30 days' notice) | **D** | No mechanism; a manual email procedure, or Stripe's | 2 |
| 3.8g | Plan limits | **A** | Seeded limits (Starter 200/3, Ultra 500/7, Premium 2,000/15); over-limit blocks adds only | 2 |
| 3.8h | Trial conversion requires affirmative acceptance | **A** | Only a manager's Subscribe starts billing; nothing converts automatically | 2 |

### 4. CASL

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 4a | Clear affirmative opt-in | **A** + **C** | A: the button with the wording under it. C: is a button press without a checkbox express consent? | 1 |
| 4b | Record wording, date/time, source, action | **A** + **D** | A: version, text, page, `createdAt`, `lastSubmittedAt`. D: a repeat submission overwrites the earlier consent's version and page; keep the first (or a history) | 1 |
| 4c | Identity, mailing address, contact in each message | **B** + **D** | B: the PO box (2.1b). D: no launch-email template or sending tool exists | 1 |
| 4d | Unsubscribe in every marketing email | **D** | No one-click link; reply-only | 1 |
| 4e | Within 10 business days | **D** | Manual, untracked | 1 |
| 4f | Suppression evidence, don't re-add | **D** | No suppression list; deletion erases the evidence | 1 |
| 4g | Contact form isn't consent | **A** | The contact wording asks for nothing but a reply | 1 |
| 4h | Alert emails: commercial or service | **C** | legal-release Q1 | 1 (before email goes on in prod) |

### 5. Product controls

| # | Recommendation | Class | What's needed | Stage |
|---|---|---|---|---|
| 5.1a | Corrections as new events, who, when, why | **A** | `correctMovement` (compensating movement with actor and note); S-4 | 1 |
| 5.1b | De-identify personal identifiers when required | **C** + **D** | Q1; slice 7 unbuilt | 1 |
| 5.2a–f | Expiry, bound to email, single use, revoke, role, logging | **A** | 1.4 | 1 |
| 5.2g | Test forwarded, expired, revoked, used links | **A** | 1.4 (integration + E2E) | 1 |
| 5.2h | Admins choose invitees; Pilotbin its own security | **A** (text) | Existing Terms line 4417–4418 | 1 |
| 5.3a | Rules isolate every read and write | **A** | 1.5 | 1 |
| 5.3b | Storage rules isolate files | **A** | 1.5 | 1 |
| 5.3c | Functions verify identity, membership, role | **A** | 1.5 | 1 |
| 5.3d | Company IDs can't be spoofed | **A** | 1.5 (unknown company indistinguishable, forged claims) | 1 |
| 5.3e | Operator access restricted, logged, purposeful | **D** | Console access unlogged by Pilotbin; Data Access logs unverified; no written access policy; some operator tools unlogged (1.6) | 1 |
| 5.3f | Dev and prod separate | **A** | 1.7 | 1 |
| 5.3g | Backups, restore tests, monitoring, incident response documented | **D** | Backups yes (owner-checked); **no restore drill**, no restore runbook, no incident procedure; monitoring partial (alert policies, missed-run metric) | 1 |
| 5.3h | Invitation, deletion, export tested end to end | **A** (invite, export) + **D** (deletion) | Deletion: emulator + dev only, no prod path | 1 |
| 5.3i | App Check enforced on Firestore and Storage in prod | **D** (verify) | A console switch; prod not recorded | 1 |

### Additional items

| # | Item | Class | What's needed | Stage |
|---|---|---|---|---|
| X1 | Record the **method** of acceptance (review §10) | **D** | `ensureProfile` stores version and time only | 1 |
| X2 | Material change: renewed consent or acceptance | **A** | The gate asks again on every version change | 1 |
| X3 | Version history of each policy | **A** + **D** | Git holds it; no public archive of earlier versions | 2 |
| X4 | `security.txt` and security@ | **D** | Part of 2.2b | 1 |
| X5 | 18+ / businesses only | **B** | Q19. Default: add it | 1 |

---

## Part 3. Statements in the current pages that aren't true or aren't verifiable

File: `apps/site/src/index.html` unless noted. **U** = untrue today; **V** = not verifiable from the
code, config or a recorded owner check; **P** = true only after a step that hasn't happened in
prod.

| Line | Statement | Why | Kind |
|---|---|---|---|
| 4086, 4146, 4375, 4485, 4542 | Mailing address (`{{mailingAddress}}`) | Renders the placeholder `[PO BOX ADDRESS TO BE CONFIRMED]` (`packages/shared/src/constants/operator.ts:6`) | U |
| 4127 | "uses no analytics" (site) | True; listed so it stays checked | — |
| 4140–4141 | "Every email names Pilotbin as the sender and includes our mailing address and how to unsubscribe" | No waitlist email exists yet; no address; reply-only unsubscribe | V |
| 4142 | "within 10 business days at most" | A manual promise; no tracking | V |
| 4143 | "We keep a record of when and how you agreed" | Partly: a resubmission overwrites the version and page (`site-forms.ts:122–125`) | U (partly) |
| 4150 | Waitlist and contact messages "stored on Google Cloud in Canada" | Firestore is (D-011); prod location unverified; replies and CSV exports live elsewhere (mailbox, laptop); logs may be global | V |
| 4151, 4267 | "If we add any service provider …, we'll update this page" | The mailbox provider behind hello@/support@ isn't named | U |
| 4156 | Waitlist kept "until you unsubscribe" | No unsubscribed state; entries are deleted on request | V |
| 4174 | Profile records whether emails "bounced or been marked as spam" | True (`emailStatus`), only once Resend's prod webhook exists | P |
| 4207–4213 | Managers get low-stock emails | Not in prod until `notifications.enabled` | P |
| 4210 | Emails have "no images or tracking" | No images: code. No tracking: a Resend domain setting, checked on dev's domain only (same domain) | V |
| 4211–4212 | Emails give "our mailing address" | Placeholder | U |
| 4222–4224 | "Pilotbin has no in-app way into your company; we use our own operator tools only …" | No in-app way: true. But the owner can read data in the Firebase console, which isn't logged by Pilotbin (1.6) | V (incomplete) |
| 4229–4230 | Database, **file storage, backups** and server code in `northamerica-northeast2` | Firestore and functions per D-011; Storage region and backup location unverified in prod | V |
| 4239 | "Every request the app sends is checked by Firebase App Check" | Callables: code. Firestore and Storage: a console switch, prod unverified | V |
| 4245–4251 | Stripe: "When a manager subscribes …" | Billing isn't open in prod (`billingCheckout` off, live keys refused, no live account) | P |
| 4255–4256 | Resend "keeps them for 30 days" | Resend's retention depends on its plan; unverified | V |
| 4272–4273 | The app keeps sign-in and the invitation in browser storage | Incomplete: it also keeps the item-list query, reference names (may include supplier names), an import draft, the scanned item, plan choice, a confirm-request audience, removed fields, a "requests seen" time (local and session storage, 1.1/code) | U (incomplete) |
| 4279–4280 | "Stock history and the activity record can't be edited or deleted" | Deleted with the company (D-177); stated absolutely (review 2.4) | U |
| 4282 | "Your account and profile: until you ask us to delete them" | A request can't be fulfilled in prod: the tool refuses `pilotbin-prod` | P |
| 4284 | "A photo you remove is deleted" | Best-effort; a failed delete leaves files (logged); bucket soft delete unverified | V |
| 4293 | "Resend keeps its own copy for 30 days" | Unverified | V |
| 4296–4297 | Stripe keeps invoices "as long as tax law requires" | No live account; the period is unconfirmed (Q8) | V |
| 4300–4302 | Trial records kept "for 3 years after your last trial" | **No expiry or cleanup exists: kept indefinitely** (1.2) | U |
| 4309–4311 | Logs "never what you type, email addresses or passwords"; "Google Cloud keeps them for 30 days" | Our lines: code. Cloud Run request logs hold IP, user agent and URL; `_Required` keeps admin logs 400 days; prod retention unverified | V |
| 4314–4316 | Backup schedule | Owner-checked 2026-11-10 | — (true) |
| 4317–4318 | "If we ever restore one, we delete again everything that was deleted after it was made" | No restore runbook; the step is slice 6, unbuilt | U |
| 4332–4335 | "We check the request, then delete with our own operator tools" | The tools refuse `pilotbin-prod` | U |
| 4338–4340 | Deleting a company "cancels its paid plan at once, with no refund" | True in the tool, but no prod path and no live billing | P |
| 4362 | "We'll answer within 30 days" | No request log or deadline tracking | V |
| 4365 | Complaint to the OPC only | Provincial regulators may apply (review 2.7) | V (lawyer) |
| 4401–4402 | "By creating an account, or tapping 'I agree' …" | True once D-171 is in prod; not if prod is at `10bb914` | P |
| 4422 | "30-day free trial" | Seeded 30; prod config unverified (RELEASE_RUNBOOK §8.1e dry-runs only rate limits and units) | V |
| 4428–4432 | Plans, limits "shown on our pricing page and the app's Billing page", USD/CAD | Billing isn't open in prod; site pricing says "confirmed before launch"; prod plans not seeded until the release | P |
| 4442–4486 | Renewal, cancelling, plan changes, failed payments (Stripe retries ~2 weeks), seller on invoices | Code parts true (7-day grace); the rest are live-Stripe settings that don't exist | P |
| 4470–4471 | GST/HST "added at checkout" where required | Stripe Tax off; registration undecided | U |
| 4474–4476 | "We'll email the company's managers at least 30 days before a new price" | No mechanism | V |
| 4512 | Deletion by emailing support | As 4332 | U |
| 4527–4528 | Liability limited to the last 12 months' payments | Lawyer (review 3.3); zero during the free beta | C |
| `site-forms.ts:15` (consent text) | "We store your email and your answer in Canada" | As 4150 | V |
| `site-forms.ts:17` (consent text) | "It's stored in Canada" | Replies are in the mailbox (provider unknown) | V |

---

## Phase 2 estimate

**Scope:** both pages rewritten from Part 1's facts, with `[DECISION: …]` and `[LAWYER: …]`
placeholders for every B and C item; the consent texts left alone unless the owner asks (a change
is a new consent version); the site test's statement checks updated; `TERMS_VERSION` bumped.

- **Size:** one commit for the pages and tests, one for docs (DECISIONS entry, legal-release.md);
  about half a day of work. The site test (`apps/site/test/page.test.ts`) pins statements and the
  version, so most of the time is matching tests to the new wording.
- **Not in phase 2:** the D items (code or procedures), each its own small task:
  - the trial-claim `expiresAt`, TTL policy and backfill;
  - the waitlist consent history;
  - recording the acceptance method;
  - the breach procedure, `security.txt` and the request log (docs);
  - the restore runbook and deletion tools in prod (slice 6).
- **The bump and the gate:** a new `TERMS_VERSION` (the release date) makes every signed-in user
  see "Before you continue" once on their next visit; new sign-ups agree through the box.
  - **The order:** RELEASE_RUNBOOK §10.2: the site's pages first, then functions (`ensureProfile`
    accepts only the new version), then the web app. New web before new functions would make
    "I agree" fail for everyone.
  - **The gate isn't enforcement:** callables don't check agreement, so someone who never opens
    the app isn't asked.
  - **D-174 never reached prod.** If prod is still at `10bb914`, 2026-11-10 was never in force
    there, and phase 2's version is the first one anyone in prod agrees to.

## What blocks what

**Blocks opening sign-up (Stage 1)**
- **B:**
  - the PO box (2.1b);
  - the Privacy Officer and the mailbox provider (2.1c);
  - sensitive data (2.5b);
  - dental clinics (2.5c);
  - employee requests (2.6b);
  - Quebec (2.7b);
  - backup retention (2.4h);
  - no aggregation (2.8e);
  - 18+ (X5).
- **C:**
  - breach duties (2.2c);
  - which laws apply (2.7a, 2.3f);
  - Pilotbin's role (2.5a);
  - names in history (2.4f, 5.1b);
  - trial hashes (2.4g);
  - CASL consent and alert emails (4a, 4h).
  - The liability cap (3.3) is advisable here too, since the free beta's cap is zero.
- **D:**
  - the incident procedure, security@ and security.txt (2.2b, X4);
  - a request procedure, log and access-request export (2.1d, 2.6e, 2.6f);
  - the deletion tools in prod (2.4c, 3.4g, 5.3h);
  - the restore runbook and a restore drill (5.3g);
  - the trial-claim expiry (2.4g);
  - verifying the cloud settings: Firestore and Storage location, log location and retention,
    bucket soft delete, App Check enforcement, Data Access logs (2.3a, 2.4i, 5.3i);
  - operator access logging and policy (5.3e);
  - the retention schedule and subprocessor register (2.4j, 2.3d);
  - CASL consent history, suppression and one-click unsubscribe, only before the first waitlist
    email is sent (4b, 4d–4f);
  - the acceptance method (X1).
- **A:** everything marked A is ready to state in phase 2.

**Blocks only taking payment (Stage 2)**
- **B:**
  - trial expiry and never-converted companies (2.4e);
  - export after suspension (3.4b);
  - suspension notice (3.5);
  - prices, tax and registration (3.8a, 2.1a);
  - refunds (3.8e).
- **C:**
  - definitions and licence (3.1);
  - representations and indemnity (3.2);
  - the liability cap (3.3);
  - IP and feedback (3.6);
  - confidentiality (3.7);
  - suspension wording (3.5);
  - refunds (3.8e).
- **D:**
  - the live Stripe account and its retries, portal, receipts and seller (3.8b–d);
  - the price-change notice mechanism (3.8f);
  - a public archive of past versions (X3).

**Stage 3 (enterprise):** the DPA, SLA and security pack (review §6); the AI provider (2.8d).

---

## Part 4. Phase 2 (D-186, D-187): the redraft, the release prerequisites, the D items

### 4.1 The owner's decisions (D-186)

- **No lawyer until a trigger** (20 paying customers, the first enterprise customer or DPA
  request, the first customer in a regulated field, a breach or privacy complaint, or targeting
  Quebec). Every C item is in [legal-revisit-with-counsel.md](legal-revisit-with-counsel.md), with
  the position the pages take.
- **No PO box.** `OPERATOR_ADDRESS` = "Ontario, Canada", one constant, used by the pages, the
  contact page and the alert emails. A real address later is a one-line edit.
- **No waitlist or launch marketing email** until a real mailing address and the consent evidence
  (D5) exist.
- **B defaults:**
  - Privacy Officer: the founder, privacy@pilotbin.com;
  - banned data: patient or health records, payment card numbers, government ID numbers;
  - 18+, business use only;
  - Quebec not targeted at launch.
- **The legal operator name** is the one marked placeholder (`OPERATOR_LEGAL_NAME` =
  `[LEGAL OPERATOR NAME]`). The site's and the functions' predeploy checks refuse it for
  `pilotbin-prod`.

### 4.2 What the redraft changed (D-187)

The Part 3 items, each fixed or removed:
- **Stated now, from verified facts:**
  - the Privacy Officer and PIPEDA by name;
  - who the service is for (18+, business);
  - company-provided information and the banned data;
  - providers, including logs and our email provider, with our accountability;
  - security (only safeguards that exist) and breach handling;
  - the full browser-storage list;
  - stock history (kept as the company's history, deleted with the company);
  - access, correction and deletion requests (identity, 30 days with the lawful extension, limits,
    company records, provincial commissioners);
  - changes to the policy.
- **Removed:**
  - the PO box;
  - everything about Stripe and paid billing ("paid plans aren't open yet"; the D-174 billing text
    is held, see 4.4);
  - "operator tools";
  - the restore promise (backups "only to recover from a failure");
  - Resend's 30 days;
  - "private beta" (now "we may limit who can create a company").
- **New in the Terms, each in the counsel list:**
  - who can use Pilotbin;
  - company data defined, with a limited licence;
  - what not to put in;
  - suspension;
  - IP and feedback;
  - confidentiality;
  - a narrow claims clause;
  - the CA$100 liability floor;
  - 30 days' notice to end access where reasonable.
- **Unchanged on purpose:**
  - the waitlist and contact consent wording (`SITE_CONSENT_TEXTS`); a change is a new consent
    version, and goes with D5;
  - `TERMS_VERSION`.

### 4.3 Release prerequisites (the new text must be true on the day)

The legal release (RELEASE_RUNBOOK §10.4) waits for all of these:

| # | Prerequisite | Why (the statement it backs) |
|---|---|---|
| P1 | `OPERATOR_LEGAL_NAME` set (4.5) (**done 2026-11-14, D-193:** 1000750296 Ontario Incorporated) | Both pages, the alert emails; the predeploy checks enforce it |
| P2 | **D1** trial-claim expiry built and deployed | "for 3 years after your last trial, then delete them" |
| P3 | **D2** deletion tools allowed in production | "We check that the request comes from you, delete the data, and tell you when it's done" |
| P4 | **D3** incident procedure adopted (**done 2026-11-14, D-192**) | The breach paragraph (investigate, report on RROSH, 24-month record) |
| P5 | **D4** cloud settings checked, and the text corrected if any differs. **Done 2026-11-13 (owner):** database and bucket in `northamerica-northeast2`; bucket soft delete 7 days (now on the page). Later the same day: PITR 7 days, daily 14, weekly 98; Cloud Logging retention 30 days; **Data Access audit logs OFF** (the pages claim no logging; D8, counsel L26). App Check on Firestore and Storage: **Monitoring mode** (not enforced), 100% of recent requests verified; the page now says only that the app adds a token; enforcing is item 6b. Resend keeps email content, events and logs 30 days on every plan (owner), now on the page. **D4 complete (2026-11-13).** | "file storage, backups … in Ontario, Canada"; "Google Cloud keeps these logs for 30 days"; "a photo you remove … is deleted"; "Every request the app sends is checked by Firebase App Check" |
| P6 | **D6a** a privacy-request procedure and log (**done 2026-11-14, D-192: docs/PRIVACY_REQUESTS.md**) | "We answer within 30 days, or tell you…" |
| P7 | Email alerts on in production (prod checklist step 14), released together | "A company's managers get an email when…" |
| P8 | The release commit sets `TERMS_VERSION` to the release date; order site → functions → web (§10.2) | Everyone agrees again once |

Recommended with it: **D10** (record how each person agreed), since the bump asks everyone again.

### 4.4 The held billing text (Stage 2)

D-174's billing terms and the Stripe privacy text are in commit `4761e75`,
`apps/site/src/index.html`:
- terms 4426–4486 ("Paid plans and billing" to "The seller");
- privacy 4190–4195 (billing data), 4244–4252 (Stripe), 4294–4298 (billing retention).

Restore them, reviewed against the live Stripe account's settings, in the release that opens
payment.

### 4.5 The legal operator name: what's needed

The name a contract and CASL need is the **legal** person or entity behind Pilotbin:
- **Stay a sole proprietor:** the legal name is the owner's own (Sasan Baho), and "operating as
  Pilotbin" needs the business name registered with the Ontario Business Registry. It's online,
  costs about $60 and is renewed every 5 years; check the current fee. Set
  `OPERATOR_LEGAL_NAME = 'Sasan Baho'` once registered, and record the registration in DECISIONS.
- **Incorporate (Ontario or federal):** the legal name is the corporation's (for example
  "Pilotbin Inc."). Set it to that, and the contracts are the corporation's.

Either way it's one line in `packages/shared/src/constants/operator.ts`, then rebuild. The
counsel-list item L23 holds the choice for later review.

### 4.6 The D items: estimate and recommended order

Estimates are working time in this repo, plus the owner's own steps where noted.

| Order | Item | What | Estimate | Blocks |
|---|---|---|---|---|
| 1 | **D4** Cloud settings check (owner, read-only; **done 2026-11-13**) | Firestore location; Storage location and soft-delete; log buckets' location and retention; App Check enforcement on Firestore and Storage; Data Access audit logs. Commands to be given; may change the text | 30 min (owner) | Release (P5) |
| 2 | **D1** Trial-claim expiry (**built, D-188**; deploy by RELEASE_RUNBOOK §14) | `expiresAt` = `lastClaimedAt` + 3 years on every write; a TTL policy on `trialClaims.expiresAt`; an operator backfill for existing claims (dry run, `--apply`); tests (shared, emulator) | 1 commit, half a day | Release (P2) |
| 3 | **D2** Deletion tools in production (D-177 slice 6; **built, D-189**; procedure RELEASE_RUNBOOK §15) | `pilotbin-prod` in `DELETION_PROJECTS` with the prod prompt; a RELEASE_RUNBOOK section (dev cloud check, then a prod dry run); the restore step that re-applies tombstones (docs) | 1 commit, half a day to a day | Release (P3) |
| 4 | **D10** How each person agreed (**built, D-190**) | `termsAcceptedVia: 'signup' \| 'screen'` with version and time; rules and tests | 1 commit, 2–3 hours | Recommended with the release |
| 5 | **D3, D6a, D9** Procedures and registers | Adopt [INCIDENT_RESPONSE.md](../INCIDENT_RESPONSE.md) (**adopted 2026-11-14, D-192**; [PRIVACY_REQUESTS.md](../PRIVACY_REQUESTS.md) written) (owner); a security@ mailbox (owner) and `/.well-known/security.txt` on the site; the privacy-request procedure and a private log; the retention schedule and subprocessor register from Part 1 | 1 commit (docs + security.txt), 2–3 hours, plus the owner's adoption | Release (P4, P6) |
| — | **The release commit** | `OPERATOR_LEGAL_NAME`, `TERMS_VERSION`, DECISIONS | 1 hour | — |
| 6 | **D7** Restore runbook and drill | A drill in a scratch project (never `pilotbin-dev`) that re-applies deletions | Half a day + the owner's drill | Before broad sign-up (review 5.3) |
| 6b | **App Check enforcement** (owner, console) | Firebase console → App Check → APIs → **Enforce** for Cloud Firestore and Cloud Storage, after the release's phone smoke test (prod is in Monitoring mode, 100% of recent requests verified, 2026-11-13). Callables already enforce it in code (`callableOptions`). Then the smoke test again | 15 min + a smoke test | Before open sign-up |
| 7 | **D8** Operator access | Data Access audit logs in prod (owner); `site-forms` export and delete, and `beta-access`, written to `operatorAuditLog`; a one-page access policy | 1 commit, half a day | Before broad sign-up |
| 8 | **D6b** Access-request export | An operator command that gathers one person's data (profile, memberships, site forms, the uid's audit lines per company), counts first | 1 commit, half a day to a day | Before broad sign-up (manual gathering works meanwhile) |
| 9 | **D5** Waitlist consent evidence | Keep the first consent (version, text, page, time) and a history; an `unsubscribed` state kept as suppression instead of deleting; a one-click unsubscribe link for marketing emails | 1–2 commits, 1–1.5 days | **Any marketing email** |
| 10 | Stage 2 | The live Stripe account and its settings (owner); price-change notices; restoring 4.4's text; a public archive of past versions | — | Taking payment |

**Before the legal release:** items 1–5, about 2 days of work plus the owner's steps.
**Before opening sign-up broadly:** add 6–8, about 1.5–2 more days.
