# Pilotbin — Security Design

Status: **Draft v0.1 (2026-10-18) — design only. No rule, function, or control below has been implemented or tested.** Rule snippets are **untested sketches** to communicate intent; they must be rewritten and covered by emulator tests in Phase 1+ before anything relies on them.
Related: [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [TEST_STRATEGY](TEST_STRATEGY.md) · [DECISIONS](DECISIONS.md)

---

## 1. Security objectives and invariants

Numbered so tests and reviews can cite them.

| # | Invariant |
|---|---|
| **S-1** | **Tenant isolation:** a user can read/write only data of companies where they have an **active** membership. |
| **S-2** | **Authorization is server-side:** every write is performed by a trusted function that verifies identity, membership, role, entitlement, and input schema. UI hiding is cosmetic. |
| **S-3** | **Rules independently deny** cross-tenant reads and **all** direct client writes to business data. |
| **S-4** | **Stock history is append-only:** no client or ordinary server path updates or deletes `stockMovements`, `auditLog`. The one exception is deleting a whole company with the operator tool (D-177), only after its fence transaction and while its `deletedCompanies` tombstone says `purging`. |
| **S-5** | **Billing state is server-owned:** clients can never modify subscription/plan/entitlement fields; the server never trusts a client-supplied entitlement. |
| **S-6** | **No privileged credentials reach browsers or the web host** (D-003; the host is Firebase Hosting, serving static files only, D-141). Only public Firebase web config is shipped. |
| **S-7** | **Uploaded files are untrusted** until validated server-side; uploads are pre-authorized and private. |
| **S-8** | **Notifications are server-originated** only; provider credentials live in Secret Manager. |
| **S-9** | **No in-product operator or cross-tenant access:** the product has only Manager and Employee roles (D-024). Operator tasks run only as IAM-authenticated admin scripts, are logged, and any direct access to customer data is break-glass by named owners and logged. |
| **S-10** | **Data is never destroyed as a side effect** of trial expiry or subscription lapse. |
| **S-11** | **Least privilege & defense in depth:** deny-by-default rules, per-function service accounts/secret bindings, App Check, rate limits. |

---

## 2. Authentication

| Topic | Design |
|---|---|
| **Provider** | Firebase Authentication: email+password and Google. Others later. |
| **Email verification** | Required before `createCompany` / `acceptInvite` (server checks `email_verified` in the ID token). |
| **Password policy** | Enforce a strong minimum via Firebase Auth password policy (length ≥ 10; verify availability for the project's tier). Enable **email enumeration protection**. |
| **MFA** | Strongly recommended for managers (TOTP/SMS MFA on Firebase requires the Identity Platform upgrade — verify cost/feature at setup). **Required** on the owner's Google Cloud/Firebase console accounts (the only operator identities). |
| **Tokens** | ID tokens (1 h) sent to callables; refresh tokens managed by the SDK. Callables use `request.auth` only; never accept `uid` from the payload. |
| **Recent-login for sensitive actions** | Built for members (D-064, D-067): role changes in either direction, `removeMember`, and `inviteMember` with role `manager` require `auth_time` within `recentSignInMinutes` (5); otherwise `RECENT_SIGN_IN_REQUIRED`. Checked after the membership re-check, so a non-member learns only `PERMISSION_DENIED`; a missing or far-future `auth_time` counts as stale. The UI must re-authenticate and then **force-refresh the ID token** before retrying, or the old `auth_time` is sent again. Still to come with their phases: `requestCompanyDeletion`, `deleteMyAccount`, billing management. |
| **Sign-out everywhere / revocation** | `revokeRefreshTokens` on password change/account compromise; membership removal takes effect immediately through rules + function checks (no claim lag, D-004). |
| **No admin claims or admin callables** | The product defines no `platformAdmin` claim and no operator callables. Operator scripts (`scripts/operator/*`: extend trial, suspend/unsuspend, change plan/config, seed config) run from a trusted workstation or protected CI job with the owner's Google Cloud IAM identity (short-lived credentials/impersonation, never downloaded keys), require an explicit `--project`, prompt for confirmation on prod, and write `operatorAuditLog` plus the company `auditLog`. |
| **Session storage (web)** | Firebase persistent auth (IndexedDB). No custom cookies; no secrets in `localStorage`. |
| **Anti-abuse** | **Firebase App Check** (reCAPTCHA Enterprise or Turnstile for web; DeviceCheck/Play Integrity for native later) enforced on callables, Firestore, and Storage before beta. Signup/auth endpoints protected by Firebase's own limits + App Check. |

---

## 3. Authorization model

### 3.1 Layers
1. **UI** reflects capabilities (hide/disable). *Not a control.*
2. **Callable wrapper (`withCompanyContext`)** — the mandatory pipeline for every tenant operation:
   1. Verify ID token + App Check.
   2. Rate-limit by the verified `uid`: one per-user budget shared by every callable, checked **before** input validation so invalid and denied calls count (D-066). Company-scoped quotas (invites per company) are counted inside the business transaction, after step 4, keyed on the verified `companyId`, never on the claimed one. Contention counts as over the limit; only Firestore outages fail open (logged as ERROR).
   3. Parse and validate input with the shared Zod schema (reject unknown keys).
   4. Load `members/{uid}` for the **claimed** `companyId`; require `status=='active'`; derive role. Absence ⇒ `permission-denied` (use the same error for "company doesn't exist" and "not a member" to avoid enumeration).
   5. Check the role against the **permission matrix** (`packages/shared/permissions`), (Employee vs Manager only).
   6. Resolve **entitlement** from Firestore (never from input) for the operation's class; check plan limits.
   7. Execute the service in a transaction where required.
   8. Write audit entry for auditable actions; return a minimal response.
3. **Security Rules** — independent read scoping and write denial (S-3).
4. **Storage Rules** — pre-authorized, bounded uploads only.

### 3.2 Rules for function authors
- Admin SDK **bypasses rules**; therefore **never** read/write `companies/{x}/…` with an ID taken from input unless it passed step 4 above for that exact `x`.
- Cross-tenant references are forbidden: any `itemId`, `supplierId`, etc. in a payload must be loaded **from the same `companyId` path** and validated to exist there.
- No function takes `role`, `status`, `planId`, `quantity` (outside the adjust API), `createdBy`, `version`, or any server-owned field from the client without explicit validation/ignoring.
- Operator tasks are **not** callables; they are IAM-authenticated scripts (§11), so no signed-in product user can reach them.

### 3.3 Roles (summary; full matrix in PRODUCT_SPEC §2)
Employee and Manager (per company, explicit membership docs); no other product roles. Last-manager protection enforced inside the transaction that changes membership.

**Employee switches (D-135):** on top of the role, a company's managers turn five employee powers on or off for every employee at once (`settings.employees` on the company document; see PRODUCT_SPEC §2).
- **The role still comes only from the membership document.** Switches never name a person and never change a role.
- **Never switchable:** a frozen list of manager-only capabilities (`NEVER_SWITCHABLE`, `packages/shared/src/permissions/matrix.ts`) can never be given a switch.
- **One check:** a single resolver (`resolveCapability`) decides every switchable action. `hasCapability` refuses switchable capabilities at compile time.
- **Where it runs:** the entitlement step applies the switch from the company document it already reads. Every write transaction re-checks membership, switch and access mode together (`reverifyAccessInTransaction`).
- **What a refusal looks like:** a switch that's off is the same `PERMISSION_DENIED` as any role denial; the reason is logged only.
- **What doesn't change:** the rules (writes stay callable-only), and the reads (no extra).
- **The one switch the rules read (D-136): "See item costs"** (`seeItemCosts`), a view switch, off by default. `companies/{cid}/itemCosts/{itemId}` is readable by active managers, and by active members only while the company document's `settings.employees.seeItemCosts` is exactly `true` (`costsVisible`: a missing key is off, and a string or a number never opens it). The rule re-reads the company document on every request (+1 billed read per employee cost read), so turning it off applies to the next read. Its default literal is pinned to `EMPLOYEE_SWITCH_DEFAULTS.seeItemCosts` by a test. The cost history is managers only; no client writes; collection-group reads are refused. Writing a cost is `manage_item_costs`: managers only, never switchable. The switch itself is written only by `updateCompanySettings` (managers, versioned, audited `employees_seeItemCosts: on | off`). No callable returns a cost to an employee; their screens read it only through this rule, and show nothing before the switches have loaded (D-138).

---

## 4. Company isolation

**Mechanisms:** path-based tenancy (D-005); membership-doc checks in rules and functions (D-004); no collection-group client queries; deterministic IDs never derived from raw user input; Storage paths always begin with `companies/{companyId}/`; export/import job IDs are random and also scoped by path.

**Isolation test suite (mandatory, Phase 1, runs in CI):** for every collection and every operation, with users: Alice (manager of A), Bob (employee of A), Carol (manager of B), Dave (no membership), Eve (removed from A) — assert allowed/denied exactly as the table in DATABASE_SCHEMA §8. A new collection without tests fails CI (a test enumerates collections from the schema registry). The callable side lives in `tests/integration/tenant-isolation.test.ts` (D-047): every company-scoped operation in the manifest is driven over the real callable protocol by every actor, plus Anon and Mallory, and a guard fails if one is missing.

Special cases:
- **Users in multiple companies:** roles are evaluated per company; `lastCompanyId` is a hint, never trusted.
- **Removed member:** `members/{uid}.status='removed'` ⇒ immediate denial; their old notifications and tokens are cleaned up.
- **Invites (D-067):** bound to the invited email (exact, lower-cased) and requiring it verified; single use; 7-day expiry; revocable, and replaced by a re-invite. The 256-bit token is stored only as its SHA-256, compared in constant time, and carried in the link's fragment. Every unusable invite (unknown company or invite, wrong token, revoked, used, expired, blocked or deleted company) gets the same `INVITE_INVALID` after the same reads; only a caller holding a valid token can learn `INVITE_EMAIL_MISMATCH`. Invite audit entries carry the invite ID and role only.
- **Member list and emails (D-096, closing the D-068 beta limitation):** only active managers read the member list. Another active member reads only their own `members/{uid}` (the app needs its role and status), so an employee can no longer read colleagues' names or emails, directly or through the app; listing the collection is refused for them (rules are not filters). Names in History, Activity and "Added by" come from snapshots on those records, not from members.
- **Creating companies (D-106):** `createCompany` reads the caller's active memberships (their `users/{uid}/memberships` mirrors, a query inside its transaction) and refuses a caller whose memberships are all employee ones with the uniform `PERMISSION_DENIED`, before any other read or write, so the refusal says nothing about their companies, limits or trials. No membership yet means a first company; a manager membership anywhere allows more, up to `maxCompaniesPerUser`. A retry of a company the caller already made returns it first (D-034). The mirrors are written in the same transaction as every member change, so the query serialises a creation with an invite accepted, a role changed or a removal at the same moment. A mirror that doesn't parse counts as a membership with no role (fail closed).
- **Confirm requests (D-093, D-109):** only managers send and cancel (`request_confirmations`, re-checked in the transaction), never in a read-only or blocked company; managers read every request and its items, and another active member only those whose `audienceKeys` hold `'everyone'` or their uid (D-111, rules; a request's items are judged on the request); a member's queries must name one key (`array-contains`), so a request not meant for them is never listed or summed, and a filter on the stored `confirmRequestId` returns it empty rather than refused. The audience is only on the request, never on items (which every member reads), and holds no names. `sendConfirmRequest` reads each chosen uid's member document in its transaction: anyone not an active member of the company (removed, another company's, unknown) is `MEMBER_NOT_FOUND`, the same code for each; the chosen people's names are kept only in the audit entry, which only managers read. Any member answers only by an ordinary stock change on an item of their own company. The manager's message is plain single-line text (D-086's rules), stored only on the request and shown as text, never in audit entries, events or logs. Who answered is a name snapshot on the request item, so nobody needs the member list (D-096). Caps (200 items, 100 open since D-110) are fixed product limits checked inside the transaction, so they can't be raced past (the emulator suite races six managers at 99 open: exactly one gets through).
- **Leaving (D-102):** only a manager may leave a company (capability `leave_company`), and the last active manager can't. An employee's `leaveCompany` gets the same `PERMISSION_DENIED` as any other manager-only call; the role is re-read inside the transaction, so a manager demoted meanwhile is refused too. Employees lose access only when a manager removes them, which leaves a `member.removed` audit entry naming that manager.
- **Order links (D-097, D-114):** the forms complete a bare address with `https://` and upgrade `http://` before checking; any other scheme is left as typed and refused, and the server still accepts only `https://`. An item's `orderLink` is a user-supplied address, so it is treated as hostile. One shared check (`packages/shared`, used by the form and enforced by the callables) allows only `https://` addresses of at most 500 characters, with no whitespace or control characters and no username or password, normalised by the URL parser; the stored value must be exactly that normalised form. The app renders it only as an `<a>` with `target="_blank"` and `rel="noopener noreferrer nofollow"`, showing the host (punycode for an IDN, so a look-alike name can't pass as another), re-checks it before it becomes an `href`, and never renders it as HTML. The server never fetches it (no previews, no redirects followed). It is never copied into audit entries, events or logs.
- **Invite token in the browser (D-068):** it travels only in the link's fragment, which is removed from the address bar and history on arrival. While the person signs in, it is kept in this tab's `sessionStorage`, re-validated on every read, and cleared on accept, on an invalid invite, on "Not now" and on sign-out. It is never written to `localStorage`, cookies, the URL or any log. The manager sees it once, in component state only; Copy link puts it on the clipboard (the Clipboard API, or the copy command outside a secure context) or hands it to the share sheet the manager opens (D-103), nowhere else.
- **Last manager (D-067):** demoting, removing or a manager leaving reads the active managers inside the transaction; fewer than two refuses (`LAST_MANAGER`). Concurrent demotions retry and see each other's result.

---

## 5. Firestore Security Rules strategy

Principles: **deny by default**; **no client writes to business data**; **membership-scoped reads**; queries must be provably within the allowed set (rules are not filters); keep helper functions small and reviewed; no rule relies on client-provided fields for authority; version rules with the code; test every path.

### 5.1 Illustrative sketch (UNTESTED — for intent only)

The real, tested rules are `firebase/firestore.rules` (D-050); this sketch only records the original intent. Differences in the real rules: a verified email is required, `plans` are not readable, and the role must be exactly `employee` or `manager`.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    function signedIn() { return request.auth != null; }
    function memberPath(cid) {
      return /databases/$(database)/documents/companies/$(cid)/members/$(request.auth.uid);
    }
    function isMember(cid) {
      return signedIn() && exists(memberPath(cid)) && get(memberPath(cid)).data.status == 'active';
    }
    function isManager(cid) {
      return isMember(cid) && get(memberPath(cid)).data.role == 'manager';
    }

    // Default deny everything not listed
    match /{document=**} { allow read, write: if false; }

    match /users/{uid} {
      allow read: if signedIn() && request.auth.uid == uid;
      allow update: if signedIn() && request.auth.uid == uid
        && request.resource.data.diff(resource.data).affectedKeys()
             .hasOnly(['displayName', 'lastCompanyId', 'locale', 'updatedAt']);
      allow create, delete: if false;
      match /memberships/{cid} { allow read: if signedIn() && request.auth.uid == uid; allow write: if false; }
    }

    match /plans/{planId}   { allow read: if signedIn(); allow write: if false; }

    match /companies/{cid} {
      allow read: if isMember(cid);
      allow write: if false;

      match /members/{uid}      { allow read: if isManager(cid) || (isMember(cid) && request.auth.uid == uid); allow write: if false; } // D-096
      match /invites/{id}       { allow read: if isManager(cid); allow write: if false; }
      match /billing/{doc}      { allow read: if isManager(cid); allow write: if false; }
      match /meta/usage         { allow read: if isManager(cid); allow write: if false; }
      match /items/{id}         { allow read: if isMember(cid); allow write: if false; }
      match /stockMovements/{id}{ allow read: if isMember(cid); allow write: if false; }
      // …categories, suppliers, locations, customFields, purchaseOrders similarly

      match /purchaseRequests/{id} {
        allow read: if isMember(cid);   // requests are visible to all members (D-026)
        allow write: if false;
      }
      match /notifications/{id} {
        allow read: if isMember(cid) && resource.data.recipientUid == request.auth.uid;
        allow update: if isMember(cid) && resource.data.recipientUid == request.auth.uid
          && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['isRead','readAt']);
        allow create, delete: if false;
      }
      match /auditLog/{id}      { allow read: if isManager(cid); allow write: if false; }
      // events, notificationDeliveries, uniq, meta/counters: no client access (default deny)
    }
  }
}
```

Open verification items for Phase 1: how many billed reads each rule `get()`/`exists()` costs for list queries (R-06; measured on the emulator, D-060: one dependent read per query; billed count on `pilotbin-dev` pending); behavior of `request.auth.token.get(...)`; whether `exists()+get()` can be reduced to one call; collection `count()` aggregation permission semantics.

### 5.2 Rules testing requirements
Covered in TEST_STRATEGY §4: per-path positive/negative tests, role matrix, cross-tenantremoved member, write denial for all business collections, notification `affectedKeys` restriction.

---

## 6. Storage and file upload security

### 6.1 Storage layout (all private)
```
companies/{cid}/items/{itemId}/photos/{intentId}/photo.jpg   # checked, stripped photo (≤ 1600 px, D-094)
companies/{cid}/items/{itemId}/photos/{intentId}/thumb.jpg   # its 320 px thumbnail
staging/{cid}/{intentId}/{photo,thumb}.jpg                    # raw uploads awaiting the check (lifecycle: 1 day; top level so one prefix rule covers every company)
importFiles/{cid}/{jobId}/source                  # uploaded spreadsheet (D-143; lifecycle: 30 days; top level, as staging/)
importFiles/{cid}/{jobId}/problems.csv            # the problem report (slice 4); no client access
# (no export files: D-173 builds each export on request and returns it; nothing is stored)
```

### 6.2 Pre-authorized upload intents
Uploads must be **authorized by the server before bytes are accepted**:
1. Client calls `createUploadIntent({companyId, itemId, kind: 'item_photo', requestId})` (D-094), or `createImportJob({companyId, requestId, fileName, sizeBytes, kind})` for an import (D-143), which writes the intent in the same transaction as the job and the company's import lock.
2. Server runs the standard pipeline (membership/role/entitlement, the per-user hourly limit), then writes `companies/{cid}/uploadIntents/{intentId}` with `{ kind, itemId, createdBy, expiresAt (10 min), maxBytes (2 MB per file), contentType: 'image/jpeg', photoToken, thumbToken, used: false }` and returns the two staging paths.
3. **Storage Rules** allow `create` only of `staging/{cid}/{intentId}/photo.jpg` or `thumb.jpg` (intent kind `item_photo`), only for an active member (re-read), only if the intent was made for `request.auth.uid`, is unused and unexpired, and `request.resource.size <= maxBytes` and the content type matches. **Imports (D-143):** `create` only of `importFiles/{cid}/{jobId}/source`, only for an active **manager**, with the intent at `uploadIntents/{jobId}` of kind `import_source`, the same user, unused and unexpired, the size within `maxBytes` (the plan's cap, never above 5 MB) and the content type the intent fixed by the kind (the xlsx type or `text/csv`). No client reads, updates, deletes or lists anything under `importFiles/`. That is two cross-service Firestore reads, the most a Storage rules evaluation may make; they don't go through the Firestore rules. Everything else is denied (`update`, `delete`, reads of staging, lists). An upload over the intent's own staged file also counts as a create; that is harmless, because the server checks what it reads (§6.3).
4. Server finalizes (`attachItemPhoto`; `startParse` for imports, which uses up the intent before it reads the file) and marks the intent used, after which Storage refuses further uploads to it.

Effect: expired-trial or limit-exceeded companies cannot consume storage; arbitrary paths are impossible; sizes are bounded at the edge.

### 6.3 Validation after upload (server)
- **Verify magic bytes**, not extension or declared `Content-Type`.
- **Images (amended, D-094): the client re-encodes; the server checks and strips metadata.**
  - **The browser:** decodes the photo, draws it upright on a canvas and encodes two JPEGs (≤ 1600 px and a 320 px thumbnail). That drops all metadata.
  - **The server never decodes** (no image library, D-072). It walks the JPEG's segments and refuses:
    - anything that isn't a JPEG by its bytes;
    - anything before its start marker or after its end marker (polyglots: an archive or a page appended or prepended);
    - truncated or malformed segments;
    - lossless, arithmetic-coded and hierarchical JPEGs;
    - over 2 MB, or over the side limit (a decompression-bomb guard).
  - **It strips** every metadata segment (Exif with GPS, XMP, ICC, comments) and stores its own copy at the item's path, with a new download token; then it deletes the staged original.
  - **Tested** with GPS-bearing, corrupt, oversized, polyglot and wrong-type fixtures.
- **Spreadsheets:** ≤ 5 MB; `.xlsx` (OOXML zip) and `.csv` only; reject `.xls` (OLE), `.xlsm`, `.xlsb`, files containing `vbaProject.bin`, external relationships/links, or DDE-style content; **inspect the ZIP central directory before inflating**: max entries (e.g. 200), max total uncompressed size (e.g. 100 MB), max compression ratio, no path traversal entries; parse with a streaming/limited reader under time and memory budgets; **never evaluate formulas** (use cached values; treat formulas as text/values); strip control characters; cap cell length; cap sheets/rows/columns.
- **CSV:** UTF-8 (BOM stripped) with delimiter detection; cap rows/columns/line length; reject binary content.
- **Malware scanning:** MVP relies on strict format validation and not serving files back to other users; add a scanning step (e.g., a scanning service/Cloud Run job) before enabling any user-to-user file sharing. Record as a hardening item.
- **Where it runs (D-142, D-143):** `startParse`, a callable with 1 GiB and 120 s, reads the file with the readers of `functions/src/features/imports/reader/` (yauzl, sax with `strictEntities`, papaparse; our own xlsx reader) within a 60 s budget.
- **Failure handling:** a refused file marks the job `failed` with its refusal code (never the reason, which is logged) and frees the import lock; the source file is deleted then (D-143), and otherwise ages out by the bucket lifecycle (30 days).
- **The commit (D-153):** `commitImport` and `resumeImport` are callables (managers, `import_data`, class `write`, `commitImportPerHourPerUser`, failing closed without it). The writes run in **`importChunk`, a Cloud Tasks function with no `invoker`: private**, so no client and no `allUsers` can invoke it (the public-callable check lists it as private, RELEASE_RUNBOOK §4). It trusts nothing in its task beyond the company and job IDs' shape: who commits comes from the job (`committedBy`), through `contextForImportCommitter` (ESLint allows it only in the commit service), and **every transaction re-runs the access re-check** (membership, the manager role, entitlement `write`); a refusal pauses the job and writes nothing. What it writes comes only from the preview's row documents, which only the server writes (rules: managers read, no client writes). It never touches `procurement`, the confirm-request fields or the photo, writes costs only through the manager-only cost path, and never clears a field (blank cells are absent from a row's write).

### 6.4 Reads
- **Item photos (D-094):** active members may read their company's photo paths through Storage Rules (a direct authenticated read). The app doesn't use that path: it shows the **download URL stored on the item** (`photo.url`, `photo.thumbUrl`), which carries the file's download token.
- **What a tokened URL allows:** it is a **bearer credential**. Anyone who has the URL can fetch that one file, with no sign-in and no membership: the Storage Rules aren't consulted (seen on the emulator). It is assumed to be served **without App Check** as well: a browser's image request can't carry the App Check header, and Firebase's documentation doesn't say otherwise. `cloud-check-photos` measures this on `pilotbin-dev`, next to proof that App Check does refuse a direct authenticated read and an upload without its token.
  - **How long it works:** a saved, copied or forwarded URL keeps working until the photo is **replaced or removed**. Either deletes the files, and replacing gives the new files new tokens. There is no expiry.
  - **Removed members:** a member removed from the company who kept a URL can still open that photo until then.
  - **Discovery:** tokens are random UUIDs, never reused across files. The URLs live only in item documents, which only members can read.
  - **Accepted for item photos,** which are low-sensitivity. If photos become sensitive, serve them through short-lived signed URLs from a function, and rotate tokens on member removal.
- **Imports, problem reports, exports: never use download tokens.** No client reads `importFiles/` at all (D-143): the server reads the source itself, and the problem report comes back in `downloadImportReport`'s response (D-133 §17 Q10, built in D-144): managers only (`import_data`), class `read` (a read-only company still can), rate-limited, audited (`import.report_downloaded`), at most 2 MB (the report stops at a whole row and says how many rows it left out), named `import-problems-{date}.csv`, never after the uploaded file. **Exports (D-173) are never stored:** `exportData` builds the file and returns it in its answer (managers only, class `export`, rate-limited, audited as `export.created` after a last access re-check), so there is no path to read, no signed URL and no bearer link; App Check covers every export like any callable.

### 6.5 Output safety
- Exports/error reports neutralize **CSV/XLSX formula injection** for cells starting with `=`, `+`, `-`, `@`, tab/CR (`startsLikeFormula`, shared): a CSV gets a `'` in front; **the xlsx export (D-173) writes every text as an inline string, never a formula (`<f>` is never written), and gives such cells Excel's quote prefix (`quotePrefix`), so the value is unchanged and still text when edited**. A stored file would also set `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`; D-173 stores none, and the browser saves the bytes under the server's cleaned file name (`Pilotbin-<company>-<date>.xlsx`, no path or control characters). The import's problem report (D-144) neutralizes every cell, the file's own cells included; it reaches the browser as text in a callable's response, which the screen saves as a file (slice 6).
- User-supplied file names are never used as storage paths or in headers without sanitization.

---

## 7. Secrets and configuration management

| Secret / config | Where it lives | Never |
|---|---|---|
| Firebase **web config** (apiKey, authDomain, projectId…) | `NEXT_PUBLIC_*` build env: `apps/web/.env*.local`, GitHub environment variables (public by design; protected by rules, App Check, API-key restrictions) | — |
| `TRIAL_CLAIM_HMAC_KEY` (trial-claim hashing key, D-057) | **Secret Manager**, bound only to `createCompany` via `defineSecret`; the emulators use a public test key that the code refuses outside the emulator | The web build, repo, browser, logs |
| Stripe secret key, webhook signing secret (later) | **Secret Manager**, bound only to billing functions via `defineSecret` | The web build, repo, browser, logs |
| Email/SMS/push provider keys (later) | Secret Manager, bound only to the notification dispatcher | The web build, repo, browser |
| Service-account JSON keys | **Do not create them.** Functions use their runtime identity; CI uses GitHub OIDC → Workload Identity Federation | Repo, CI secrets, laptops |
| Operator access (IAM identities, MFA) | Google Cloud IAM with short-lived credentials/impersonation; no keys | Repo, the web build, shared accounts |
| Emulator seed data | Fake data only | Real customer data |

Practices: separate secrets per environment; rotate on suspicion or staff change; secret scanning (GitHub push protection + CI check) and `.gitignore`d env files; API-key restrictions (HTTP referrers, API scopes); least-privilege IAM for each function service account (custom service accounts per function group where practical); no secrets in logs or error messages.

---

## 8. Auditability

- **`stockMovements`**: immutable record of every stock change (S-4).
- **`auditLog`**: immutable record of security/admin actions (list in DATABASE_SCHEMA §3.24). Written by the server in the same transaction as the action where feasible, otherwise immediately after with the same `requestId`.
- **`operatorAuditLog`** + mirrored company `auditLog` entry (`actorType: operator`) for all operator-script actions (visible to the customer's managers).
- **Tamper resistance:** no client write path; no update/delete function exists; IAM restricts who can write to Firestore directly (humans use break-glass with logged access); Cloud **Audit Logs (Data Access)** enabled on prod Firestore/Storage for administrative access forensics.
- **Optional hardening (post-MVP):** hash-chain each company's audit entries or export them daily to write-once storage.
- Correlation: every callable generates/accepts a `requestId` recorded in logs, movement, and audit entries.

---

## 9. Subscription / entitlement security

- Server resolves entitlement from `billing/subscription` + `plans` + timestamps on **every** write (S-5, D-006). Client-provided flags, headers, or custom claims are ignored.
- Stored `accessMode` is a **display hint** only.
- Billing fields are unwritable by clients (rules) and not accepted by any callable.
- **Webhooks (later):** verify Stripe signature with the raw body; reject stale timestamps; idempotency via `billingEvents/{event.id}` create-if-absent; map Stripe customer/subscription IDs → company through server-owned records (never trust metadata from client-created sessions without verification); process events in `lastProviderEventAt` order; alert on unknown customers.
- **Checkout/portal sessions** created server-side for the caller's **own** company only, manager role, recent login.
- **Operator actions** (extend trial, suspend, override limits) are scripts that write `operatorAuditLog` and the company `auditLog`.

---

## 10. Notification security
- Browsers cannot create events, notifications, or deliveries; they can read their own notifications and set `isRead`.
- Delivery adapters run server-side with secrets from Secret Manager; payloads contain minimal data (no PII beyond what's needed; a deep link rather than inventory details for push). **Texts are the owner's exception (D-202):** they name the item and its quantity, and no link.
- Device tokens are write-only from the client's perspective (registered via callable, never returned); tokens are disabled on logout/removal/invalid-token responses.
- SMS/email abuse protections: per-company daily caps, per-recipient dedupe windows, opt-out handling, verified phone numbers only.
- **Texts as built (D-180 §12, behind `featureFlags.smsAlerts`):** since D-202 (owner, 2026-11-22) the item's name and what's left, **no link** (it replaces "a link only, never an item's name": the name is readable on a locked phone, the owner's accepted risk). Names are cleaned (one line, no control or direction characters, cut at 40/30 characters), and a name that looks like a link becomes "An item", so no member can put a link in anyone's text; the reporter is never named. A number is added only with a 6-digit code (hashed, 10 minutes, 5 tries; 3 an hour per person, 10 a day per number under a keyed hash) and consent recorded with its version, words and time, in a **server-only** document (a readable code hash could be cracked offline). STOP per number in the server-only `smsOptOuts`, checked at every send. `twilioInbound` is public by design and checks `X-Twilio-Signature` over the configured URL. Twilio's credentials are in Secret Manager, read at run time by the functions' service account (not bound), never logged; no log line carries a number or a message.
- **Who is texted (D-202):** the company's choice on the company document holds **uids only** (every member reads it), never a name or a number; only managers set it (`updateSmsAlertSettings`, `manage_settings`), every chosen uid re-read as an active member of the same company (MEMBER_NOT_FOUND alike for another company's member, a removed one or nobody). A manager never enters or sees anyone's number (`getSmsAlertSettings` returns a status per person only). Each person consents for themselves; an employee may add a number or turn texts on only while chosen (`SMS_NOT_CHOSEN`), and may always turn texts off or remove the number. Turning texts off or taking someone off works in a read-only company; turning on or adding needs `write`. Removing a member takes them off the list; the send re-checks the switch, the choice and the member.

---

## 11. Operator tasks and break-glass access
- The product has **no admin UI, role, or claim** (D-024). Operator tasks — extend a trial, suspend/unsuspend, change plans/config, seed config — are scripts in `scripts/operator/` run by the owner with Google Cloud IAM credentials (MFA-protected account, short-lived credentials/impersonation, no downloaded keys).
- Each script: explicit `--project`, dry-run by default on prod with a confirmation prompt, validates inputs, uses the same shared business rules, and writes `operatorAuditLog` plus the affected company's `auditLog` (visible to its managers).
- **As built (D-069):** `pnpm operator extend-trial | suspend-company | unsuspend-company`.
  - **Guards, all before any network call:** an allowlisted project (`pilotbin-dev` only until Phase 10); the emulator only with a `demo-` project; no emulator variables in cloud mode; never a key file (`GOOGLE_APPLICATION_CREDENTIALS` is refused); `--apply` only in an interactive terminal.
  - **Running it:** a dry run by default. `--apply` needs the last 6 characters of the company ID typed back, and the transaction refuses if the subscription changed since it was shown.
  - **Who:** the operator is the verified email of the Application Default Credentials (tokeninfo, token in a POST body). It is recorded only in `operatorAuditLog` with the reason. The company's managers see "Pilotbin …" without either.
  - **Output:** no tokens, credentials, member data or error messages; an unexpected failure prints only its code.
  - **Credentials:** on dev, the owner's own ADC. Before production, the impersonated `pilotbin-operator` service account with only `roles/datastore.user` (pre-launch checklist).
- **No inventory reads** are part of any script. Direct database access to customer data is **break-glass** by named owners only, requires a recorded reason, and is traceable through Cloud Audit Logs (Data Access) on prod.
- Customers who need help share data themselves (screenshots/exports); the product has no impersonation or "login as" feature.
- IAM hygiene: least privilege, separate roles for deploy vs data access, review quarterly, alert on IAM policy changes.

---

## 12. Threat considerations

| # | Threat | Vector | Controls |
|---|---|---|---|
| T-1 | Cross-tenant data leak | Rule bug; function trusts input `companyId`/IDs; collection-group queries; guessable IDs | D-005 path tenancy; deny-all default; `withCompanyContext`; isolation test suite; reference-in-same-tenant validation; no client collection-group queries |
| T-2 | Privilege escalation (employee→manager) | Tampered payload/Firestore write; role stored in client-writable doc | Server-only membership writes; rules deny writes; role taken only from `members` doc; last-manager and recent-login checks |
| T-3 | Direct database write bypassing validation | SDK calls from console/devtools | Rules deny all business writes (S-3) |
| T-4 | Stock history tampering | Edit/delete movement | No write path; compensating movements only (S-4); Data Access audit logs. Whole-company deletion (D-177) runs only from the operator tool behind its tombstone; a source scan holds `recursiveDelete`/`deleteFiles` to the deletion store and the cloud checks' own cleanup |
| T-5 | Lost update / double-apply | Concurrent edits, retries, double taps | Transactions, `version`, idempotency keys, deterministic IDs, concurrency tests |
| T-6 | Entitlement bypass | Client flag, stale state, scheduler lag, replayed webhook, forged webhook | Server resolver by timestamps; wrapper on all writes; signature verification; idempotent events; ordering |
| T-7 | Malicious spreadsheet (zip bomb, XXE, formulas/macros, huge rows, path traversal) | Import upload | §6.3 controls; no formula evaluation; limits; isolated, time-boxed parsing; no XML external entities (parser configured accordingly; verify library behavior in Phase 7) |
| T-8 | Malicious image/polyglot, EXIF privacy leak | Photo upload | Client re-encodes to JPEG; server checks the JPEG structure (signature, segments, nothing before or after it), size and side caps, and strips all metadata segments (§6.3, D-094) |
| T-9 | CSV/Excel formula injection to staff | Item names exported then opened in Excel | Output neutralization (§6.5) |
| T-10 | Invite abuse / account takeover via invite | Guessable/leaked links, wrong-email acceptance, replay, enumeration | 256-bit tokens in the URL fragment, hashed storage, constant-time comparison, email binding, expiry, single use, uniform `INVITE_INVALID`, per-user and per-company rate limits (D-066, D-067) |
| T-11 | Credential stuffing / signup abuse | Auth endpoints | Firebase protections, App Check, enumeration protection, rate limits, MFA for privileged users |
| T-12 | Owner/operator account compromise | Stolen Google account or CI identity | MFA on Google accounts, least-privilege IAM, short-lived credentials/WIF, alerts on IAM and Secret Manager changes, scripts dry-run by default, audit logs |
| T-13 | Secret leakage | Repo, logs, bundle, build env | Secret Manager, WIF (no JSON keys), secret scanning, no `NEXT_PUBLIC_` for secrets, log scrubbing |
| T-14 | Denial of wallet / DoS | Floods of callables, huge listeners, import abuse | App Check, per-uid/company rate limits, plan limits, budgets + alerts, pagination, max instances caps |
| T-15 | XSS / injection in UI | User-provided names, notes, custom fields | React escaping, no `dangerouslySetInnerHTML`, strict CSP (nonce/hash), input schemas, output encoding in exports and notifications |
| T-16 | CSRF / clickjacking | Cross-site requests | Callables require bearer ID token (not cookies); `X-Frame-Options`/CSP `frame-ancestors`; no cookie-based auth |
| T-17 | Dependency/supply-chain compromise | npm packages, CI actions | Lockfile, minimal dependencies, Dependabot/audit in CI, pinned GitHub Action SHAs, `pnpm` scripts restricted |
| T-18 | Insider/operator misuse | Reading customer data | No in-product access path; break-glass only, logged (Cloud Audit Logs); operator actions mirrored to customers' audit logs |
| T-19 | Data loss/ransomware/accidental deletion | Bugs, operator error | Firestore **PITR + scheduled backups** to a separate bucket, deletion grace period, export, restricted IAM; restore drills before launch |
| T-20 | Notification spoofing/spam | Forged events, loops | Server-only event creation, dedupe keys, rate caps |
| T-21 | Enumeration of companies/users | Different error messages | Uniform errors for denied/not-found; no user lookup APIs |
| T-22 | Webview/native risks (later) | Capacitor | Allow-listed navigation, secure storage, certificate validation, review of plugins, App Check native providers |
| T-23 | Follow-up spam / harassment of managers | Repeated "Follow-up" messages | Server-enforced waiting periods (default 24 h), max 5 per request, shared by the report whoever sends (any active member may, D-125), pending-only, deterministic IDs per follow-up number, per-uid rate limits (`sendFollowUpPerHourPerUser`), no free text in MVP |
| T-24 | False or mistaken "received" updates inflating stock | Any member can receive items and change quantities | Everything attributed and immutable in `stockMovements`; managers see request history and can post compensating corrections; optional future manager-confirmation setting; anomaly checks in `integrityCheck` (e.g. received quantity far above ordered) |
| T-25 | Item procurement status tampering ("Ordered" shown falsely) | Client write to `items.procurement` | Field written only inside request transactions (server); rules deny client writes; test asserts consistency between item and open request |

### Web hardening checklist (Phase 0–1)
Strict CSP; `Referrer-Policy: strict-origin-when-cross-origin`; `Permissions-Policy` minimal; `X-Content-Type-Options: nosniff`; HSTS (Firebase Hosting, `firebase.json`; the baseline headers are live, the full CSP is Phase 10: ENVIRONMENT_SETUP §6 step 6); `frame-ancestors 'none'`; restrict Firebase API key by referrer; keep `authDomain` aligned with the production domain; Subresource Integrity for third-party scripts (avoid them).

---

### The marketing site's forms (docs/design/marketing-site.md §4)

- **The only public callables that write:** `joinWaitlist`, `sendContactMessage` and `requestBooking` (D-203) take no sign-in. `operation-manifest.test.ts` pins the public set to them, `ping` and `unsubscribeEmail`. `requestBooking` also emails hello@ through Resend (`RESEND_API_KEY` bound to it), only our own address, with the person's answers escaped and Reply-To their address.
- **App Check, limited-use:** both enforce App Check outside the emulator and consume each token (`consumeAppCheckToken`); a token seen before is refused (`UNAUTHENTICATED`), so a captured one cannot be replayed. Consuming needs `roles/firebaseappcheck.tokenVerifier` on the functions' runtime service account (RELEASE_RUNBOOK §7.0 step 5). The site has its own web app and reCAPTCHA Enterprise key (`firebase/site-apps.json`).
- **Limits:** 5 submissions an hour per address, shared by the three forms, and 500 a day for the whole project, each failing closed without its `platformConfig.rateLimits` key. The address is the **last** `X-Forwarded-For` entry, the one Google's front end appends (an earlier entry is whatever the caller sent, and `rawRequest.ip` under `trust proxy` is the first, so it can be forged); it is kept only as an HMAC under `SITE_IP_SALT` (Secret Manager, bound to the three site-form functions) and never stored or logged. `cloud-check-site-forms` proves a forged header counts on the caller's own counter.
- **The rest:** strict input; a honeypot answered as a success, with nothing written or counted; one success answer, new or repeated, so the list cannot be probed; the consent text looked up by version on the server; the kill switch `featureFlags.siteForms`; both collections denied to every client. Logs name the outcome, never the email, answer or message.

### The closed beta (D-169)

- **Who may create a company:** while `platformConfig.featureFlags.companyCreation` is not exactly `true`, `createCompany` creates one only for a caller whose **verified** email (from the ID token, never the input) is on `betaAllowlist`; everyone else gets `SIGN_UP_CLOSED` and nothing is written. Invites (`acceptInvite`) never create a company, so invited people are unaffected, as are existing companies.
- **The allowlist** is server-only (rules deny every client read and write) and written only by the owner's `pnpm beta-access` command, by name against `pilotbin-dev` or `pilotbin-prod`, with a dry run before `--apply`.
- **Reading the config:** the server drops an unknown top-level field and any non-boolean feature flag before the strict parse, so a value set wrongly by hand turns that flag off without stopping any other function; required values still fail closed (D-031).
- **What it doesn't stop:** creating a Firebase Auth account and its `users/{uid}` profile. A stranger gets an account with no company, no trial and no data.

### Agreeing to the Terms and Privacy Policy (D-171)

- **Recorded by the server only:** `ensureProfile` writes `termsVersion` and `termsAcceptedAt` (server time) on `users/{uid}` when called with `acceptTermsVersion`, which its input schema accepts only as the version in force (`TERMS_VERSION`). The rules let no client write either field; rules tests prove it.
- **Asked in the app:** sign-up creates the account only with the box ticked; a verified user whose profile doesn't record the version in force gets the accept screen before any other page, invite pages included. The gate is UX, like RequireAuth: callables don't check the agreement.

### The Excel export (D-173)

- **Who:** managers only (`export_data`, never switchable), checked by the wrapper and again, with the company's entitlement, in the transaction that audits the export just before the file is returned; a member removed or demoted while it was built gets nothing. Employees never get a file, whatever "See item costs" says (the costs are in it).
- **When:** class `export`: full, read-only (trial ended, deactivated) and blocked (U-006), so a company's data can always leave.
- **Only the caller's company:** every read is built from the verified `CompanyContext` (tenant-isolation suite; an emulator test proves B's items never reach A's file).
- **Abuse:** App Check; `exportsPerHourPerUser` (10; fails closed); a 70,000-change cap checked by one aggregation before anything is read; a 240 s budget; 10 MB per file; one request per instance.
- **Hostile content:** every cell is text, number or date; never a formula; formula-like text gets the quote prefix (§6.5). Nothing is stored, so no file can leak later.
- **What leaves:** the items (with unit costs), and, when chosen, each stock change with its note and who made it. Notes stay out of the audit entry, which holds counts only (AI guide rule 15b).

## 13. Logging, privacy, and data protection
- Structured logs with `requestId`, `companyId`, `uid`; **no** payload bodies, emails, tokens, or file contents.
- **integrityCheck (D-092, D-175):** drift lines are ERROR with company and item IDs and the kind of drift only (never a name, quantity or note), at most 50 a run, then one count line; every completed run writes one `integrityCheck completed` heartbeat with counts. Drift reaches the operator through the "prod error" log alert; a missing heartbeat through the missed-run alert (RELEASE_RUNBOOK §12).
- Minimize personal data (display name, email). Treat inventory data as confidential business data.
- Audit entries never hold supplier contact details (contact name, email, phone) or free-text notes, only the names of the fields that changed (D-072, D-073); tests fail if a value appears.
- Privacy/legal review (PIPEDA, Quebec Law 25), data-processing terms with subprocessors (Firebase/Google, Stripe, email/SMS providers), breach-notification process → U-005, before public launch.
- Right-to-erasure and export procedures: DATABASE_SCHEMA §10.

## 14. Backup and recovery
Enable Firestore **point-in-time recovery** and scheduled backups for prod; define RPO/RTO targets; run a restore drill into staging before launch; Storage versioning for critical prefixes optional; document the runbook in ENVIRONMENT_SETUP.

## 15. Secure development process
- PR checklist (AI_DEVELOPMENT_GUIDE §8) includes tenant isolation, rules/indexes updates, entitlement class, audit, idempotency, and test evidence.
- CI gates: typecheck, lint (including import-boundary and "no Admin SDK in web" rules), unit/rules/integration tests, `pnpm audit` (or equivalent), secret scan.
- Security review required for: rules changes, new callable, new Storage path, new external provider, import/export changes, anything touching entitlement or billing.
- Never claim a control exists until a test demonstrates it; keep this document's status line honest.

## 16. Incident response (minimum)
Contact path for reports (`security@` mailbox + `/.well-known/security.txt`), severity levels, ability to suspend a company or disable a function/feature flag quickly, key/secret rotation runbook, customer notification template, post-incident review within 5 business days.
