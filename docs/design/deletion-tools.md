# Design note: deleting a company and deleting a user, operator tools first (D-177, approved)

Status: **approved (owner, 2026-11-10): every recommendation in §9 accepted (Q1–Q14); Q1, Q2, Q3
and Q4 are pending legal review.** Q15 was not in the approval; its recommendation is the default
until the owner says otherwise. The prod backup settings (§3.3) differ from what this note assumed.
Slices 1–5 are built (D-177 in DECISIONS has the status; §11 lists what building them
corrected); slice 6 is next, slice 7 stays unbuilt. Read with
[AI_DEVELOPMENT_GUIDE](../AI_DEVELOPMENT_GUIDE.md), [DATABASE_SCHEMA](../DATABASE_SCHEMA.md)
(§2, §3, §10), [SECURITY](../SECURITY.md) (S-4, §11, §14), D-018, D-020, D-024, D-057, D-120,
D-169, D-173, the item-deletion note ([item-deletion.md](item-deletion.md), D-151: the same purge
pattern), and the site-forms operator tool (`functions/src/operator/site-forms.ts`).

---

## 1. What the owner asked for

Before real beta customers, the operator can, on request:

- **(a) delete one company** and everything that belongs to it;
- **(b) delete one user account**;

with no personal data left behind, and nothing else damaged.

Both are operator tools, like `site-forms`: dry run by default, `--apply` with a typed
confirmation, one project named on the command line, and never touching another tenant.

**Not in this task:** a self-serve button in the app (FR-LIFE-03 / FR-LIFE-04).

**Does the design allow it later?** Yes. §8 keeps the deletion engine in `functions/src` as a
module, with the operator commands as thin wrappers. A later `requestCompanyDeletion` /
`deleteMyAccount` callable, with the 7-day grace period and a Cloud Tasks purge, calls the same
engine.

**What exists today:**
- The company `status: 'deletion_pending'`, which the resolver already treats as `blocked`
  (D-120).
- The `deletedCompanies` tombstone, in the schema but not built.
- `recursiveDelete` and Storage prefix deletes, used only by the cloud-check scripts to clean up
  their own throwaway data.
- No deletion callable, no purge job, no item deletion (D-151 is approved but not built).

---

## 2. Inventory: where data about a company or a user lives today

Built collections, from the registry (`packages/shared/src/schemas/registry.ts`), plus Storage,
Auth, logs and backups.

**Kind column:** **T** = tenant data (the company's records; Pilotbin is its service provider).
**P** = personal data about an identifiable person. **T+P** = both.

### 2.1 Under `companies/{cid}`: everything goes when a company is deleted

| # | Path | Kind | Personal data in it |
|---|---|---|---|
| C1 | `companies/{cid}` | T (+P) | the name (may be a person's trade name); `createdBy` uid; `deactivation.by` / `byName` |
| C2 | `members/{uid}` | T+P | **email, displayName**, uid, `invitedBy`, `removedBy` |
| C3 | `invites/{id}` | T+P | **invitee email**, `createdByName`, `acceptedBy`, `revokedBy` |
| C4 | `meta/usage`, `meta/counters`, `meta/importLock` | T | none |
| C5 | `billing/subscription` | T | Stripe customer and subscription IDs (D-178); delete-company cancels the subscription and keeps the customer (§11.4) |
| C6 | `categories`, `locations`, `customFields` | T | none (free-text notes could name people) |
| C7 | `suppliers` | T+P | **contactName, email, phone** (third parties), notes |
| C8 | `items` | T (+P) | `createdByName`, `photo.uploadedBy`, free text (description, custom fields) |
| C9 | `itemCosts` / `costHistory` | T | `updatedBy`, `by` (uids) |
| C10 | `stockMovements` (immutable, S-4) | T+P | **`performedByName`**, uid, `note` (free text) |
| C11 | `purchaseRequests` / `history` | T+P | **requested / ordered / closed / lastReceived `ByName`**, `actorName`, notes |
| C12 | `purchaseOrders` | T+P | `orderedByName` |
| C13 | `confirmRequests` / `requestItems` | T+P | `createdByName`, `cancelledByName`, `answeredByName`, audience uids, message |
| C14 | `importJobs` / `rows` | T (+P) | `createdByName`, `committedByName`; file name; **any cell values** from the sheet |
| C15 | `importTemplates` | T | `createdBy` |
| C16 | `uploadIntents` | T | `createdBy` |
| C17 | `uniq` | T | none (hashes) |
| C18 | `events` | T (+P) | payload holds item names and uids, `audience` uids |
| C19 | `auditLog` (immutable, S-4) | T+P | **`actorName`**, uid, metadata `targetName` (member removed or role changed), `audienceNames` |

### 2.2 Under `users/{uid}`: the person's own records

| # | Path | Kind | Notes |
|---|---|---|---|
| U1 | `users/{uid}` | P | email, displayName, locale, terms acceptance, `companiesCreatedCount`, `lastCompanyId` |
| U2 | `users/{uid}/memberships/{cid}` | P+T | company ID, a snapshot of the company name, role, status |

### 2.3 Global collections

| # | Path | Kind | Notes |
|---|---|---|---|
| G1 | `trialClaims/{v1_e_…, v1_u_…}` | P (pseudonymous) | HMAC of the normalised email and of the uid; kept 3 years by design (D-057) |
| G2 | `rateLimits/{limit}:u:<uid>:…`, `…:c:<cid>:…` | P / T (pseudonymous) | removed by a TTL policy within a day of the window's end |
| G3 | `siteWaitlist/{sha256(email)}` | P | email, the business answer |
| G4 | `siteContactMessages` | P | name, email, message; TTL after 12 months |
| G4b | `siteBookingRequests` (D-203) | P | name, email, business, phone, note; TTL after 12 months |
| G5 | `betaAllowlist/{sha256(email)}` | P | email |
| G6 | `operatorAuditLog` | T (+ the operator's own email) | companyId, operator email, reason |
| G7 | `plans`, `platformConfig` | — | not tenant data, not personal data |
| G8 | `deletedCompanies` | T | the schema's PII-free tombstone; built by this work |

### 2.4 Outside Firestore

| # | Where | Kind | Notes |
|---|---|---|---|
| S1 | Storage `companies/{cid}/items/{itemId}/photos/…` | T (+P) | photos may show people, and are reachable by download URL (SECURITY §6.4) |
| S2 | Storage `staging/{cid}/…` | T | bucket lifecycle rule deletes it after 1 day |
| S3 | Storage `importFiles/{cid}/{jobId}/source` | T (+P) | the uploaded spreadsheet; lifecycle rule deletes it after 30 days |
| A1 | Firebase Auth user | P | email, password hash or the Google link, sign-in metadata. No custom claims (D-024) |
| L1 | Cloud Logging | P (pseudonymous) | uid and companyId on structured lines (the logger strips emails and payloads); `_Default` keeps 30 days |
| L2 | Cloud Tasks payloads (import commit) | T | companyId and jobId; minutes |
| B1 | Firestore PITR and scheduled backups | all of the above | planned (SECURITY §14, ENVIRONMENT_SETUP §8). **Which are enabled in prod I couldn't check (no cloud access)** |
| X1 | Exports | T | nothing stored (D-173): the file lives only on the manager's device |
| E1 | Auth emails (verification, reset) | P | sent by Firebase; no copy in our data |

**Not built, so nothing to delete yet:** `notifications`, `notificationPreferences`,
`notificationDeliveries`, `users/{uid}/devices`, `exportJobs`, `billingEvents`, `itemDeletions`.
The coverage test in §7.4 makes them join the tables when they are built.

---

## 3. Delete, anonymise or keep, and why

### 3.1 Deleting a company

| What | Action | Why |
|---|---|---|
| Every document under `companies/{cid}` (C1–C19), including `auditLog` and `stockMovements` | **Delete** | It is the company's data and the company asked. S-4 forbids *ordinary* deletes; this is the second deliberate exception, after D-151, fenced the same way (§4.6). |
| Storage S1–S3 under `{cid}/` | **Delete** | Photos and sheets are tenant data, and may be personal. |
| `users/{uid}/memberships/{cid}` for every member, active or removed | **Delete** | Otherwise the company name stays in each person's list. |
| Each member's Auth user and profile | **Keep** | They are people, not the company. They may belong to other companies, and can ask separately (§3.2). |
| The creator's `companiesCreatedCount` | **Lower by 1** (never below 0) | D-057 returns the slot at deletion. **Q8.** |
| `trialClaims` | **Keep** | D-057: the slot comes back, the trial does not. **Q2.** |
| `rateLimits` with `c:<cid>` | **Leave to TTL** | Gone within a day; only a counter. |
| `deletedCompanies/{cid}` | **Create** and keep | PII-free tombstone: no reuse of the ID, a record that it happened, and the list a backup restore must re-apply (§3.3). |
| `operatorAuditLog` entry | **Create** and keep | The durable record of the deletion. It holds no personal data of the company's people (§5.6). |
| `operatorAuditLog` entries for earlier operator actions on this company | **Keep** | No personal data (companyId, the operator's email, reasons). **Q11:** reasons become codes from now on. |
| Logs, backups | **Age out** | §3.3. |

### 3.2 Deleting a user

| What | Action | Why |
|---|---|---|
| Auth user | **Delete** (refresh tokens revoked with it) | The account. |
| `users/{uid}` and `memberships` | **Delete** | Pilotbin's own record of the person. |
| `companies/*/members/{uid}` | **Mark `removed`** as `removeMember` does, then **replace email and displayName** with a placeholder | The member document keeps the history readable and the uid known as a removed member. The email isn't needed for anything after removal. |
| Pending `invites` *to* their email | **Revoke and replace the email** | **Q14** (finding them across companies). |
| Name snapshots in each company's history (C8, C10–C13, C19 `actorName`, `targetName`, `audienceNames`, `deactivation.byName`) | **Keep by default; anonymise on request** | **Q1, needs legal input.** D-020 designed these snapshots so history survives user deletion. They are the company's record of who did what. Anonymising rewrites immutable records (an S-4 update exception). |
| Free text that may name them (notes, messages, sheet cells, descriptions) | **Keep** | The company's content. It can't be found reliably, and is deleted with the company. |
| `siteWaitlist`, `siteContactMessages`, `siteBookingRequests`, `betaAllowlist` by their email | **Delete** | Same person; `site-forms --delete` already does the first three. **Q9.** |
| `trialClaims` | **Keep** (keyed hashes, 3 years) | D-057's protection against repeat trials. **Q2.** |
| `rateLimits` `u:<uid>` | **Leave to TTL** | Within a day. |
| Companies where they are the last active manager | **Refuse** unless they are the only active member and the operator also deletes that company | §4.3. **Q7.** |
| Audit record | `operatorAuditLog` entry with no uid or email; each affected company gets `member.removed` with actor Pilotbin | §5.6. |

### 3.3 Backups, PITR and logs (both kinds of deletion)

- **Backups:** data deleted from the live database stays in PITR (up to 7 days) and in scheduled
  backups for their retention.
  - Restoring a backup would bring deleted companies and users back.
  - The restore runbook must re-apply every deletion recorded since the backup's time: the
    `deletedCompanies` tombstones, and the `operator.user_deleted` entries (which name affected
    companies, not the person; the user part is re-run by the operator from the request).
  - **Q3.**
- **Prod's actual settings (checked by the owner, 2026-11-10):** point-in-time recovery on
  (7 days); a daily backup kept 14 days; a **weekly backup (Sundays) kept 98 days**; database
  delete protection **off** (to be turned on). This note assumed 35 days or less: the 98-day weekly
  retention must be shortened or disclosed in the privacy policy (pending legal review, with Q3).
- **Since 2026-11-14 (D-194), prod's weekly backup is kept 28 days**, and the one older weekly
  backup was deleted, so deleted data leaves prod's backups within 28 days. `pilotbin-dev` differs
  on purpose: one Monday weekly backup kept 45 days, test data only.
- **Logs:** Cloud Logging lines carry uids and companyIds for 30 days, then age out. Editing logs
  is neither possible nor proposed. **Q4.**

---

## 4. The cases

### 4.1 A user who belongs to one company (not its last manager)
1. In one transaction per company:
   - member → `removed`, with `removedBy: 'operator'` and a placeholder email and name;
   - mirror deleted;
   - `meta/usage.activeMemberCount − 1`;
   - `member.removed` audit entry, actor Pilotbin, with no `targetName`.
2. Delete the person's site-form and beta-allowlist entries.
3. Delete the Auth user.
4. Recursively delete `users/{uid}`.
5. Verify (§5.7), and again after one hour (§4.7).

### 4.2 A user in several companies
- The same per-company transaction for each membership, each independent and idempotent by state.
- The dry run lists each membership's role and status as counts, with the company IDs, never the
  company names (**Q12**).

### 4.3 The last manager of a company
- **The only active member:**
  - refused unless the operator adds `--delete-sole-companies`;
  - that flag runs the company deletion (§5) for exactly those companies first, each with its own
    confirmation;
  - only then does the user deletion go ahead.
- **Other active members:**
  - refused, printing how many other active members there are;
  - the company must promote another manager first, through its own members page;
  - the tool never promotes anyone. (PRODUCT_SPEC: a company always has an active manager.)
- **Q7.**

### 4.4 A company with running imports or open orders
- **Imports:**
  - `--apply` is refused while an import is `committing` and made progress in the last 15 minutes
    (`progressAt`). Its Cloud Tasks chain would keep writing.
  - Any other open job (`uploaded` … `preview_ready`, `paused`, or a stalled commit) is cancelled
    in the fence transaction (`cancelled`, lock freed). Its source file goes with the Storage phase.
  - The fence sets `deletion_pending`, which every callable resolves to `blocked`. Slice 2 confirms
    from the code that the commit task re-checks entitlement each chunk; if it doesn't, the refusal
    above becomes "refuse every committing job".
- **Open restock requests, orders and confirm requests:** deleted with the rest. Nothing has left
  Pilotbin (no supplier emails, no notifications dispatcher), so nothing needs cancelling outside.
- **Pending invites:** deleted. Their links then fail as "invite not valid".

### 4.5 A deactivated company
- Treated like an active one: the fence replaces `deactivated` with `deletion_pending`.
- The mirrors (which carry `companyStatus: 'deactivated'`) are deleted like any other.
- An operator-suspended company can also be deleted. The suspension is stored on the subscription,
  which is deleted with it.

### 4.6 A company whose members still have other companies
- Only this company's mirror is removed from each member.
- Their profiles, Auth users, other memberships and `lastCompanyId` stay. A `lastCompanyId` that
  points at the deleted company already falls back to the list, as for a removed membership.
- The tool doesn't read or print anything about their other companies; the dry run counts mirrors
  only.

### 4.7 A token that is still valid after the user's deletion (found in the code)
- `deleteUser` revokes refresh tokens, but an ID token stays valid for up to one hour.
- `ensureProfile` *creates* `users/{uid}` when it is missing
  (`features/profile/service/ensure-profile.ts`). A tab left open could recreate an empty profile.
- **Mitigations:**
  - order the steps Auth first, then Firestore;
  - the tool prints "run `--verify` again after HH:MM";
  - slice 5 hardens `ensureProfile`: it refuses when the Auth user no longer exists (one Auth read
    per call, which is once per sign-in).
- Memberships can't come back: rules and callables require an active member document.

---

## 5. Safety

### 5.1 Commands (thin bins over the engine, §8)
```
pnpm delete-company --project <id> --company <cid> --reason <code> [--apply | --verify] [--requester <email>]
pnpm delete-user    --project <id> (--email <email> | --uid <uid>) --reason <code> [--apply | --verify] [--delete-sole-companies]
```

### 5.2 Guards
The site-forms and operator guards (`guards.ts`), checked before any network call:
- **`--project`:**
  - required, named in full, never an alias;
  - a new allowlist `DELETION_PROJECTS`: dev first, prod added by a deliberate change in slice 6
    (**Q13**);
  - a `demo-*` project only on the emulator.
- **Credentials:** a key file (`GOOGLE_APPLICATION_CREDENTIALS`) is refused, as is any emulator
  variable when the target is the cloud.
- **`--company`:** must pass `companyIdSchema` (32 hex characters).
- **Every path and Storage prefix** is built as `companies/${cid}/`, with the trailing slash.
  - Company IDs are fixed-length, but the slash makes a prefix collision impossible anyway.
  - **Nothing runs a collection-group delete. Nothing deletes outside the company's subtree and
    prefixes, or a global document named by key.**
- **`--apply`:** needs an interactive terminal. The tool prints the running identity
  (`Running as …`).
- **`--reason`:** a code: `owner_request`, `user_request`, `test_data`, `abuse` (**Q11**).
  The request itself (the email thread) stays outside Pilotbin.

### 5.3 The dry run (the default): counts only
- **Company:**
  - per collection and subcollection: document counts (`count()` aggregation, about one read per
    1,000 documents);
  - per Storage prefix: file counts and bytes;
  - members: active and removed, by role;
  - how many members belong to other companies;
  - open imports by status;
  - open requests, orders and confirm requests;
  - subscription status;
  - whether the company is deactivated or suspended.
- **User:** whether each of these exists:
  - the Auth user (and which sign-in providers);
  - the profile;
  - memberships by role and status, with the company IDs, flagging any where they are the last
    manager and how many others are active there;
  - site waitlist, contact messages, beta allowlist entry.
- **`--requester <email>`** (company deletion, **Q6**): prints only "the requester is / is not an
  active manager of this company".
- **Never printed:** a person's name, an email (other than echoing the requester's yes/no), a note,
  an item name, a supplier's details.
  - The company name is not printed either unless the owner chooses so in **Q12**.
  - A test seeds recognisable names and emails and asserts none appears in the output.

### 5.4 Typed confirmation (`--apply`)
1. The tool shows the dry run again.
2. The operator types `delete <first 8 characters of the ID>`: the company ID, or the uid for a
   user.
3. On `pilotbin-prod`, a second prompt: type the project ID.
4. Anything else: "Not confirmed. Nothing was deleted." and exit 1.

### 5.5 Order of work, idempotent and resumable

**Company:**
1. **Fence (one transaction, reads before writes):**
   - re-read the company, members, `meta/importLock` and open jobs;
   - refuse a busy commit (§4.4);
   - set `status: 'deletion_pending'` and `deletion: { requestedBy: 'operator', requestedAt,
     scheduledFor: now }`;
   - cancel the other open jobs;
   - lower the creator's `companiesCreatedCount` (**Q8**), skipped if the profile is gone;
   - create `deletedCompanies/{cid}` with `{ status: 'purging', requestId, reasonCode, deletedAt,
     phase: 'mirrors', counts: {}, lastProgressAt }`;
   - write the `operator.company_deleted` operator audit entry.

   From here the company is `blocked` for every callable and can't change. A re-run finds the
   tombstone and **resumes**; it never fences twice.
2. **Purge**, phase by phase, the phase name checkpointed in the tombstone after each:
   1. `mirrors`: page through `members` and delete `users/{uid}/memberships/{cid}` for each. This
      runs **before** members go, so no uid list is ever stored.
   2. Then each subcollection, through `recursiveDelete` (BulkWriter), most personal first: `invites`,
      `members`, `confirmRequests`, `purchaseRequests`, `purchaseOrders`, `importJobs`,
      `importTemplates`, `uploadIntents`, `events`, `itemCosts`, `stockMovements`, `items`,
      `suppliers`, `categories`, `locations`, `customFields`, `uniq`, `meta`, `billing`.
   3. `auditLog` last of the collections, so a crash leaves the record of what happened for as long
      as possible.
   4. The company document.
   5. Storage: `companies/{cid}/`, `staging/{cid}/`, `importFiles/{cid}/`, with `deleteFiles({
      prefix })` page by page.
   6. Tombstone → `{ status: 'done', finishedAt, counts }`.
3. **Every step is idempotent:**
   - deleting a missing document or file does nothing;
   - each phase re-queries from its start on a re-run;
   - nothing is ever *created* by the purge except the checkpoint.

**User:**
1. A refusal check: last-manager cases (§4.3).
2. Per company, the membership transaction (§4.1), idempotent by the member's `status` and a
   placeholder already in place.
3. Site forms and the allowlist, in one transaction.
4. Auth `deleteUser`; an already-deleted user counts as done.
5. `recursiveDelete(users/{uid})`.
6. The `operator.user_deleted` audit entry.

A re-run after a crash repeats the steps that aren't done yet. Each one checks the state first.

### 5.6 The audit record: no personal data
- **`operatorAuditLog` `operator.company_deleted`:**
  - `{ companyId, reasonCode, counts per phase, operatorEmail (the operator's own identity, as for
    every operator action), requestId, createdAt }`;
  - the company's own `auditLog` is gone with the company, so this and the tombstone are the record.
- **`operatorAuditLog` `operator.user_deleted`:**
  - `{ reasonCode, companies: [companyIds affected], counts: { memberships, siteEntries,
    allowlist }, soleCompaniesDeleted: [companyIds], operatorEmail, requestId, createdAt }`;
  - **no uid and no email**: the entry can't be linked back to the person;
  - each affected company keeps a `member.removed` entry (actor Pilotbin) with the uid that already
    runs through its history, and no name.
- **Schema change:** `operatorAuditLog`'s action list gains both actions. Its `reason` field
  becomes `reasonCode` for these actions only (**Q11**).

### 5.7 Verification (`--verify`): read-only; exits 0 only when clean
- **Company:**
  - the company document is absent;
  - `listCollections()` under it is empty;
  - the three Storage prefixes hold 0 files;
  - no mirror for the company. Without a new index this means scanning `users` and getting each
    `memberships/{cid}`: one read per user, fine at beta scale (**Q14**);
  - the tombstone is `done`;
  - the `deletion_pending` state is gone with the document.
- **User:**
  - Auth `getUser` is not found;
  - `users/{uid}` absent, with no subcollections;
  - in each listed company, the member is `removed` with placeholders;
  - no waitlist, contact or allowlist entry for the email;
  - run again an hour later for §4.7.
- **Output:** counts only, as for the dry run.

### 5.8 Rate, batch and size limits
- **Writes:**
  - BulkWriter with its default ramp (500 operations a second, growing by 50% every 5 minutes, the
    500/50/5 rule);
  - `--max-writes <n>` caps it, default 500 a second;
  - transactions stay far under 500 writes (the fence touches the members of one company, at most
    the plan's member limit).
- **Storage:** deletes in pages of 1,000, 10 at a time.
- **Auth:** one call per user.
- **Size:**
  - a company of 5,000 items and 200,000 movements is about 210,000 deletes: about 7 minutes at
    500 a second, about $0.03 in delete cost;
  - the script on the operator's machine has no function time limit, which is one reason it runs
    there (§6).
- **A crash halfway (network, laptop closed):**
  - the company stays `blocked`, invisible in lists (mirrors go first), with orphan documents under
    it;
  - re-running the same command resumes from the tombstone's phase;
  - `--verify` shows what is left.

---

## 6. Where it runs, and permissions

**Where:** an operator script on the owner's workstation, built into `scripts/operator/dist`
like site-forms.

**Why not the alternatives:**
- **Not a callable:** D-024 allows no admin role or admin callable.
- **Not a scheduled job:** nothing should delete on a timer without a person's confirmation.
- **Not a Cloud Tasks purge (yet):**
  - the script has no 9-minute or 60-minute limit to work around;
  - the operator watches progress and confirms interactively;
  - nothing new is deployed, so there is no new remote attack surface.
- **What changes for self-serve later:** a callable and a task-driven purge run the same engine
  with a checkpoint per task (D-151's runner).

**Permissions (Application Default Credentials, no keys, SECURITY §11):**
- Firestore read, write and delete (`roles/datastore.user`);
- Storage object delete on the default bucket (`roles/storage.objectAdmin`, bucket-scoped);
- Firebase Auth admin (`roles/firebaseauth.admin`).

For the beta, the owner's own account already has these. **Q13** proposes a dedicated operator
service account used only by impersonation once the beta grows.

**Tests**, following the owner's rule: no heavy suites run locally; they run in CI.

| Test | Suite | Where it runs |
|---|---|---|
| **Coverage:** every registry collection under `companies/{cid}` appears in the company purge's phase table, and every global collection is classified (delete by key / keep / TTL). A new collection without a rule fails. | functions unit | CI `checks` (every push) |
| Arguments, guards (projects, key file, emulator variables, TTY), and the typed confirmation | functions unit | CI `checks` |
| No personal data in the output: seeded names and emails never appear in dry-run, apply or verify output | functions unit (fake Firestore) | CI `checks` |
| Engine with fakes: phase order, resume from each phase, idempotent re-run, the fence refusals (busy import, last manager) | functions unit | CI `checks` |
| **Emulator** (Firestore, Auth, Storage), one seeded company with every collection, photos and an import file: delete → verify clean | emulator suite, a new group | CI nightly / on demand (D-172) |
| Same, **tenant isolation:** a second company and a second user are byte-for-byte unchanged (hash of every document and file before and after) | emulator suite | CI nightly / on demand |
| A crash after each phase (fault injection), then resume → clean | emulator suite | CI nightly / on demand |
| User cases 4.1–4.3 and 4.6, the token after deletion (§4.7, with slice 5) | emulator suite | CI nightly / on demand |
| `cloud-check-deletion`: on `pilotbin-dev`, creates throwaway users and a company with data and a photo, runs both tools with `--apply`, then `--verify` | operator script | run by the owner (RELEASE_RUNBOOK) |

**Mutation checks** to run when built:
- drop the trailing slash on a prefix;
- skip the mirrors phase;
- fence after the purge instead of before;
- print a name in the dry run;
- delete a member's whole other company;
- skip the last-manager refusal.

---

## 7. Shared pieces (for slices 1–2)

### 7.1 The deletion table in `packages/shared`
For every registry entry: `kind: 'tenant' | 'personal' | 'both'`, plus the action on company
deletion and the action on user deletion (`delete`, `delete_by_key`, `anonymise`, `keep`, `ttl`,
`none`).

### 7.2 One delete path per immutable collection
`stockMovements` and `auditLog` are deleted only through `recursiveDelete` of their collection
under a company with a `deletedCompanies` tombstone in state `purging`.

The fence works like D-151 §7:
- an ESLint import restriction;
- a source scan that finds no other delete of those collections.

### 7.3 SECURITY S-4
S-4 gains: "except deleting a whole company (D-177), after its fence and tombstone".

### 7.4 Coverage, as §6's first test
A collection added later without a deletion rule fails CI: `notifications`, `usageMonths`, and so
on.

---

## 8. Slices (each its own commit, in order)

| # | Slice | Deploys | Release risk |
|---|---|---|---|
| 1 | **Shared:** the deletion table (§7.1) and its registry coverage test; `operatorAuditLog` gains the two actions and `reasonCode`; the `deletedCompanies` schema and registry entry (deny-all rules, matrix test) | rules (one deny-all match) | **Low.** A rules deploy that adds a deny. |
| 2 | **Engine, read-only:** the company dry run and `--verify` (counts, the no-personal-data test, guards, `DELETION_PROJECTS` = dev only) | none (operator build) | **None.** Read-only. |
| 3 | **Company `--apply`:** the fence, purge phases, Storage, tombstone, resume, the S-4 fence and source scan; emulator group; `cloud-check-deletion` (company half) | none (operator build) | **Medium.** Destructive, dev only. Proof: the cloud check on dev, and isolation in CI. |
| 4 | **User:** dry run, `--apply`, `--verify` (memberships, placeholders, invites per Q14, site forms, allowlist, Auth, profile, `--delete-sole-companies`); emulator cases | none | **Medium.** Destructive, dev only. |
| 5 | **Hardening:** `ensureProfile` refuses when the Auth user is gone (§4.7) | functions (one callable) | **Low–medium.** Every sign-in passes through it: one extra Auth read. Emulator tests, then dev. |
| 6 | **Production (built 2026-11-13, D-189):** add `pilotbin-prod` to `DELETION_PROJECTS` (Q13); a RELEASE_RUNBOOK section (dev cloud check first, then a prod dry run with nothing applied); the backup-restore step that re-applies tombstones (Q3) | none | **Process.** First prod use only on a real request, with `--verify` after. |
| 7 | **Only if Q1 says anonymise:** a fenced rewrite of a uid's name snapshots in one company (`--anonymise-names`), a second S-4 exception (updates, not deletes) | none | **Medium–high.** Rewrites immutable history; needs its own mini-design. |
| — | **Later, not this task:** the self-serve buttons (FR-LIFE-03/04) on the same engine, with grace, re-authentication and a Cloud Tasks purge (Phase 8). The privacy text for all of this goes with the legal release (D-174). | | |

---

## 9. Questions for the owner (recommendations in bold)

1. **Name snapshots after a user's deletion** (movements, audit, requests, confirm answers, item
   creator). **Keep the uid and name by default.**
   - They are the company's record of who did what, and D-020 designed them to survive deletion.
   - Always remove the email from members and invites.
   - Offer anonymisation ("Former member") only when the company agrees, or a lawyer says the
     request requires it (slice 7). *Needs legal input (PIPEDA, Quebec Law 25: who is the
     controller of employee activity records, the company or Pilotbin).*
2. **Trial claims after deletion** (keyed hashes of the email and uid, kept 3 years, D-057).
   **Keep**, and say so in the privacy policy (already a Phase 10 item). *Legal check that the
   abuse-prevention purpose justifies keeping them after an erasure request.*
3. **Backups and PITR.** **PITR 7 days and scheduled backups kept ≤ 35 days**; the privacy policy
   says deleted data leaves backups within that time; a restore re-applies tombstones and logged
   deletions. *Owner to confirm which backups are enabled in prod (I couldn't check), and legal to
   confirm the wording.*
4. **Logs** (uid and companyId for 30 days). **Let them age out**; mention it in the privacy
   policy. No log edits.
5. **A grace period for operator deletions?** FR-LIFE-03 gives the self-serve flow 7 days.
   **No grace for the operator tool:** it acts on a verified request after a dry run. The requester
   is told to export first (the export works in read-only).
6. **Verifying the requester.** **Company deletion only on request from the email of an active
   manager of that company**, checked with `--requester` (yes/no only). **User deletion only from
   the account's own email.**
7. **The last manager.** **Refuse while other active members exist. The company promotes someone
   first; the tool never promotes.** If they are the only member, the company is deleted too, only
   with `--delete-sole-companies` and its own confirmation.
8. **The company slot.** **Return the creator's slot** on operator deletion, as D-057 does for
   self-serve. The trial is never returned.
9. **Site forms and the beta allowlist** on user deletion. **Delete them**: same person, same
   request. Removing the allowlist entry also closes their closed-beta access.
10. **Supplier contacts and free text** (third-party names in suppliers, notes, sheet cells).
    **Deleted with the company; kept on a user's deletion** (the company's content, not findable
    reliably).
11. **Reasons as codes.** **Codes only** (`owner_request`, `user_request`, `test_data`, `abuse`)
    for these actions; the request's details stay in the email thread, outside Pilotbin.
12. **Printing the company name in the dry run** (it may be a person's trade name). **Don't print
    it.** Confirm the target by its ID, which the requester's app URL shows, plus the `--requester`
    check.
13. **Production access.** **The owner's own ADC for the beta, with `pilotbin-prod` added to a
    deletion-only allowlist in slice 6.** Move to an impersonated operator service account with
    only the three roles in §6 before more than one person operates.
14. **Finding mirrors and invites across companies** without a new index. **Scan at beta scale:**
    one read per user for mirrors; invites to the person's email are found by scanning each
    company's `invites` (at most 20 a day per company). Add a collection-group index only when
    counts grow. A new index needs your approval anyway.
15. **Keeping `deletedCompanies` and `operatorAuditLog` entries.** **Indefinitely.** They hold no
    personal data and are what a backup restore needs.

---

### 9.1 The owner's answers (2026-11-10)
- **Q1–Q14: every recommendation accepted, as written.**
- **Pending legal review:** Q1 (names in history), Q2 (trial claims), Q3 (backups; now with prod's
  98-day weekly backup, §3.3), Q4 (logs). Until then the recommendations stand; slice 7 stays
  unbuilt.
- **Q15** was not in the approval: the recommendation (keep tombstones and operator entries
  indefinitely) is the default until the owner decides.

---

## 10. Risks
- **R-1** Data stays in backups, PITR and logs for their retention (§3.3, Q3, Q4).
- **R-2** A deletion is irreversible once the fence commits; only a backup restore brings it back.
  The dry run, the typed ID, the prod project prompt and the requester check are the guard.
- **R-3** Free text can hold names the tool can't find (§3.2).
- **R-4** The S-4 exception is a permanent attack surface, kept to one fenced path (§7.2).
- **R-5** Until slice 5, a still-valid token can recreate an empty profile within the hour (§4.7);
  the second `--verify` catches it.

---

## 11. What building slices 1 and 2 corrected (2026-11-10)
1. **The Storage prefixes already existed.** `companyStoragePrefixes` (shared `constants/photos`,
   used by the cloud checks) is reused instead of a second helper. It now refuses anything but a
   company ID, and a test checks it covers every company folder in `storage.rules`.
2. **Adding operator actions widened an existing type.** `SubscriptionAction` was "every operator
   action except the migration", so the deletion actions became subscription changes by default.
   It now names its three actions.
3. **The functions test kit's fake Firestore can't list collections or documents, or project
   fields.** The tool reads through a small read-only port (`DeletionReader`): the Admin SDK in the
   bin, an in-memory fake in the unit tests. Member documents are read with a projection of
   `role` and `status`, so no email or name is fetched at all.
4. **`--reason` is needed only by `--apply`.** The dry run accepts it (and says when it is missing);
   `--verify` refuses it.
5. **The dry run counts mirrors per member** (one read each), not by scanning every user; only
   `--verify` scans (§5.7), because after a purge there are no members left to ask.
6. **Nested subcollections come from the registry,** and their parents are listed with
   `listDocuments`, which also returns parents that no longer exist: rows under a deleted import job
   are still counted.
7. **Open imports include `paused`** (a stopped commit holds its place until resumed or cancelled).
8. **The bucket name is assumed** to be `<project>.firebasestorage.app`, with `--bucket` for an
   `appspot.com` bucket of the same project; not checked against dev (no cloud access).
9. **Tenant paths stay in `core/repo.ts` (D-047's lint rule).** The tool's port takes paths, and
   only `repo.ts` may write `companies/…`. It gains `jobCompanyPath(cid)` (validated, next to
   `jobCompanyDoc`, which now uses it); the tool builds every path from it.

### 11.1 What building slice 3 corrected (2026-11-10)
10. **Which reasons need a requester.** §5 didn't say. `owner_request` and `user_request` (a
    customer's request) need `--requester`, and it must be an active manager (Q6); `test_data` and
    `abuse` don't. A resume doesn't check again (it was checked when the deletion started).
11. **The bucket is read, not assumed** (owner): from `firebase/web-apps.json` in the cloud; a
    `--bucket` that differs is refused, and with no entry `--bucket` is required. The emulator uses
    `<project>.appspot.com`.
12. **The prod project prompt (§5.4) comes with slice 6.** Production is refused before any network
    call, so a second prompt for it would be unreachable code until then.
13. **"Busy" import, exactly:** status `committing` and the latest of `progressAt`, `committedAt`,
    `updatedAt` within 15 minutes. Every other unended job (open, paused, a stalled commit) is
    cancelled in the fence (its chunk stops when the job is no longer committing, and a blocked
    company pauses a chain anyway).
14. **`deletion.requestedBy` is `'operator'`** in the company document's uid-shaped field (the
    schema accepts it), with `accessMode: 'blocked'` and `version + 1`.
15. **The cloud check seeds with the Admin SDK,** not the callables: no App Check token is needed,
    and it uses the deletion tools' own guard. Isolation is proved on real data by deleting one of
    two throwaway companies that share a member and fingerprinting the other.
16. **The source scan also allows `check-sweep.ts`,** the cloud checks' leftover sweep.

### 11.2 What building slice 4 corrected (2026-11-10)
17. **The placeholders:** `deleted-member@deleted.invalid` and `Former member` (shared
    `DELETED_MEMBER_EMAIL`, `DELETED_MEMBER_NAME`); both pass the member and invite schemas, and an
    `.invalid` address can never be verified.
18. **Memberships are found by scanning every company's `members/{uid}`** (Q14), not the person's
    mirrors, so a missing mirror can't hide a membership.
19. **Only an active membership gets `member.removed`.** An already-removed one is scrubbed and its
    mirror deleted, with no new audit entry.
20. **Every invite to the email is scrubbed,** whatever its status (Q1: always remove the email);
    pending ones are also revoked and `pendingInviteCount` lowered.
21. **The operator entry is written before the account and profile are deleted.** A crash between
    the two, then a resume, can write a second entry; never none. (A uid-derived entry ID would
    have linked it to the person.)
22. **`--email` with no account can't find the person** (the uid comes from Auth): the tool points
    to `pnpm site-forms --delete` for a waitlist or contact entry. `--verify` takes `--uid` and
    `--email` together, because once the account is gone each is needed for its own checks.
23. **For a sole company with a customer's reason,** the person's own email is passed to the
    company tool as the requester (they are its active manager).

### 11.3 What building slice 5 corrected (2026-11-10)
24. **The check runs only when a profile would be created,** not on every call. A deleted user's
    profile is already gone, so their call always reaches that branch; every sign-in of an existing
    user skips it. **Cost:** one Firebase Auth Admin lookup (`getUser`) per profile creation, that
    is once per new account (and once more if its profile was deleted); no Firestore read. Auth
    lookups aren't billed per call. §4.7's "one Auth read per call, which is once per sign-in"
    overstated it.
25. **The refusal is the existing `UNAUTHENTICATED`** (detail `account_deleted`), so no new error
    code reaches shared or the web app. A failing Auth lookup (other than "not found") fails the
    call: never a profile on doubt.
26. **The web app does not sign out on it, deliberately (owner, 2026-11-10).** `AuthProvider`
    swallows every `ensureProfile` error; the Firebase SDK signs a deleted user out within the hour,
    when their revoked refresh token fails. A sign-out on every `unauthenticated` error could sign
    out real users during an App Check failure. **Not built.** If it is ever added, it reacts only
    to the `account_deleted` detail.
27. **`createCompany` also creates a missing profile** (in its own transaction), and §4.7 missed
    it. **Built (owner, 2026-11-10):** the same check, in the same place in its logic: only when
    there is no profile, just before its writes (after every other refusal, so their order is
    unchanged), the same `UNAUTHENTICATED` / `account_deleted`, nothing written. No extra cost for
    an existing profile. The check is one shared function, `core/accounts.ts`.
28. **The runtime service account needs Auth read access.** The functions run as the default
    compute account; without `firebaseauth.users.get` the check would fail every first sign-in.
    The release grants `roles/firebaseauth.viewer` first (CLOUD_DEV_RUNBOOK §68, RELEASE_RUNBOOK
    §13), approved by the owner.
29. **The cloud check's seed broke D-008's guard** (found by CI, 2026-11-10): it wrote
    `stockMovements` directly. It now writes schema-valid movements through `createMovement`, in a
    context verified from its seeded manager's member document (`withCompanyContext`), and its
    items have real auto IDs. The guard is unchanged; the list of `createMovement` callers gains
    the cloud check (it passes usage, like every caller). The lesson: run the full unit suite
    (`pnpm -w test`), not only the touched folders, since source-scan guards live elsewhere.

### 11.4 Deletion with Stripe (D-178 slice 5, 2026-11-10)
30. **delete-company cancels the subscription immediately** (no proration, no refund) through
    Stripe's API, after the fence and before the purge, and **keeps the Stripe customer** with its
    invoices as tax records (the period is the accountant's to confirm); only the customer's
    `metadata.companyId` is cleared. The dry run says both, without an ID. The key is the
    project's own `STRIPE_SECRET_KEY`, read from Secret Manager with the operator's credentials
    (never a file); a live key is refused until billing slice 4.
31. **No tombstone checkpoint** (the billing note's §17 had one). Both calls are safe to repeat
    (an ended subscription is `already_ended`, a missing one `missing`), so they run on every
    `--apply`, a resume included, until Stripe has answered. If Stripe can't be reached or
    refuses, the tool stops **before deleting anything**, the company stays fenced, and the same
    command finishes the job. Once the purge has taken `billing/subscription`, a resume has no IDs
    and skips Stripe.
32. **`stripeCustomers/{customerId}` stays** (the deletion table already said `keep`; the billing
    note's §17 said it went with the purge): it maps a kept customer to a tombstone, holds no
    personal data, and makes a late Stripe event `company_gone` rather than `unknown_customer`.
33. **"Refuses while a subscription is live" was never built.** It belonged to billing slice 4,
    which waits for the legal review; slice 5's cancel replaces it, so there was nothing to remove.
34. **delete-user doesn't touch Stripe.** For each surviving company that pays and where the person
    was a manager, the dry run and `--apply` say the billing email may be theirs, for a remaining
    manager to change in Manage billing (§17).
35. **The cloud check** gives company A a real **sandbox** subscription (Stripe's test card token
    `pm_card_visa`, the `starter_monthly` price) and checks that deleting A cancelled it and kept
    the customer without our company ID; it deletes its own sandbox customer when it cleans up.
    So it now needs CLOUD_DEV_RUNBOOK §70's Stripe test setup, and the operator needs
    `secretmanager.versions.access` on `STRIPE_SECRET_KEY`.

