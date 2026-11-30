# Pilotbin — Firestore Database Schema

Status: **Draft v0.1 (2026-10-18) — design only. No collection, rule, or index described here exists or has been tested.**
Related: [ARCHITECTURE](ARCHITECTURE.md) · [SECURITY](SECURITY.md) · [PRODUCT_SPEC](PRODUCT_SPEC.md) · [DECISIONS](DECISIONS.md)

Authoritative TypeScript/Zod definitions live in `packages/shared/src/schemas/` (D-015): Phase 1 documents in `documents.ts`, and every collection's path, schema, and access intent in the registry `registry.ts` (D-046). This document defines intent; if code and doc disagree, fix the doc in the same change.

---

## 1. Conventions

| Topic | Convention |
|---|---|
| **Tenancy** | All tenant data under `companies/{companyId}/…` (D-005). No tenant collection is top-level. |
| **Writers** | **W = server only** (Cloud Functions/Admin SDK). **R(role)** = who may read via Security Rules. Clients never write business data (D-002), except where noted `W(self-limited)`. |
| **IDs** | Firestore auto-IDs, except deterministic IDs where idempotency matters (`stockMovements`, `events`, import row movements, `billingEvents`, `companies`). Never use user-provided strings (email, SKU, name) as document IDs. **Company IDs** are the first 128 bits of SHA-256(`uid\|requestId`) as 32 lowercase hex characters (D-034); `companyIdSchema` in `packages/shared` is the single definition and also validates IDs read from URLs (D-042). |
| **Timestamps** | Firestore `Timestamp`, set with server time. `createdAt`, `updatedAt` on mutable docs. Display in company timezone. |
| **Optimistic concurrency** | Mutable business docs carry `version: number` (starts at 1, incremented by server writes). |
| **Identity snapshots** | Records store `…By` (uid) **and** `…ByName` (display-name snapshot) so history survives user deletion/renames (D-020). |
| **Normalized search keys** | `nameLower`, `skuLower` = lowercased, trimmed, Unicode-NFKC, single-spaced. Computed by server only. |
| **Quantities** | JS `number`, rounded by the server to the item's `precision` (0–3) using integer scaled arithmetic (D-007). Never NaN/Infinity. |
| **Enums** | Lowercase snake_case strings, defined once in `packages/shared/constants`. |
| **Unbounded growth** | No unbounded arrays in documents. Bounded arrays (e.g. order lines ≤ 200) have explicit caps enforced server-side. Anything that grows → subcollection. |
| **Soft state** | Archive/status fields rather than deletion for business entities. |
| **No secrets** | Provider tokens/keys never stored in client-readable docs. Invite tokens stored hashed. |

---

## 2. Collection map

```
users/{uid}
  memberships/{companyId}                 # mirror for "my companies" list
  devices/{deviceId}                      # push tokens (post-MVP)

companies/{companyId}
  members/{uid}
  invites/{inviteId}
  settings-in-doc (company doc fields)
  meta/usage                              # transactional plan-limit counters
  meta/counters                           # per-company sequences (e.g. order numbers)
  meta/importLock                         # the one active import, server-only (D-143)
  billing/subscription                    # server-write only
  categories/{categoryId}
  suppliers/{supplierId}
  locations/{locationId}
  customFields/{fieldId}
  items/{itemId}
  itemCosts/{itemId}                      # a manager's unit cost, if any (D-136)
    costHistory/{entryId}                 # append-only, ≤ 500 (not `history`, D-109)
  stockMovements/{movementId}             # immutable
  movementCosts/{movementId}              # what a stock change cost; managers only (D-195)
  usageMonths/{itemId}_{YYYY-MM}          # an item's usage and cost per month; managers only (D-195)
  purchaseRequests/{requestId}            # low-stock report -> ordered -> received
    history/{historyId}
  purchaseOrders/{orderId}                # groups requests marked Ordered together
  importJobs/{jobId}
    rows/{docId}                          # sheet previews (sheet_0001…); staged rows (≤50 per doc, slice 4)
  importTemplates/{templateId}
  exportJobs/{jobId}
  events/{eventId}                        # domain events (server)
  notifications/{notificationId}          # per-recipient, in-app
  notificationPreferences/{uid}
  notificationDeliveries/{deliveryId}     # per-channel attempts (server)
  auditLog/{auditId}                      # immutable
  uploadIntents/{intentId}                # pre-authorized, expiring Storage uploads
  uniq/{kind_hash}                        # uniqueness guards (server-only)
  confirmRequests/{requestId}             # "please confirm quantity" (D-093, D-109)
    requestItems/{itemId}                 # one per item asked about (not `items`, D-109)

plans/{planId}                            # global config
platformConfig/global                     # trial days, grace days, defaults
rateLimits/{counterId}                    # rate-limit counters, TTL (server-only, D-066)
siteWaitlist/{sha256(email)}              # the marketing site's waitlist (server-only)
siteContactMessages/{messageId}           # the site's contact form, TTL on deleteAt (server-only)
siteBookingRequests/{requestId}           # the site's Book page (D-203), TTL on deleteAt (server-only)
betaAllowlist/{sha256(email)}             # the closed beta's allowlist (server-only, D-169)
billingEvents/{providerEventId}           # webhook idempotency (post-MVP use)
operatorAuditLog/{auditId}                # operator-script actions (mirrored to company auditLog)
deletedCompanies/{companyId}              # PII-free tombstone
```

---

## 3. Documents

### 3.1 `users/{uid}`
| Field | Type | Notes |
|---|---|---|
| `displayName` | string | max 80; user-editable |
| `email` | string | mirror of Auth email (lowercase); server-maintained |
| `emailVerified` | boolean | server-maintained mirror (display only) |
| `lastCompanyId` | string? | UX convenience |
| `locale` | string? | |
| `companiesCreatedCount` | number | server-owned; enforces `maxCompaniesPerUser` (D-034) |
| `termsVersion?` | string | the Terms and Privacy version agreed to (`TERMS_VERSION`, the effective date, D-171); server-owned, written only by `ensureProfile` with `acceptTermsVersion`, which accepts only the version in force |
| `termsAcceptedAt?` | Timestamp | server time of that agreement, written with `termsVersion`; agreeing again to the same version keeps the first time |
| `termsAcceptedVia?` | `'signup' \| 'screen'` | how that agreement was given (D-190): the box at sign-up, or "I agree" on the accept screen; written with `termsVersion`, removed when a later version is agreed without a method (an app from before D-190) |
| `createdAt`, `updatedAt` | Timestamp | |

Access: **R(self)**. **W(self-limited)** only `displayName`, `lastCompanyId`, `locale`, `updatedAt` (rules `affectedKeys().hasOnly(...)`, plus type/length checks and `updatedAt == request.time`); everything else server (the rules tests deny a client write of `termsVersion` or `termsAcceptedAt`). Created/refreshed by `ensureProfile` and by `createCompany` (D-033).

### 3.2 `users/{uid}/memberships/{companyId}`
`{ companyId, companyName (snapshot), role, status: 'active'|'removed', joinedAt, companyStatus?: 'active'|'deactivated' }` — **R(self)**, **W server**. Maintained transactionally with `members/{uid}`; `companyName` refreshed on rename; `companyStatus` set on every active member's mirror by `deactivateCompany`/`reactivateCompany` (D-120; missing means active), so the company list can hide a deactivated company. Used for the company switcher (one cheap query instead of a collection-group query).

### 3.3 `companies/{companyId}`
| Field | Type | Notes |
|---|---|---|
| `name` | string | 2–80 chars after NFKC + whitespace normalization |
| `timezone` | string | IANA, e.g. `America/Toronto` |
| `status` | `'active'\|'deactivated'\|'deletion_pending'` | `deactivated` (D-120): read-only for everyone, hidden from the company list; any manager reactivates it. The entitlement resolver reads it (§7) |
| `deactivation` | `{ by: uid, byName?, at }`? | only while `deactivated` (D-120) |
| `planId` | string | references `plans/{planId}`; `trial` while trialing |
| `accessMode` | `'full'\|'read_only'\|'blocked'` | **UI hint only**; never authoritative (D-006) |
| `accessModeUpdatedAt` | Timestamp | |
| `settings.units` | `{ label, precision }[]` | 1–100 units; `label` ≤ 40 chars after normalization, unique ignoring case; `precision` 0–3 is the default for items that pick the unit (items keep their own). Copied from `platformConfig.defaultUnits` at creation (D-031); custom units are added by the item write ("Other", D-049) | Not edited on the settings page since D-070: the list grows only through the item form's "Other" (server-side, D-049).
| `settings.allowNegativeStock` | boolean | default false |
| `settings.currency?` | one of `USD`, `CAD`, `EUR`, `GBP`, `AUD`, `NZD`, `MXN`, `INR`, `CHF`, `AED` | the company's currency (D-136), for showing unit costs; all ten have two decimals. Optional: missing means `USD`, so no migration. Costs carry no currency of their own, so a change relabels them, never converts them. Read since D-136 slice A2; written by `updateCompanySettings` since slice A3 (managers, audited as codes) |
| `settings.employees?` | `{ addItems?, editItems?, setStockLevels?, addCustomFields?, receiveDeliveries?, seeItemCosts? }`, booleans | what every employee of the company may do (D-135). `seeItemCosts` (D-136, default off) is a view switch: only the `itemCosts` rule reads it, and only a stored `true` opens it. Since slice A3 every save that changes a switch stores all six (a save without the sixth, from an older web, keeps what is in force). Optional and partial: missing means the default (`EMPLOYEE_SWITCH_DEFAULTS`: all on except `editItems` and `seeItemCosts`), which is the behaviour before switches, so no migration. Read by the entitlement step and every write transaction from the company document they already read (no extra read). Written only by `updateCompanySettings` (managers, audited; all six keys on every save that changes one). The web reads it from the company-document listener screens already hold (`useCompanyHeader`), so a manager's change reaches open screens with no extra read beyond the listener's one update |
| `settings.followUp` | `{ minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 }` (whole days, 1–30; 0–20 per request; D-070) | timing limits for the Follow-up action (FR-LOW-03) |
| `settings.lowStock` | `{ digest: boolean }` | alert tuning (extendable) |
| `settings.notificationDefaults` | map alertType→channels | manager-configured defaults |
| `settings.smsAlerts?` | `{ enabled, mode: 'managers' \| 'chosen', recipients: uid[] (≤ 2), updatedAt, updatedBy }` | the company's low-stock texts (D-202): missing means off (no migration). `managers`: every active manager who turned texts on; `chosen`: only the 1–2 chosen active members, any role (`recipients` empty for `managers`; `chosen` may be left empty when a chosen member is removed). **Uids only**, never a name or number: every member reads the company document, which is how a chosen person's Home and account menu know. Written only by `updateSmsAlertSettings` (managers, audited) and by member removal (takes the uid off). Read by the dispatcher's fan-out and send (from the company document they already read) and by the web's company listener (`useCompanyHeader`) |
| ~~`phone`, `address`~~ | removed (D-070) | Removed from every `pilotbin-dev` company by the D-070 migration (2026-10-22); the company schema refuses them |
| `deletion` | `{ requestedBy, requestedAt, scheduledFor }?` | present when `deletion_pending` |
| `createdAt`, `createdBy`, `updatedAt`, `version` | | |

Access: **R(active member)**, **W server**. Operator scripts use the Admin SDK under cloud IAM (no in-product admin role).

### 3.4 `companies/{cid}/members/{uid}`
| Field | Type | Notes |
|---|---|---|
| `uid` | string | = doc ID |
| `email`, `displayName` | string | snapshots |
| `role` | `'employee'\|'manager'` | |
| `status` | `'active'\|'removed'` | `removed` kept for history/audit; a deleted user's (D-177) has `email: 'deleted-member@deleted.invalid'`, `displayName: 'Former member'` and `removedBy: 'operator'` |
| `joinedAt`, `invitedBy`, `removedAt?`, `removedBy?` | | `invitedBy` is `null` for the founding manager |

Access: **R(active manager: all; another active member: their own only)** (D-096, replacing "every member reads the list", U-010), **W server**. The app reads the signed-in user's own document for the role and status; only a manager's Members page lists the collection. "Who did this" never reads members: movements, audit entries and items carry name snapshots (`performedByName`, `actorName`, `createdByName`). The rules' membership check reads this doc (D-004): `status == 'active'`.

### 3.5 `companies/{cid}/invites/{inviteId}`
`{ email (trimmed, lowercase), role, status: 'pending'|'accepted'|'revoked'|'expired', tokenHash, expiresAt, createdBy, createdByName?, createdAt, acceptedBy?, acceptedAt?, revokedBy?, revokedAt? }` (D-067).
`inviteId` is a random auto-ID. `tokenHash` = SHA-256 (hex) of a 256-bit random token that is shown once, in the `inviteMember` response, and travels only in the link's fragment. **R(manager)**, **W server**. A pending invite counts toward `maxMembers` until it is accepted, revoked, replaced (re-invite of the same email) or expired (marked lazily: on accept, or when `inviteMember` is at the limit).

### 3.6 `companies/{cid}/meta/usage` and `meta/counters`
`usage`: `{ itemCount, activeMemberCount, pendingInviteCount, storageBytes }`. Created by `createCompany` (one active member); existing companies get it from `scripts/operator/backfill-usage.mjs`. A missing or malformed `usage` fails closed with `INTERNAL` (D-067). `counters`: `{ purchaseOrder: n }`. `importLock` (D-143): `{ jobId, until }`, the company's one active import; free when its job has ended or `until` has passed (and the job is still before its commit); **no client access**. **R(manager)** (usage only), **W server** in the same transaction as the operation they gate. During imports they are updated **once per chunk**, not per row, to avoid hot-document contention (R-08).

### 3.7 `companies/{cid}/billing/subscription`
| Field | Type | Notes |
|---|---|---|
| `status` | `'trialing'\|'trial_expired'\|'active'\|'past_due'\|'canceled'\|'suspended'` | server-written (scheduler, webhook, operator script) |
| `trialStartedAt`, `trialEndsAt` | Timestamp | |
| `trialExtendedBy?` | string | `operatorAuditLog/<id>` of the last `extend-trial` (D-069) |
| `trialExtensionReason?` | string | unused: the reason lives only in `operatorAuditLog`, because managers can read this document (D-069) |
| `suspendedAt?`, `suspendedFromStatus?` | Timestamp, status | set by `suspend-company`, removed by `unsuspend-company`; `suspendedFromStatus` is the status to restore, never `suspended` (D-069) |
| `planId` | string | |
| `currentPeriodStart`, `currentPeriodEnd` | Timestamp? | "paid through" |
| `cancelAtPeriodEnd` | boolean | |
| `canceledAt?` | Timestamp | |
| `graceEndsAt?` | Timestamp | set on payment failure |
| `lastPaymentFailureAt?` | Timestamp | |
| `provider` | `'none'\|'stripe'` | |
| `providerCustomerId?`, `providerSubscriptionId?` | string | opaque IDs; no card data ever |
| `lastProviderEventId?`, `lastProviderEventAt?` | | debugging/ordering |
| `limitOverrides?` | map | per-company exceptions (operator script only) |
| `covers?` | `{ companyId, companyName }[]`, at most 2 | D-200: on a Premium company, the companies its subscription includes; written by `createCompany`, the webhook and the deletion tool |
| `coveredBy?` | `{ companyId, companyName }` | D-200: this company is included in that company's Premium; the billing fields above are a copy of its, kept by the server (`provider: 'none'`). Removed when the company subscribes on its own |
| `updatedAt`, `version` | | |

Access: **R(manager)**; **W server only** — no rule or callable allows clients to change these fields.

### 3.8 `categories`, `suppliers`, `locations`
- **categories:** `{ name, nameLower, status, createdAt, createdBy, updatedAt, version }`
- **suppliers:** `{ name, nameLower, contactName?, email?, phone?, notes?, status, … }`
- **locations:** `{ name, nameLower, notes?, status, … }`

`status: 'active'|'archived'`. `nameLower` is the name key: NFKC, whitespace collapsed, trimmed, lower case. Uniqueness of `nameLower` is enforced by the server via a transaction that also writes a **uniqueness guard**: `companies/{cid}/uniq/{kind}_{sha256(nameLower)}` → `{ kind, refId, createdAt }` (server-only; `kind` ∈ `category|supplier|location|sku`; the name itself is not stored in the guard). Avoids query-then-write races. **Archived entries keep their guard** (D-072): the name stays reserved, and a clash with an archived entry is `NAME_TAKEN_ARCHIVED` (`SKU_TAKEN_ARCHIVED` for SKUs) rather than `NAME_TAKEN`. A rename releases the entry's own old guard in the same transaction; a case- or spacing-only rename keeps the guard. At most 500 entries of one kind per company, archived included (D-073). Written only by `createReferenceEntry`, `updateReferenceEntry`, `archiveReferenceEntry` and `restoreReferenceEntry`; their audit entries name the entry and the changed fields, never supplier contact details or notes (D-072, D-073). **R(member)**, **W server**.

### 3.9 `customFields/{fieldId}`
`{ label, type: 'text'|'number'|'date'|'select'|'boolean', options?: { id, label, status: 'active'|'archived' }[] (1–100, select fields only), required: boolean (applies to new items), appliesTo?: 'all'|'some', order, status: 'active'|'archived', createdAt, version }`. Max 25 active per company. Items store values keyed by `fieldId` so renaming labels is safe; a select value is the option `id` (8 letters or digits), so renaming an option is safe too. Option IDs are unique, and labels are unique ignoring case. D-072: the type is fixed after creation; archiving a field keeps item values and restoring brings them back; removing an option archives it so existing values still show; there is no hard delete. **R(member)**, **W server**. **Implemented (D-074):** labels unique ignoring case among the company's fields, archived included; at most 25 active and 100 in all; a new field gets the next `order`; option IDs are 8 letters or digits made by the editor; options can't be removed, only archived; the type can't change. Written only by `createCustomField`, `updateCustomField`, `archiveCustomField`, `restoreCustomField`, which never write items. **`appliesTo` (D-115):** optional; absent means `all`, so fields made before it need no migration. `all`: the field shows on every item; `some`: only on an item with a value for it (`fieldShowsOn`, `packages/shared/src/schemas/inventory.ts`). `required: true` is allowed only with `all`: the schema and the server refuse it with `some` (`INVALID_INPUT`), on create and on an update that would combine them. Set on create and changed by `updateCustomField` (versioned as before); the audit metadata names it.

### 3.10 `items/{itemId}`
| Field | Type | Notes |
|---|---|---|
| `name`, `nameLower` | string | required, ≤120 |
| `nameWords?` | string[] | the name's search keys (D-214): every prefix, ≤ 20 characters, of `nameLower` read from each word start (`nameWords()` in `packages/shared`), at most 2,400. Written with every name by `createItem`, `updateItem` and imports; absent on an item stored before D-214 until `pnpm backfill-search`. Never shown or audited; never changes `updatedAt` or `version` on its own. Queried only by the name search (`array-contains`, composite indexes); its single-field indexes are exempted |
| `sku?`, `skuLower?` | string | unique per company via uniqueness guard; ≤64 |
| `description?` | string | ≤2000 |
| `orderLink?` | string | where to order it (D-097): an `https://` address in the URL parser's normalised form, ≤500, no spaces, no username or password. Any member sets it on a new item; managers change or clear it (`updateItem`). Never fetched by the server, and never copied into audit entries, events or logs (the audit says only `added`, `changed` or `removed`). Not queried, so no index |
| `categoryId?`, `supplierId?`, `locationId?` | string | references; null if none |
| `photo?` | `{ intentId, url, thumbUrl, width, height, sizeBytes, thumbSizeBytes, uploadedBy, uploadedAt }` | JPEG only (D-094). Files at `companies/{cid}/items/{itemId}/photos/{intentId}/photo.jpg` and `thumb.jpg`; the photo ≤ 1600 px a side, the thumbnail ≤ 320 px, each ≤ 2 MB. `url`/`thumbUrl` are Storage download URLs with their tokens (SECURITY §6.4). Changing it updates `updatedAt`/`updatedBy`, never `version` |
| `custom` | map<fieldId, string\|number\|boolean\|Timestamp> | validated against `customFields`; ≤ 100 keys (archived fields keep their values, D-072) |
| `unit` | string | the `label` of one of `settings.units`; a custom label typed via "Other" is added to `settings.units` in the same transaction (D-049) |
| `precision` | 0..3 | decimals allowed for this item |
| `quantity` | number | current stock; ≥ 0 unless negative stock allowed; \|value\| ≤ 1e9 and fits `precision` |
| `minQuantity` | number\|null | null = no threshold tracking; ≥ 0, fits `precision` |
| `reorderTarget?` | number | "order up to"; ≥ 0, fits `precision`. Kept and readable, but no longer written: `createItem`/`updateItem` refuse it (`INVALID_INPUT`, D-136 slice A2), and an edit never clears a stored one |
| `lowStock` | boolean | **derived**: `minQuantity != null && quantity <= minQuantity` (written with every quantity/min change) |
| `status` | `'active'\|'archived'` | |
| `procurement` | `{ state: 'none'\|'reported'\|'ordered', requestId?, reportedAt?, orderedAt?, expectedArrivalDate? ('YYYY-MM-DD'), expectedArrivalTime? ('HH:MM'), overdueFrom?, receivedSoFar? }` (D-125) | denormalized from the item's single open request; **visible to all members**; written only by request transactions (and archiving's close), never with `updatedAt` or `version`; its `requestId` is the one-open-request guard. `none` carries nothing else; `reported` has `reportedAt`; only `ordered` has the date, `overdueFrom` and `receivedSoFar`. "Overdue" is derived at read time (`ordered` and `overdueFrom <= now`). |
| `lastMovementAt?` | Timestamp | |
| `usageFrom?` | Timestamp | when the item's usage began to be stored (D-101): its creation for a newer item, else its first movement after usage was introduced; set once, in the stock transaction |
| `pendingConfirm?`, `confirmRequestId?` | `true`, auto ID | an open confirm request includes this item (D-093, D-109): **both or neither**; `pendingConfirm` is exactly `true` (cleared by removing both, never `false`). Set and cleared only by sending, answering, cancelling and archiving, which never change `updatedAt` or `version`; `updateItem` keeps them. The Items banner counts `pendingConfirm == true` (its automatic single-field index); `confirmRequestId` is never queried, so its single-field index is exempted |
| `createdAt`, `createdBy`, `createdByName`, `updatedAt`, `updatedBy`, `version` | | |

Access: **R(member)**, **W server**. `quantity`/`lowStock` change **only** inside stock transactions (`adjustStock`, `receiveItem`, import commit, `correctMovement`, item create with initial quantity); `updateItem` recomputes `lowStock` only when `minQuantity` changes, from the stored quantity. **Implemented (D-075):** `createItem`, `updateItem` (refused on archived items with `ITEM_ARCHIVED`), `archiveItem`, `restoreItem`; `meta/usage.itemCount` counts active items; stock writes do not bump `version`.

### 3.10a `itemCosts/{itemId}` and `…/costHistory/{entryId}` (D-136)

One document per item that has a unit cost, under the item's own ID; **a missing document means no cost**, and clearing a cost deletes it. Strict schema (`itemCostDocSchema`):

| Field | Type | Notes |
|---|---|---|
| `unitCostMinor` | integer | whole minor units (cents…), 0 to 100,000,000 (1,000,000.00); never a float |
| `updatedAt`, `updatedBy`, `version` | | `version` counts this document's writes (from 1) |

No currency: a cost is shown in the company's current `settings.currency`.

**`costHistory/{entryId}`** (`itemCostHistoryDocSchema`), append-only: `{ unitCostMinor | null, currency, at, by }`, one per change (`null` is a clear), IDs `0001`…`0500`. The 501st change is refused (`COST_HISTORY_FULL`); the history is never trimmed. Named `costHistory`, not `history`, because collection names are unique (D-109).

Access: **R** managers; members only while `settings.employees.seeItemCosts` is exactly `true`; `costHistory` managers only (§8). **W server**: only `createItem` and `updateItem`, in the item's transaction, from a manager (`manage_item_costs`, never switchable), with an `item.cost_changed` audit entry that says `added`, `changed` or `removed` and never the amount.

### 3.11 `stockMovements/{movementId}` (immutable)
| Field | Type | Notes |
|---|---|---|
| `itemId` | string | |
| `itemName`, `unit` | string | snapshots at time of movement |
| `previousQuantity`, `newQuantity`, `delta` | number | `newQuantity = previousQuantity + delta` (after rounding) |
| `source` | `{ type: 'manual'\|'delivery'\|'import'\|'initial'\|'correction', refId?: string }` | `refId` = purchase request ID (delivery) / import job ID / corrected movement ID. |
| `note?` | string | what the person wrote (D-086): plain single-line text, 1–200 characters. Only here: never in audit entries, Activity, events or logs. Replaces D-025's "no reason field". |
| `usage?` | `{ at, used, received, countedLower, countedHigher }` | what the movement adds to the item's Used and Received (D-101), set when it is created, never changed. **All four amounts on every new movement, with explicit zeros** (the usage index holds only documents with every field; `createMovement` refuses one without them). `countedLower`/`countedHigher` are 0 for now. `at` is the movement's time, or for a correction the corrected movement's. Absent on movements written before D-101 |
| `mode?` | `'delta'\|'set'` | how the user entered it (manual) |
| `performedBy`, `performedByName` | string | |
| `requestId` | string | idempotency key (movement ID derived deterministically from `(uid, requestId)`) |
| `correctsMovementId?` | string | for compensating movements |
| `confirm?` | `{ requestId }` | this stock change answered a confirm request (D-093, D-109); only on a `manual` movement (an Update save). History labels it "Confirmed" or "Counted … (was …)" |
| `createdAt` | Timestamp | server time |

Access: **R(member)**, **W server create-only**. No update/delete path exists (D-008). Document ID: `init_{itemId}` for the initial movement (D-075); `mv_{hash(companyId|uid|requestId)}` for manual and delivery movements; `imp_{jobId}_{rowNo}` for imports. **Implemented (D-075):** strict `stockMovementDocSchema` in its full shape; rules (members read, no client writes); only `features/items/repo/movement-repo.ts` reaches the collection (ESLint).

### 3.12 `purchaseRequests/{requestId}` (low-stock report → ordered → received; D-125)
The design and every limit: `docs/design/phase-6-restock.md` §3. **Implemented in Phase 6 slice 1** (`purchaseRequestDocSchema`).

| Field | Type | Notes |
|---|---|---|
| `itemId`, `itemName`, `unit`, `precision` | string, number | snapshots at report time |
| `status` | `'pending'\|'ordered'\|'received'\|'rejected'\|'cancelled'` | |
| `requestedBy`, `requestedByName`, `createdAt` | | the reporter |
| `suggestedQuantity?` | number | > 0, fits `precision` |
| `note?` | string | one line, 1–200 (D-086's rules); on the request only |
| `followUpCount`, `lastFollowUpAt?`, `lastFollowUpBy?` | 0–20, Timestamp, uid | follow-ups by any active member, the limits shared by the report (FR-LOW-03, D-125) |
| `orderedBy?`, `orderedByName?`, `orderedAt?`, `orderedQuantity?`, `supplierId?`, `supplierName?`, `orderId?` | | set by Mark as ordered |
| `expectedArrivalDate?`, `expectedArrivalTime?`, `overdueFrom?` | `'YYYY-MM-DD'`, `'HH:MM'`, Timestamp | the estimate as typed in the company's zone, and when it becomes overdue; required when ordered |
| `arrivalChangeCount` | 0–10 | date changes; the 11th is refused |
| `receivedQuantity`, `receiptCount` | ≥ 0, 0–20 | deliveries; the 20th must complete or close the order |
| `lastReceivedAt?`, `lastReceivedBy?`, `lastReceivedByName?` | | |
| `closedAt?`, `closedBy?`, `closedByName?`, `closeReason?` | | `received`, `rejected`, `withdrawn`, `cancelled` or `item_archived` |
| `decisionNote?` | string | Don't order's reason (required) or a manager's cancel (optional); one line, 1–200; on the request only |
| `updatedAt`, `version` | | every write; `version` ≤ 52 |

**One open request per item** (`pending` or `ordered`): **the item's `procurement.requestId` is the guard** (D-125; no `uniq/openreq_*` document). Every request transaction reads and writes the item, so two reports for one item conflict on it, and the loser re-runs and is refused with `REQUEST_ALREADY_OPEN`.

Subcollection `history/{entryId}`: `{ type: 'reported'|'follow_up'|'ordered'|'arrival_changed'|'received_partial'|'received_complete'|'rejected'|'withdrawn'|'cancelled'|'item_archived', actorUid, actorName, at, opId, fromStatus?, toStatus, quantity?, expectedArrivalDate?, expectedArrivalTime?, followUpNumber? }` — **append-only**, never a note. ID `{version, 4 digits}_{type}` (e.g. `0007_ordered`), so ID order is write order; `opId` (derived from the caller and the submission) lets a retried call find its entry. At most 52 per request.

Access: **R(active member)** — requests are visible to all members (transparency; D-026) — **W server**.

### 3.13 `purchaseOrders/{orderId}` (group of requests marked Ordered together; D-125)
`{ requestIds: string[] (2–50, distinct), itemCount, supplierId?, supplierName?, expectedArrivalDate, expectedArrivalTime?, overdueFrom, orderedBy, orderedByName, orderedAt, createdAt }`. Created by `markOrdered` only when two or more requests are ordered together; written once, never updated. **No order number** (no per-company counter document). Per-request estimates remain authoritative. **R(member)**, **W server**.

### 3.14 (merged) Shortage reports
Low-stock/shortage reports are `purchaseRequests` (§3.12); there is no separate collection.

### 3.15 (removed) Receipts
Receiving is recorded by a stock movement (`source.type='delivery'`, `refId=requestId`) plus the request's `receivedQuantity` and history entries; there is no separate receipts collection.


### 3.16 `importJobs/{jobId}` (D-133, D-143)
| Field | Notes |
|---|---|
| `status` | `uploaded, parsing, needs_mapping, validating, preview_ready, committing, paused, completed, completed_with_errors, failed, cancelled, expired`. Open (holds the lock, 24 hours of no activity at most): `uploaded` … `preview_ready`; ended: `completed`, `completed_with_errors`, `failed`, `cancelled`, `expired` |
| `file` | `{ name (≤ 120, NFKC, control characters removed; display only), sizeBytes (as declared), kind: 'xlsx'\|'csv', format? (what the bytes were, after startParse) }`. The path is derived: `importFiles/{cid}/{jobId}/source` |
| `sheets?` | `[{ name (≤ 100), rows, columns (estimates; null when unknown), headerRow (1-based; null without a preview), emptyFormulaCells, previewed }]` (≤ 50) |
| `config?` | `{ sheetName, headerRow, mapping: { target → column }, matchKey: 'sku'\|'name', existing: 'update'\|'skip'\|'fail', createNew, quantityMode: 'set'\|'add'\|'ignore' (required, no default), decimalSeparator: '.'\|',', unknownRefs: 'create'\|'blank'\|'error', templateId? }` (slice 4) |
| `summary?` | after a preview (D-144): `{ new, updated, unchanged, problem, quantityChanges (existing items whose stock changes; not new items), newReferences: { category, supplier, location }: names to create (≤ 500 each), docs: row documents per outcome, rowsRead, columns: names as the screens show them (≤ 50), emptyFormulaCells, decimalAsk? (a value that reads either way), planRoom (more items the plan allows), reportRows, reportTruncated }` |
| `previewAt?`, `previewRequestId?`, `previewStartedAt?` | the preview's time (valid 24 hours), the request that made it (its retry returns it), and when the running one began (D-144) |
| `progress?` | `{ nextDoc, docsTotal, references?, applied, skipped, conflicts, failed, pausedReason?: 'read_only'\|'committer'\|'retries' }`: the commit's checkpoint (D-153). `nextDoc` indexes the New documents then the Updated ones (`importCommitDocIds`); `references` counts the preview's new names created so far (they come first, 100 per transaction) |
| `result?` | `{ created, updated, changedMeanwhile, notImported, lowCount, outCount, items[≤ 20]: { itemId, itemName, quantity, minQuantity }, notApplied[≤ 20]: { rowNo, label?, status: 'conflict'\|'failed', problem? }, reportRows? }`: what a finished commit did (D-159 §9), written by the end's own transaction so the result screen reads it with the job, never the row documents. `notImported` counts commit failures and the preview's problem rows (as `import.completed` says); `label` is the row's Name cell, else its SKU; `reportRows` is set once the final problem report is written. No extra reads or writes: one more field on an update the end already makes, and one small update after the report |
| `errorCode?` | a refusal code (§13 of the design note) or `UPLOAD_EXPIRED`, when `failed` |
| `createdBy`, `createdByName?`, `createdAt`, `updatedAt`, `expiresAt` (every step moves it 24 hours on), `parseStartedAt?`, `parsedAt?`, `previewAt?`, `committedBy?`, `committedAt?`, `completedAt?`, `cancelledBy?`, `cancelledAt?` | |
| `committedByName?`, `commitRequestId?`, `commitRound?`, `progressAt?`, `pausedAt?`, `resumedBy?`, `resumedAt?` | the commit (D-153): who commits now (a resume takes over) and their name for the movements and audit; the commit call's request ID, which every movement and audit entry it writes carries; the chain's round (0, +1 per resume; a task of an older round stops); the last progress (Resume is offered after 15 minutes without) |

`rows/{docId}`: **`sheet_0001`…`sheet_0010`** (D-143): `{ kind: 'sheet', sheetIndex, sheetName, rows: [{ rowNo, cells[≤ 50] }] (≤ 20) }`, a sheet's first rows for the Sheet step, text trimmed to 150 characters (the job document can't hold 10 sheets' worth). **The outcome documents** (D-144) `create_0001`…, `update_0001`…, `unchanged_0001`…, `problem_0001`…: `{ kind: 'rows', outcome: 'new'|'updated'|'unchanged'|'problem', rows[1–50], committed? }`, in file order, **at most 50 rows and closed early before 700 KB**. Each row: `{ rowNo, cells: [{ column, value }] (the mapped columns, trimmed to 150), skipped?, itemId?, baseVersion?, baseQuantity? (the item at the preview), changes: [{ field, from, to } | the quantity's { mode, from, to | add }], write? (what the commit writes: a new item's values, an update's changes, references by ID or a name to create, the quantity to set or add), problems: [{ code, column?, value?, limit?, rows? (≤ 20), count?, kind?, reason? }] }`. A rerun replaces them; the sheet previews stay. Slice 5 adds each row's `result`.
**The commit's result per row (D-153):** `result?: { status: 'applied'|'conflict'|'failed', problems?[≤ 5] (the commit-time codes: `ROW_CHANGED`, `ROW_STOCK_CHANGED`, `ROW_ITEM_ARCHIVED`, `ROW_SKU_TAKEN`, `ROW_PLAN_LIMIT`, `ROW_NEGATIVE`, `ROW_REF_ARCHIVED`, `ROW_REF_LIMIT`; on an applied row, `ROW_COST_HISTORY_FULL` when its cost was left as it was), left?: { itemName, quantity, minQuantity } (an applied row that left its item low or out) }`, written with `committed: true` in the document's own transaction; a New row also gets the `itemId` it made.

**R(manager)**, **W server**. Expiry: rows deleted after 30 days (deferred to Phase 8, D-133 §17 Q17); job metadata retained (history).

### 3.17 `importTemplates/{templateId}`
`{ name (≤ 60), nameLower, mapping, headerSignature ('h1-' and 16 hex digits: the normalized header names, hashed), matchKey, createdBy, createdAt, updatedAt, lastUsedAt? }`, never a quantity mode (D-133 §17 Q2) — **R(manager)** (D-143), **W server** (`saveImportTemplate`, which also renames and remaps one, and `deleteImportTemplate`, D-144; at most 20, names unique ignoring case). Used to auto-suggest mappings when a new file's `headerSignature` matches.

### 3.18 `exportJobs/{jobId}` (not used: D-173)
**Not written.** The export (D-173) builds the file on request and returns it in `exportData`'s answer; nothing is stored, so there is no job document, Storage path or signed URL. The collection, its rule (managers read) and the planned shape below stay reserved in case exports are ever stored. *Planned shape:* `{ scope, format, status, requestedBy, requestedByName, createdAt, completedAt?, storagePath?, sizeBytes?, expiresAt, rowCounts? }`.

### 3.19 `events/{eventId}`
`{ type: 'item.low_stock'|'request.created'|'request.follow_up'|'request.ordered'|'request.eta_changed'|'request.received'|'request.rejected'|'order.overdue'|'import.completed'|'trial.ending'|'trial.expired'|…, dedupeKey, payload (bounded, no PII beyond ids/names), createdAt, processedAt?, processing: 'pending'|'done'|'failed' }`. Deterministic IDs, e.g. `lowstock_{itemId}_{movementId}`. **`import.completed` (D-153):** one per finished import, at `import_completed_{jobId}`, payload `{ jobId, created, updated, lowCount, outCount }` and, outside the payload (as `audience` on a confirm request), `items[≤ 20]: { itemId, itemName, quantity, minQuantity }` that the import left low or out; an import writes no `item.low_stock` events. **No client access.** Written from Phase 2 by `sweepTrials`: `trial.expired` at `trial_expired_{trialEndsAtMs}`, payload `{ companyId, trialEndsAt }` (D-069). **`billing.payment_failed` (D-178 slice 6):** written by `stripeWebhook` in its transaction when a failed payment starts a grace period, once per episode, at `billing_payment_failed_{failedAtMs}`, payload `{ companyId, planId, failedAt, graceEndsAt }`; record only (no alert sends it yet). **`company.deactivated` / `company.reactivated` (D-120):** at `company_deactivated_{ms}` / `company_reactivated_{ms}`, payload `{ companyId, byUid }`, for telling the other managers (Phase 9). The future dispatcher must skip events older than 24 hours (`EVENT_MAX_AGE_HOURS`). **`item.low_stock` (D-083):** written by `adjustStock` in its own transaction when a change takes the item from not low to low, at `lowstock_{itemId}_{movementId}`, with payload `{ itemId, itemName, unit, quantity, minQuantity, movementId }`. There is no `item.out_of_stock`: the quantity in the payload says it. **`stock.confirm_requested` (D-093, D-109):** written by `sendConfirmRequest` with the request, at `confirm_requested_{confirmRequestId}`, payload `{ confirmRequestId, itemCount, dueAtMs }` (never the message); the Phase 9 dispatcher turns it into notifications. **`stock.confirm_requested`** (D-093, D-109, D-111): at `confirm_requested_{confirmRequestId}`, payload `{ confirmRequestId, itemCount, dueAtMs }`, and a top-level **`audience`** (`{ kind: 'everyone' }` or `{ kind: 'people', uids }`, the request's own) so the dispatcher notifies only them; only this type may carry `audience` (the payload holds single values only); its events from before D-111 have none.

### 3.20 `notifications/{notificationId}`
`{ recipientUid, type, title, body, link? (in-app route), eventId, isRead: boolean, readAt?, createdAt, expiresAt? }`. **R(self: `recipientUid == auth.uid` and active member)**. **W(self-limited)**: update only `isRead` and `readAt` (or via callable). Retention: auto-delete after 90 days.

### 3.21 `notificationPreferences/{uid}`
`{ channels: { [alertType]: { in_app: boolean, email: boolean, push: boolean, sms: boolean } }, quietHours?: {…}, updatedAt }`. Company defaults live in `settings.notificationDefaults`. **R(self)**; **W server** (callable validates that SMS/push require a verified phone/device, post-MVP).

### 3.22 `notificationDeliveries/{deliveryId}`
`{ eventId, notificationId?, recipientUid, channel: 'in_app'|'email'|'push'|'sms', status: 'pending'|'sent'|'failed'|'retrying'|'suppressed', attempts, lastAttemptAt?, nextAttemptAt?, errorCode?, providerMessageId?, dedupeKey, createdAt }`. **No client access.** Unique `dedupeKey` per (recipient, channel, window) enforced through deterministic IDs.

**As built (D-180):** under `companies/{cid}/notificationDeliveries`, `channel: 'email' | 'sms'` (texts since S2; since D-202 their IDs are `sms_<uid>_item_<itemId>_<YYYY-MM-DD>`, one per item per person per company day), 30-day TTL; no address, number or item name (a text's item name and quantity are read from the item when it is sent, D-202). **Texts (S1–S3):** `users/{uid}/private/sms` `{ phone?, verifiedAt?, consent?: { version, text, at }, pending?: { phone, codeHash, expiresAt, tries }, updatedAt }`, **server-only** (deleted with the account); `smsOptOuts/{phone}` `{ status: 'opted_out' | 'opted_in', keyword, changedAt }`, server-only, kept after an account is deleted (lawyer); `users/{uid}/notificationSettings/{cid}.sms?: { stockAlerts: 'on' | 'off' }` (since D-202 any member's: a chosen employee's too; an explicit `off` is "No thanks"). Details: design/notifications.md §23, §24.

### 3.23 `users/{uid}/devices/{deviceId}` (post-MVP)
`{ platform: 'ios'|'android'|'web', pushToken, appVersion, createdAt, lastSeenAt, disabledAt? }`. **No client read** (tokens are sensitive); register/remove through callables.

### 3.24 `auditLog/{auditId}` (immutable)
`{ action: string (`area.verb`, e.g. 'member.role_changed', 'settings.updated', 'import.committed', 'export.requested', 'item.unit_changed', 'company.deletion_requested', 'operator.trial_extended', 'operator.suspended', 'operator.unsuspended', 'operator.settings_migrated', 'billing.trial_expired', 'billing.status_changed', 'confirm_request.created' (metadata `itemCount`, `skipped`, `scope`, `dueDays`), 'confirm_request.cancelled' (metadata `itemCount`, `remaining`); neither ever holds the message), actorType: 'user'|'operator'|'system', actorUid?, actorName?, targetType?, targetId?, summary, metadata (flat: ≤ 20 keys, primitive values, strings ≤ 500 chars; secrets stripped), requestId, createdAt }`. **R(manager)**; **W server create-only**. Never stores raw IPs/emails unless required for security events.

### 3.25 (removed) Support grants
There are no in-product support grants or platform-admin reads of tenant data. Break-glass access is by named owners through cloud IAM and is logged (SECURITY §11).


### 3.25a `uploadIntents/{intentId}`
One kind per upload. **`item_photo`:** `{ kind, itemId, createdBy, createdAt, expiresAt (10 min), maxBytes (2 MB, per file), contentType ('image/jpeg'), photoToken, thumbToken, used, usedAt? }` (D-094). **`import_source`** (D-143): `{ kind, jobId, createdBy, createdAt, expiresAt (10 min), maxBytes (the plan's cap, ≤ 5 MB), contentType (the xlsx type or 'text/csv', by the job's kind), used, usedAt? }`, at `uploadIntents/{jobId}`, created by `createImportJob` with the job and used up by `startParse` (or `cancelImport`); Storage Rules allow `create` of `importFiles/{cid}/{jobId}/source` for an active manager with it. Created by `createUploadIntent` after the role, entitlement and rate-limit checks; the ID is derived from the caller's requestId. Read by **Storage Rules** (cross-service) to allow the upload of `staging/{cid}/{intentId}/photo.jpg` and `thumb.jpg`; the tokens are the download tokens the stored files get, so every attach of one intent writes the same files. **No client access** through Firestore rules. Used intents stay as the record of the upload; a cleanup job for old intents is a later item.

### 3.27 `confirmRequests/{requestId}` and `…/requestItems/{itemId}` (D-093, D-109, D-111)
**The request:** `{ message (1–300, single line, D-086's rules), scope ({ kind: 'items' } | { kind: 'category' | 'location', id }), itemCount (1–200), remaining (0–itemCount), status ('open' | 'done' | 'cancelled'), dueAt, createdBy, createdByName (snapshot), createdAt, updatedAt, doneAt?, cancelledBy?, cancelledByName?, cancelledAt?, audience?, audienceKeys?, confirmRequestId? }`. Open has items left; **done** exactly when nothing remains, always with `doneAt` (and only then); **cancelled** always names who and when (and only then). No auto-close: past `dueAt` the app shows Overdue. The audit entry never holds the message.

**Who is asked (D-111), on the request only:** `audience` is `{ kind: 'everyone' }` or `{ kind: 'people', uids }` (1–20 active members of any role, no repeats; the string `'everyone'` is never a uid); `audienceKeys` is `['everyone']` or those uids, the one array the rules and a member's queries match on; `confirmRequestId` is the request's own ID as a field, so the item page can find its request by a field filter (a document-ID filter is judged by the rules as a read of that document, refused for a member it isn't meant for, where a field filter just returns nothing). The three go together; requests made before D-111 have none (managers see them as "Everyone"; members can't read them). No names on the request (they would tell an employee who else was asked). **Items never carry the audience** (owner): an item keeps only `pendingConfirm` and `confirmRequestId`, and every member reads items.

**Its `requestItems`** (one per item asked about, the item's ID): `{ itemName, unit (snapshots), status ('open' | 'answered' | 'archived'), movementId?, answeredBy?, answeredByName?, answeredAt?, answeredQuantity? }`, with the whole answer when answered and none of it otherwise, so the Requests view reads neither members nor movements. The subcollection is named **`requestItems`**, not `items`, so it is not in the company items' collection group: an `items` index or exemption never applies to it (D-109; a registry test keeps every collection name distinct). It needs **no index or exemption of its own**: the Requests view lists one request's items (at most 200, read in pages of 25 by document order), with no filter or sort that needs a composite index, and its fields are short snapshots, so the automatic single-field indexes cost little.

Access (D-111): **managers read all; another active member reads a request only when its `audienceKeys` hold `'everyone'` or their uid, and its `requestItems` by the same test on the parent request** (one `get()` of the request per query or read, the only rules read of a document other than the caller's member document; R-06); **W server only**. A member's queries say which key they ask for (`audienceKeys array-contains`), so the rules can prove them: two queries, `'everyone'` and their uid, for the open-requests list, the banner (`sum('remaining')` over each) and the item page (`confirmRequestId == id` with each key). The owner's numbers: at most 200 items per request, **100 open requests per company** (D-110; 20 before, D-109), counted by a `count()` inside the send transaction, due in 7 days by default (1–30). **Fixed product limits, not plan limits** (D-109): the same for every plan, not in `plans/*` or `limitOverrides`. **Written by slice 2 (D-109):** `sendConfirmRequest` (the request, its `requestItems`, the two item fields, the audit entry and the event, in one transaction; since slice 2b, D-111, also the request's `audience`, `audienceKeys` and `confirmRequestId`, after checking each chosen uid is an active member, any role, else `MEMBER_NOT_FOUND`; the audit entry's metadata adds `audience` (`'everyone'` or `'people'`) and, for people, `audienceCount` and `audienceNames`, a snapshot of at most 500 characters, as many names as fit and "+N"); an Update save on a pending item (`adjustStock`: the request item answered, the request counting down, `done` at 0, the item's fields removed, `confirm` on the movement); `archiveItem` (the request item `archived`, the request counting down); `cancelConfirmRequest` (the request cancelled, the fields removed from its still-open items, which stay `open`). None of these change an item's `updatedAt` or `version`, except the stock change and the archive themselves, as always.

### 3.26 Global collections
- **`plans/{planId}`:** `{ name, active, sortOrder, limits: { maxItems, maxMembers, maxImportRows, maxImportFileMb, maxStorageMb, maxCustomFields }, features: { importTemplates, notificationsSms, … }, stripe?: { productId, priceIds: {monthly,yearly} }, updatedAt, updatedBy }` — **no client access** (D-050; the UI gets plan details from callables), **W operator script only**. Seeded: `trial` (active; from `scripts/seed/config.json`, D-048; its limits are placeholders until confirmed) and the inactive placeholders `starter` and `business` (D-061; pricing is configuration, U-012). Limits are read from the plan named by `billing/subscription.planId`, with `limitOverrides` winning per key; a missing or malformed plan or subscription refuses the operation (D-061).
- **`platformConfig/global`:** `{ trialDays: 30, repeatTrialDays: 0 (0–365, ≤ trialDays; D-057), rateLimits: { writesPerMinutePerUser: 60, companyCreationsPerHourPerUser: 5, invitesPerDayPerCompany: 20, photoUploadsPerHourPerUser: 60 (optional in the schema; createUploadIntent fails closed without it, D-094), and one per restock callable, per user per hour (D-125, each optional, each callable failing closed without its own): reportLowStockPerHourPerUser: 60, sendFollowUpPerHourPerUser: 30, cancelPurchaseRequestPerHourPerUser: 60, rejectPurchaseRequestPerHourPerUser: 120, markOrderedPerHourPerUser: 60, updateExpectedArrivalPerHourPerUser: 60, receiveItemPerHourPerUser: 120, and one per import callable (D-143, each optional, each failing closed without its own): createImportJobPerHourPerUser: 10, runPreviewPerHourPerUser: 30, commitImportPerHourPerUser: 5, downloadImportReportPerHourPerUser: 30, and the export's (D-173, failing closed without it): exportsPerHourPerUser: 10, and the marketing site's forms (each optional, both forms failing closed without them): siteFormsPerHourPerIp: 5, siteFormsPerDayGlobal: 500 } (D-062), inviteExpiryDays: 7 (D-063), recentSignInMinutes: 5 (D-064), trialBannerDays: 30 (D-065; 7 until 2026-11-18), maxCompaniesPerUser: 5, defaultUnits: { label, precision }[] (same rules as settings.units, D-049), defaultTimezone, graceDays: 7, webhookToleranceHours: 72, exportLinkMinutes: 10, exportRetentionDays: 7 (both unused since D-173: nothing is stored), importRowLimitDefault: 5000, featureFlags: {...} (`companyCreation: true` opens company creation to everyone, D-169: missing or anything but `true` is the closed beta; `siteForms: true` switches the site's forms on; anything else is off), updatedAt, updatedBy }` — **no client access** (D-040); the UI gets only needed values through callable responses. **W operator script / seed only.** Phase 1 seeds `trialDays`, `repeatTrialDays`, `maxCompaniesPerUser`, `defaultUnits`, `defaultTimezone` (D-031, D-057); Phase 2 adds `rateLimits` and the other keys above. **`rateLimits` is required** (D-066): a config without it makes every authenticated callable fail closed with `INTERNAL`. **`inviteExpiryDays`, `recentSignInMinutes` and `trialBannerDays` are required** from slice 3 (D-067).
- **`trialClaims/{claimId}`:** `{ kind: 'email'|'uid', keyVersion: 1, firstClaimedAt, lastClaimedAt, claimCount, expiresAt }` (`expiresAt` since D-188: `lastClaimedAt` + 3 years, rewritten with every claim; a TTL policy deletes the claim then; older claims get it from `scripts/operator/backfill-trial-claims.mjs`). The ID is `v1_e_<HMAC(normalized email)>` or `v1_u_<HMAC(uid)>` (key in Secret Manager). It never holds the email, the uid or a company ID. Written only in the `createCompany` transaction (D-057). It survives company and account deletion; retention is 3 years after `lastClaimedAt`, by the TTL policy on `expiresAt` (D-188). **No client access.**
- **`rateLimits/{limit}:{subject}:{windowIndex}`:** `{ limit, subject, windowStart, count, expiresAt }` (D-066). `subject` is `u:<uid>` or `c:<companyId>`, both verified on the server, or, for the marketing site's forms only, `i:<HMAC-SHA256 of the caller's address under SITE_IP_SALT>` (never the address) or `g:all` (the project-wide ceiling); `windowIndex = floor(now / windowMs)` with UTC-aligned windows (minute, hour, UTC day). `expiresAt` = window end + 1 day, deleted by a Firestore TTL policy (declared in `firestore.indexes.json`, D-164). Written only by the server: the callable wrapper (per-user budget) and the business transactions (company creations, invites). Single-field indexes are exempted. **No client access.**
- **`siteWaitlist/{sha256 of the email key}`** (`siteWaitlistDocSchema`; the marketing site, docs/design/marketing-site.md §4): `{ email (NFKC, trimmed, lower-cased: the key), shopAnswer? (≤ 1,000), consentVersion, consentText (the server's text for that version, never the browser's), page, createdAt (the first time, kept), lastSubmittedAt, submissions }`. The same address again updates the entry (the latest answer, unless the new submission has none). Kept until the person unsubscribes or asks for deletion (`pnpm site-forms --delete`). Written only by `joinWaitlist`. **No client access.**
- **`siteContactMessages/{messageId}`** (`siteContactMessageDocSchema`): `{ name, email (lower-cased), business?, topic (one of five), message (≤ 2,000), consentVersion, consentText, page, status: 'new', createdAt, deleteAt (createdAt + 12 months) }`, removed by a TTL policy on `deleteAt` (declared in `firestore.indexes.json`, D-164; checked in RELEASE_RUNBOOK §7.0 step 4); `deleteAt`'s single-field index is exempted. Written only by `sendContactMessage`. **No client access.**
- **`siteBookingRequests/{requestId}`** (`siteBookingRequestDocSchema`, D-203): `{ topic, importMethod?, itemCount? (import help only), meeting ('zoom' | 'in_person'), city? (in person only, a GTA city), times (2–3 of { date 'YYYY-MM-DD', period }), name, email (lower-cased), business, phone?, industry, locations, teamSize, note? (≤ 1,000), consentVersion, consentText, page, status ('new' | 'cancelled'), cancelledAt? (when cancelled), emailStatus ('pending' | 'sent' | 'failed', the email to hello@), createdAt, deleteAt (createdAt + 12 months) }`, removed by a TTL policy on `deleteAt` (declared in `firestore.indexes.json`); `deleteAt`'s single-field index is exempted. Written by `requestBooking` (always `status: 'new'`) and by the operator script's `--cancel`, which sets `cancelled` and `cancelledAt` when the person cancels by email (owner, 2026-11-23); the operator script and `delete-user` find a person's by `email` (an automatic single-field index). **No client access.**
- **`betaAllowlist/{sha256 of the email key}`** (`betaAllowlistDocSchema`, D-169): `{ email (NFKC, trimmed, lower-cased: the key), addedAt, addedBy (the operator's verified email, or `emulator`) }`. Keyed as `siteWaitlist` is. While `featureFlags.companyCreation` is not `true`, `createCompany` reads the caller's entry (by their verified email) in its transaction, and refuses `SIGN_UP_CLOSED` without one. Written only by the `pnpm beta-access` operator command (`--add`, `--remove`, `--list`). **No client access.**
- **`billingEvents/{providerEventId}`:** `{ type, receivedAt, processedAt?, companyId?, outcome }` — **no client access.**
- **`operatorAuditLog/{auditId}`** (D-177 adds `operator.company_deleted` `{ companyId, operatorEmail, reasonCode, requestId, counts, createdAt }` and `operator.user_deleted` `{ operatorEmail, reasonCode, requestId, companies[], soleCompaniesDeleted[], counts: { memberships, siteEntries, allowlist }, createdAt }`, which hold no uid or email of the person and no company audit mirror): every operator-script action (e.g. trial extension, suspension, plan change), mirrored into the affected company's `auditLog` with `actorType: 'operator'` and actor name "Pilotbin". Fields (D-069): `{ action: 'operator.trial_extended'|'operator.suspended'|'operator.unsuspended', companyId, operatorEmail (the verified IAM principal), reason (1–300 chars), before: { status, trialEndsAt }, after: { status, trialEndsAt }, requestId (shared with the company entry), companyAuditId, createdAt }`; the D-070 migration's entries have `action: 'operator.settings_migrated'` and `changedFields` (field names only) instead of `before`/`after`. The operator's email and the reason never appear in the company's audit log or subscription. **No client access.**
- **`deletedCompanies/{companyId}`** (`deletedCompanyDocSchema`, D-177): `{ status: 'purging'|'done', requestedBy: 'operator', reasonCode ('owner_request'|'user_request'|'test_data'|'abuse'), requestId, deletedAt, phase (the next purge phase, `COMPANY_PURGE_PHASES`), counts (per phase), lastProgressAt, finishedAt? (exactly when done) }` — no name, member or uid. Prevents ID reuse, lets a purge resume, and lists what a backup restore must delete again. Kept indefinitely. Written only by the operator deletion tool (docs/design/deletion-tools.md); a self-serve flow (FR-LIFE-03) would add the manager's uid to `requestedBy`. **No client access.**

---

## 4. Relationships

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP_MIRROR : has
  COMPANY ||--o{ MEMBER : has
  USER ||--o{ MEMBER : "is (uid)"
  COMPANY ||--|| SUBSCRIPTION : has
  PLAN ||--o{ COMPANY : "limits for"
  COMPANY ||--o{ ITEM : owns
  CATEGORY ||--o{ ITEM : classifies
  SUPPLIER ||--o{ ITEM : supplies
  LOCATION ||--o{ ITEM : stores
  ITEM ||--o{ STOCK_MOVEMENT : "history of"
  ITEM ||--o{ PURCHASE_REQUEST : "requested for"
  PURCHASE_REQUEST }o--o| PURCHASE_ORDER : "grouped in"
  PURCHASE_REQUEST ||--o{ STOCK_MOVEMENT : "receiving creates"
  IMPORT_JOB ||--o{ STOCK_MOVEMENT : "creates"
  COMPANY ||--o{ EVENT : emits
  EVENT ||--o{ NOTIFICATION : "fans out"
  NOTIFICATION ||--o{ DELIVERY : "attempted via"
  COMPANY ||--o{ AUDIT_LOG : records
```

References are by ID (no cascading deletes). Referenced entities are archived, not deleted (FR-REF-04), so IDs never dangle.

---

## 5. Indexes (composite; single-field indexes are automatic)

Defined in `firebase/firestore.indexes.json`. All collection-scoped unless noted. **Every new query needs an index review** (see AI_DEVELOPMENT_GUIDE).

| Collection | Fields | Supports |
|---|---|---|
| `items` | **40 indexes, derived from the 52 list shapes (D-076; out of stock, D-116, adds four shapes and no index):** `status ↑` [, one of `categoryId` / `supplierId` / `locationId` ↑] [, `lowStock ↑`], then `nameLower ↑`, `skuLower ↑`, `quantity ↑` or `updatedAt ↓`; and for the name search (D-214) `nameWords` CONTAINS, then the same equalities and `nameLower ↑` | the item list, its facets, low-stock and out-of-stock filters, sorts and search; the dashboard's counts (D-116); checked both ways against the shapes by `packages/shared/src/inventory/item-list.test.ts` |
| `stockMovements` | `itemId ↑, createdAt ↓` | item History (deployed with Phase 4a, D-083) |
| `stockMovements` | `createdAt ↓` (single-field, auto) | recent activity |
| `stockMovements` | `source.refId ↑, createdAt ↓` | movements of an import or delivery (request) |
| `stockMovements` | `performedBy ↑, createdAt ↓` | "my activity" |
| `purchaseRequests` | `status ↑, createdAt ↓` | Restock's Reported tab; the pending count (D-125) |
| `purchaseRequests` | `status ↑, overdueFrom ↑` | the On order tab, soonest first; the overdue count (D-125) |
| `purchaseRequests` | `status ↑, closedAt ↓` | the Closed tab (`status in [received, rejected, cancelled]`), newest closed first (D-125) |
| `members` | `status ↑, role ↑` | last-manager rule: active managers (D-067) |
| `invites` | `email ↑, status ↑` | the pending invite a re-invite replaces (D-067) |
| `invites` | `status ↑, expiresAt ↑` | overdue pending invites (lazy expiry, D-067) |
| `notifications` | `recipientUid ↑, createdAt ↓`; `recipientUid ↑, isRead ↑, createdAt ↓` | inbox, unread count |
| `auditLog` | `createdAt ↓`; `action ↑, createdAt ↓`; `actorUid ↑, createdAt ↓` | audit views |
| `auditLog` | `targetType ↑, targetId ↑, createdAt ↓` | an item's History for managers (D-083) |
| `importJobs` / `exportJobs` | `createdAt ↓` | history |
| `confirmRequests` | `status ↑, createdAt ↓` | open, overdue and done requests, newest first (D-093, D-109) |
| `confirmRequests` | `audienceKeys CONTAINS, status ↑, createdAt ↓` | a member's open requests, newest first: one query per key, `'everyone'` and their uid (D-111) |
| `confirmRequests` | `audienceKeys CONTAINS, status ↑, remaining ↑` | the banner: `sum('remaining')` over a member's open requests, per key (D-111) |
| **Collection group** `billing` | `status ↑, trialEndsAt ↑` | `sweepTrials`: expired trials (server only; in `firestore.indexes.json` since D-069) |
| **Collection group** `billing` | `status ↑, graceEndsAt ↑`; `status ↑, currentPeriodEnd ↑` | scheduler: grace/period sweeps |
| **Collection group** `notificationDeliveries` | `status ↑, nextAttemptAt ↑` | retry worker |
| **Collection group** `exportJobs`/`importJobs` | `expiresAt ↑` | cleanup |

**Facet strategy:** the UI combines at most **one** facet (category | supplier | location) with the low-stock toggle server-side; additional combinations are filtered client-side over the fetched page. This deliberately avoids the combinatorial index explosion (R-08). Revisit with real usage.

The item page's `audienceKeys array-contains` with `confirmRequestId ==` (D-111) is expected to be served by merging the two automatic single-field indexes; the read-only probe of runbook §28 confirms it on `pilotbin-dev` before rollout.

Single-field index exemptions: disable indexing on large/free-text fields (`description`, `note`, `rows.raw`, `payload`) to cut write cost and index storage. **In the file:** the `rateLimits` fields (D-066), `items.confirmRequestId` (never queried, D-093), and `purchaseRequests.note` and `.decisionNote` (never queried, D-125).

---

## 6. Subscription data model — behavior notes

- **Trial start:** created in the `createCompany` transaction (D-057).
  - **First trial:** `status='trialing'`, `trialEndsAt = trialStartedAt + platformConfig.trialDays`.
  - **Repeat trial** (a trial claim exists for the email or uid, or the creator already created a company): `platformConfig.repeatTrialDays`. With 0 days the company starts `trial_expired` (`trialEndsAt = trialStartedAt`, read-only, export allowed).
- **Trial extension:** `pnpm operator extend-trial --until YYYY-MM-DD` sets `trialEndsAt` to 23:59 that day in the company's time zone, at most 90 days ahead, never earlier than the current end; if status was `trial_expired` it returns to `trialing`. Audited (D-069).
- **Suspension:** `suspend-company` saves the current status in `suspendedFromStatus`; `unsuspend-company` restores it (D-069).
- **`sweepTrials`** (hourly, :05 UTC): `trialing` with `trialEndsAt <= now` → `trial_expired`, plus the hint, one `system` audit entry and one event. Access never waits for it: the resolver already treats an ended trial as read-only (D-059).
- **State machine (server-owned):**
  `trialing → trial_expired` (scheduler/timestamp) · `trialing|trial_expired → active` (checkout success webhook, post-MVP) · `active → past_due` (payment failed webhook; sets `graceEndsAt = now + graceDays`) · `past_due → active` (payment succeeded) · `past_due → canceled/ read-only` (grace elapsed or subscription deleted) · `active → canceled` (cancellation; effective at `currentPeriodEnd`) · any → `suspended` (operator script) and back.
- **Entitlement result is computed, not stored** (D-006; ARCHITECTURE §7.2). Stored `accessMode` is refreshed only for UI.
- **Expired trial retains data:** no scheduler deletes data (D-018).
- **Ordering of webhook events:** record `lastProviderEventAt`; ignore events older than the stored one for the same subscription (Stripe events can arrive out of order).

---

## 7. Query patterns

| Use case | Query | Cost/notes |
|---|---|---|
| My companies | `users/{uid}/memberships` where `status=='active'` | 1 query |
| Excel export (D-173) | server only, outside transactions: every `items`, `itemCosts`, `customFields`, `categories`, `suppliers` and `locations` document, by `__name__` in pages of 1,000; with history, first `stockMovements` where `createdAt >= start` and `< now` **`count()`**, then the same range order by `createdAt ↑, __name__`, pages of 1,000 | items + costs + references, plus 1 read per 1,000 counted; at most 70,000 movements; the automatic `createdAt` single-field index, no composite |
| Terms agreement (D-171) | listener on `users/{uid}` (one document), while a verified user has the app open | 1 read, then 1 per change; no index |
| Item list (D-076) | `items` where `status == active|archived` [and one facet `==`] [and `lowStock == true`] order by `nameLower ↑` / `quantity ↑` / `updatedAt ↓`, `__name__`; limit 25 + `startAfter` | ≤ 25 reads a page, ≤ 8 pages (200 reads) a screen; one-time gets, no listener |
| Out of stock list (D-116) | `items` where `status == active` [and one facet `==`] and `quantity <= 0` order by `quantity ↑`, `__name__`; limit 25 + `startAfter`; never with a search | as the item list; the "Lowest stock first" indexes (no new index) |
| Search (D-013, D-214) | name: `items` where `nameWords array-contains key(q)` and `status ==` [and one facet] [and `lowStock == true`] order by `nameLower ↑`, `__name__`; SKU: `skuLower >= q` and `< q + U+10FFFF` order by `skuLower ↑`, `__name__`; each limit 25 + `startAfter`, merged | the start of any word of the name, the start of the SKU; ≤ 50 reads a page. A search over 20 characters looks up its first 20 and the page keeps only whole matches |
| SKU lookup | `items` where `skuLower == q` (or prefix) | exact first |
| Copy names (Duplicate, D-098) | `items` where `nameLower >= "base (copy"` and `nameLower <= "base (copy" + U+10FFFF`, limit 100; active and archived | one-time, at most 100 reads per Duplicate; automatic single-field index on `nameLower` |
| Low-stock list | the item list with `lowStock == true` (active only) | as the item list |
| Dashboard low-stock list (D-117) | `items` where `status=='active'`, `lowStock==true` order by `quantity ↑`, `__name__`; limit 10 (`lowStockListSpec`) | at most 10 reads, at least 1; the "Lowest stock first" low-stock index |
| The company's texts card (D-202) | server only, `getSmsAlertSettings`, managers: `members` where `status=='active'` limit 100 (automatic single-field index), then each member's `notificationSettings/{cid}` and `private/sms`, and `smsOptOuts/{phone}` for each number | 1 query + up to 3 reads per member (Premium: at most 15 members), on opening Settings → Notifications only |
| A chosen person's texts invite on Home (D-202) | one `getDoc` of their own `users/{uid}/notificationSettings/{cid}` (rules: self), only while the company document (already listened to) names them in `settings.smsAlerts.recipients` | 0 reads for everyone else; 1 for a chosen person |
| The bell's open requests (D-118) | managers: `count()` on `confirmRequests` where `status=='open'` (automatic single-field index); not on Home, which lists them | ~1 read, at least 1; see §7.1 |
| Dashboard counts (D-116) | `count()` on `items`, each with the filter of the list its card opens (`itemCountWhere`): `status==active`; and `lowStock==true`; and `quantity<=0`. Pending reports and Ordered/overdue items come with Phase 6 | ~1 read per 1,000 index entries, at least 1 each; **no maintained counters on hot docs**; see §7.1 |
| Dashboard inventory checks (D-116) | every member: the banner's two `sum(remaining)` (below); managers: `confirmRequests` where `status=='open'` order by `createdAt desc` limit 100 (the open cap, D-110), the Requests list's index, for the number and the soonest `dueAt` | 2 reads for the sums; the list max(1, open requests) ≤ 100; see §7.1 |
| Item history | `stockMovements` where `itemId==X` order by `createdAt desc` limit 25 + cursor | |
| Usage (D-101) | sum aggregation of `usage.used`, `usage.received`, `usage.countedLower`, `usage.countedHigher` over `stockMovements` where `itemId==X` and `usage.at` in [from, to), one query per period (this month, last month, this year) | 3 aggregation queries per page view, each 1 read per 1,000 movements it covers (min 1); one composite index `(itemId, usage.at, usage.countedHigher, usage.countedLower, usage.received, usage.used)`, all four sums always asked (46 indexes in all) |
| History filters (D-100) | movements: `itemId==X` [and `source.type in [manual, delivery, import, initial]` or `== correction`] [and `performedBy==uid`] [and `createdAt` in a range]; audit (managers): `targetType=='item'`, `targetId==X` [and `action in [...]`] [and `actorUid==uid`] [and `createdAt` in a range]; order by `createdAt desc`, `__name__ desc`, limit 25 + cursor | ≤ 25 reads per source per page (All for managers ≤ 50); 8 pages per filter; six composite indexes (45 in all) |
| History's restock steps (D-137), every member, under All and Restock | `purchaseRequests` where `itemId==X` [and `createdAt < the range's end`], order by `createdAt desc`, `__name__ desc`, 5 at a time + cursor; then each report's `history` read whole (≤ 52, in ID order). "Only mine" and the dates are applied to one report's steps; the reports stop once one ends before the range. Correct in time order because an item has one open report at a time (D-125). The report's note is never read into the page | an item never reported: **1 read**; otherwise per page about 5–10 report reads + each report's steps until 25 steps (typically 3–8 a report, at most 52), so about 30–60 reads; one composite index `purchaseRequests (itemId ↑, createdAt ↓)` (D-137; 53 in all) |
| Recent activity (dashboard, D-117) | `stockMovements` order by `createdAt desc`, `__name__ desc` limit 10 | at most 10 reads, at least 1; the automatic single-field index on `createdAt`; any active member (names from each movement, never the member list) |
| Restock, Reported (D-125) | `purchaseRequests` where `status=='pending'` order by `createdAt desc` limit 25 + cursor | ≤ 25 reads a page; any active member |
| Restock, On order (D-125) | `purchaseRequests` where `status=='ordered'` order by `overdueFrom` limit 25 + cursor | ≤ 25 reads a page |
| Restock, Closed (D-125) | `purchaseRequests` where `status in [received, rejected, cancelled]` order by `closedAt desc` limit 25 + cursor | ≤ 25 reads a page |
| Restock counts (D-125) | `count()` on `purchaseRequests`: `status=='pending'`; `status=='ordered'`; `status=='ordered' && overdueFrom<=now` | ~1 read each per 1,000; the managers' bell (pending and overdue, +2, D-126) and Items → Restock's tabs (all three, D-128; the bell takes its two from the page there) |
| An order group (D-128) | `purchaseOrders/{orderId}` by ID | 1 read; the item page's Restock card, only for a request in a group |
| A request's history (D-125) | `purchaseRequests/{id}/history` by ID | ≤ 52 reads |
| Restock retry check (server, D-125) | `history` where `opId==X` limit 1, in the transaction | 1 read; automatic single-field index |
| Catalog lists (managers, D-073) | `categories` / `suppliers` / `locations`, limit 500 (the per-kind cap); sorted in the browser | one listener per open tab; at most 500 reads per tab load |
| Custom fields (managers; item forms later) | `customFields`, limit 100 (the cap); sorted by `order` in the browser | one listener; at most 100 reads |
| Custom-field checks (server) | `customFields` limit 101 inside the transaction (labels, the 25 / 100 caps) | at most 101 reads per create, rename or restore |
| Unit-change check (server, D-075) | `stockMovements` where `itemId == X` limit 2, in the update transaction | at most 2 reads; automatic single-field index |
| Item screens' names (D-079) | `categories`, `suppliers`, `locations`, limit 500 each, one-time | once per session per company, shared by the list and the item page |
| Item page (D-079) | `items/{id}` get; `customFields` limit 100 | 1 + at most 100 reads |
| Reference-data cap (server) | `count()` on one kind's collection inside the create transaction | 1 read per 1,000 entries |
| Activity page (managers) | `auditLog` order by `createdAt desc`, `__name__ desc` limit 25, `startAfter(last document)` | automatic single-field index on `createdAt`; ties never repeat or skip (D-069) |
| Inbox | `notifications` where `recipientUid==uid` order by `createdAt desc` limit 30 | unread count via `count()` with `isRead==false` |
| Trial sweep (server) | collection group `billing` where `status=='trialing'` and `trialEndsAt<=now` | batched, paged |
| Saved mappings (managers, D-144) | `importTemplates`, limit 20 (the cap), read all; the screen offers the one whose `headerSignature` matches | at most 20 reads; no index |
| Past imports (managers, D-159) | `importJobs` order by `createdAt desc` limit 25 + `startAfter(last document)` | ≤ 25 reads a page; automatic single-field index |
| One import's page (managers, D-159) | a listener on `importJobs/{id}` | 1 read per change of the job; a 5,000-row commit changes it about 100 times |
| A sheet's first rows (managers, D-159) | `importJobs/{id}/rows/sheet_{nnnn}` by ID, once per sheet viewed | 1 read a sheet |
| A preview tab (managers, D-159) | `importJobs/{id}/rows/{create\|update\|unchanged\|problem}_{nnnn}` by ID, one document (50 rows) a page; the count of pages is on the job's `summary.docs` | 1 read a page; no query, no index (the rules suite also allows the `__name__` range form) |
| Preview lookups (server, D-144) | `items` where `skuLower in [≤ 30]`, then `nameLower in [≤ 30]` (any status); `itemCosts` by ID only when Unit cost is mapped; `categories`/`suppliers`/`locations` where `nameLower in [≤ 30]` and `count()` for each kind named; `customFields` limit 100 | 5,000 rows: ~170 reads with nothing matched, ~10,000 with every row matched and costs read; worst about 2,600 + 3 × the company's items (D-144 has the table); automatic single-field indexes |
| Export (server) | paged reads by `__name__` per collection | uses Admin SDK; off-peak |

Rules must make permitted queries obviously safe: every member-readable collection is readable in full by any active member of that company, so no query-shape restrictions are needed beyond the company path (notifications still require `recipientUid == uid`).

### 7.0 The import commit's cost (D-153)

**Measured** (`commit.test.ts`, the in-memory Firestore counting billed reads): committing 5,000 rows, 2,500 new items and 2,500 updates (a SKU on each new item, a quantity on every row, no costs or new references), in 100 row documents:
- **5,875 reads in transactions** (each document: the access re-check's member, company and billing documents, the job, the row document, the company again, usage and plan for New documents; then each update's item and each new SKU's guard), plus about 225 outside them (each task's job read, and the end's reads of the row documents for the event and the report): **about 6,100 reads**, 1.2 a row.
- **17,757 writes:** a new row writes its item, its movement, its SKU guard and `item.imported` (4); an update writes the item, its movement and `item.imported` (3); each document adds itself, the job's progress and, for New documents, usage; the end adds the job, the lock, `import.completed` and the event. 3.6 a row.

**Worst case** (estimated from the code): every row also changes a unit cost (3 reads: the company, the cost, the history count; 3 writes: the cost, a history entry, `item.cost_changed`), names a new category, supplier and location (1,500 created first: 3 writes each; each document reads at most one guard and entry per distinct name), and every update changes its SKU (2 guard reads, 2 writes): **about 42,000 reads and 40,000 writes**.

### 7.1 The dashboard's read budget (D-116)

One load of `/c/dashboard/` (D-116, D-117). The page reads again, at the same cost, each time it comes back into view (aggregations aren't live). A test (`apps/web/features/dashboard/queries/dashboard-reads.test.tsx`) runs the real page over a recording Firestore and fails if it issues more queries than below (`DASHBOARD_QUERIES`), any listener or document read, or a list without a limit.

| Card | Who | Query | Reads per load |
|---|---|---|---|
| Active items | every member | `count()`, `items` `status=='active'` | 1 per 1,000 active items, at least 1 |
| Low-stock items | every member | `count()`, `items` `status=='active'`, `lowStock==true`, `quantity>0` (D-121: out-of-stock items count only as out) | 1 per 1,000 low items, at least 1 |
| Out-of-stock items | every member | `count()`, `items` `status=='active'`, `quantity<=0` | 1 per 1,000 out items, at least 1 |
| Incoming items (D-208) | every member | `count()`, `purchaseRequests` `status=='ordered'` (Restock's On order count) | 1 per 1,000 orders, at least 1 |
| Items to confirm | every member | two `sum(remaining)`, `confirmRequests` `audienceKeys` contains `'everyone'` / the uid, `status=='open'` | 2 (at most 100 open requests, so never more) |
| Open requests | managers | one list, `confirmRequests` `status=='open'` order by `createdAt desc`, limit 100 | one per open request, at least 1; at most 100 |
| Low-stock list | every member | one list, `items` `status=='active'`, `lowStock==true` order by `quantity`, limit 10 | one per item listed, at least 1; at most 10 |
| Recent activity | every member | one list, `stockMovements` order by `createdAt desc`, limit 10 | one per movement listed, at least 1; at most 10 |
| **The page** | employee | 7 queries | **7 to 25** for a company under 1,000 items |
| | manager | 8 queries | **8 to 125** under 1,000 items (the open requests up to 100) |

After a save from the low-stock list's ± Update, the list, the three counts and recent activity are read again (5 queries); a conflict in the dialog reads the item once. After a report or a follow-up from the list's "⋯" (D-126), the list is read again (1 query). The rows' restock chips come from the item documents (no read). The dashboard had no restock counts (owner, D-126) until D-208 added Incoming items, the On order count: one more query for every member (`DASHBOARD_QUERIES` 5 and 7 since D-208).

Since D-118 the two to-confirm sums above are read by the shell (for the bell) and shared with the page, and the bell's open-requests number on Home is this list's: the bell adds **nothing** to Home's load for these, which stays 7 and 8 queries; a manager's bell adds its requests-with-new-answers count and its two restock counts (D-126) on Home as on any page.

**The bell (D-118), on every other page:** the shell reads the two to-confirm sums (2 aggregations, every member) and, for a manager, one `count()` of `confirmRequests` `status=='open'` (automatic single-field index; about 1 read, at least 1). The banner on Items and Activity uses the shell's sums, so those pages add only the managers' count. Per page load: Home +0; Items and Activity +0 (employee) or +1 (manager); any other page +2 (employee) or +3 (manager). **Since D-121 a manager's bell also counts the requests updated since they last opened Requests on this device:** one more `count()` of `confirmRequests` `updatedAt > since` (automatic index; about 1 read) on every page, Home included (none the first time on a device). The same again when the page comes back into view. `BELL_QUERIES` (2 and 4) is held by `apps/web/features/notifications/bell-reads.test.tsx`, which runs the real shell and pages over a recording Firestore.

**A chosen person's texts invite (D-202):** while the company document (the shell's listener) names the person in `settings.smsAlerts.recipients`, Home also reads their own `notificationSettings/{cid}` once (one document read; the reads test stays at zero document reads because nobody is chosen there). Everyone else: nothing.

Not counted above: each query's Security Rules `get()` of the member document (one dependent read per request, D-060; *estimated* until the billed counts are confirmed), and the shell's reads (§7.2), which the dashboard shares and doesn't repeat. An index on `confirmRequests (status, dueAt)` would make the open-requests card 2 reads (a `count()` and the soonest one), but it is a new index and wasn't added (D-116).

### 7.2 Reads per page load, every screen (D-116)

For the Firebase usage check: what one load of each screen reads, from the code. "Shell" is the signed-in company frame, read once per full page load and kept while moving between pages in the app: the navigation, its menus and the bell open pages inside the running app (D-206), so a tab switch is not a page load. *Est.* marks numbers that could only be estimated (server-side reads inside callables, rules `get()`s, and listener re-reads); compare them with the console's usage tab. N = the number of documents the query returns.

| Screen | Reads on load | Notes |
|---|---|---|
| Sign in, Sign up, Reset password, Check email | 0 client reads; `ensureProfile` once per sign-in, and once per full page load of a signed-in person (opening the app, a reload), never per tab switch (D-206) (*est.* 2–3 server reads) | profile and invite checks on the server |
| Shell (every `/c/…` page, once per full load) | member document listener 1; company document listener 1; your memberships listener N (one per company you belong to); `getEntitlement` (*est.* 3 server reads: member, subscription, rate-limit counter; the platform config at most once a minute per instance), read again for each page opened from the navigation, its menus or the bell (D-206) | + 1 read per later change of a listened document; the listeners stay across tab switches |
| Companies (`/companies/`) | memberships listener N | |
| Onboarding | 0 client reads; `createCompany` (*est.* 10–15 server reads in its transaction) | once |
| Invite (`/invite/`) | 0 client reads; the invite callables (*est.* 3–5 server reads each) | |
| Entitlement checks (every company-scoped callable, D-120) | the company document as well as the subscription: +1 read per check, so +2 per write callable (wrapper and transaction), +1 per `getEntitlement` | server-side reads |
| The bell (every `/c/…` page, D-118, D-121, D-126; read again for each page opened from the navigation, its menus or the bell, D-206) | the two to-confirm sums 2 (shared with the banner and the dashboard); managers + open-requests `count()` 1, except on Home, + requests-with-new-answers `count()` 1, + pending low-stock reports and overdue orders `count()`s 2, on every page but Items → Restock, which shares its own (D-128) | Home +0 / +3 (manager); Items and Activity +0 / +4 (manager); Items → Restock +2 / +4 (manager); other pages +2 / +6 (manager); §7.1 |
| Dashboard | employee 7 to 25, manager 8 to 125 (§7.1) | + rules `get()` per query (*est.*); a save from the low-stock list re-reads 5 queries |
| Items | one page: 25 (a search 50); names copy: categories, suppliers, locations, N each (≤ 500 each), once per session per company; the banner's two sums: the shell's (the bell's), not read again | Load more: 25 (50) a page, at most 8 pages |
| Items → To confirm | two lists of open requests, one per key, N each (≤ 100 each); a request's items when opened: 25 a page | |
| Items → Restock (D-128) | the tab counts: 3 `count()`s (pending, ordered, overdue; ~1 read each per 1,000); the open tab: 25 a page (`RESTOCK_PAGE_QUERIES` = 4 queries) | Load more: 25 a page; after each action the counts and the first page again (4); Mark as ordered from the list: the selected items once each (≤ 50) for the supplier prefill, and the names copy (shared with Items) |
| Item page | the item 1; custom fields N (≤ 100); names copy (shared with Items); History: movements 25 (managers also audit entries 25); Usage: 3 aggregations (1 each per 1,000 movements); its open confirm request when the item has one: 1–2 queries, N ≤ 1; its open low-stock report or order when the item points to one: 1 (D-126), and its order group when there is one: 1 (D-128) | Load more History: 25 (50); the Update dialog on an item on order reads the order once (D-128) |
| Add item | company document 1; custom fields N (≤ 100); names copy (shared); Duplicate adds the source item 1 and the copy-name lookup N (≤ 100) | Add custom field (D-115): the new field 1 |
| Edit item | company document 1; custom fields N (≤ 100); the item 1; names copy (shared) | |
| Catalog | the open tab's listener N (≤ 500; Custom fields ≤ 100) | each tab when first opened |
| Activity (managers) | audit log 25; invite emails for invite entries on the page, ≤ 25 single reads | Load more: 25 a page |
| Activity → Requests (managers) | requests 25; members listener N; a request's items when opened: 25 a page, and their answers' movements (D-121): one `__name__ in` query per page, ≤ 25 reads | |
| Members (managers) | members listener N; pending invites listener N; usage document 1 | |
| Settings (managers) | company document listener 1 | |
| Stock count request sheet (managers) | members listener N; for a category or location, one `count()` (1) | when opened |
| Label link `/i/?id=…` (D-179) | the membership mirrors listener N; then `companies/{cid}/items/{id}` once per active, not deactivated company the person belongs to, 20 at a time (usually 1 read); no query, no index | a malformed ID reads nothing |
| Print labels (managers, D-179) | `items` where `status == 'active'` ordered by `nameLower`, then `__name__`, in pages of 500 (the Items list's existing `status, nameLower` index): one read per active item, at most 2,000 on the largest plan; category names (shared copy) | read once when the page opens |

---

## 8. Security-rule access summary (design intent)

Legend: M = active member, Mgr = active manager, S = self, ✖ = denied. Every allowed access also requires a verified email (D-050). Implemented for the Phase 1 paths in `firebase/firestore.rules`, one `match` block per path in the collection registry.

| Path | Read | Client write |
|---|---|---|
| `users/{uid}` | S | S (limited fields) |
| `users/{uid}/memberships/*` | S | ✖ |
| `users/{uid}/devices/*` | ✖ | ✖ |
| `companies/{cid}` | M | ✖ |
| `…/members/*` | Mgr; S (own document, active member) (D-096) | ✖ |
| `…/invites/*` | Mgr (D-067) | ✖ |
| `…/meta/usage` | Mgr, `get` only (D-067) | ✖ |
| `…/billing/subscription` | Mgr | ✖ |
| `…/categories, suppliers, locations, customFields, items` | M | ✖ |
| `…/stockMovements` | M | ✖ (immutable) |
| `…/confirmRequests` (+`requestItems`) | Mgr; M only when meant for them: `audienceKeys` holds `'everyone'` or their uid, judged on the parent for `requestItems` (D-093, D-109, D-111) | ✖ |
| `…/purchaseRequests` (+history), `…/purchaseOrders` | M | ✖ |
| `…/itemCosts/{itemId}` | Mgr; M only while `settings.employees.seeItemCosts` is exactly `true` on the company document (D-136: the rule reads it; missing or not a boolean is off) | ✖ |
| `…/itemCosts/{itemId}/costHistory` | Mgr | ✖ (append-only) |
| `…/movementCosts/{movementId}`, `…/usageMonths/{monthId}` | Mgr only, whatever "See item costs" says (D-195; no collection-group query) | ✖ |
| `…/importJobs` (+`rows`), `importTemplates` | Mgr (D-143; `get` and list, no collection-group query) | ✖ |
| `…/exportJobs` | Mgr | ✖ |
| `…/events`, `notificationDeliveries`, `uniq`, `uploadIntents`, `meta/counters`, `meta/importLock` | ✖ | ✖ |
| `…/notifications` | S (+M) | S: `isRead`,`readAt` only |
| `…/notificationPreferences/{uid}` | S | ✖ (callable) |
| `…/auditLog` | Mgr | ✖ |
| `plans` | ✖ (D-050) | ✖ |
| `platformConfig` | ✖ (D-040) | ✖ |
| `trialClaims` | ✖ (D-057) | ✖ |
| `rateLimits` | ✖ (D-066) | ✖ |
| `siteWaitlist`, `siteContactMessages`, `siteBookingRequests` | ✖ | ✖ |
| `betaAllowlist` | ✖ (D-169) | ✖ |
| `billingEvents`, `operatorAuditLog`, `deletedCompanies` | ✖ | ✖ |
| Any collection-group query / any other path | ✖ (default deny) | ✖ |

Removed members lose access immediately because rules re-check `members/{uid}.status`.

---

## 9. Counters, aggregates, and limits

- **Plan-limit counters** (`meta/usage`): transactional, enforced on create (item, invite/member). Reconciled by a nightly job that compares counters to `count()` results and logs drift.
- **Rate-limit counters** (`rateLimits`, D-066): one document per (limit, subject, window); one read and one write per authenticated call. One user's calls hit one document per minute, so a single user's sustained rate is bounded by Firestore's per-document write rate (contention is treated as over the limit).
- **Dashboard counts** use `count()` aggregations rather than counters (avoids write contention and drift).
- **Firestore limits to respect:** 1 MiB document size; ≤500 writes per batch/transaction; sustained ~1 write/sec per document; max 40,000 index entries per document; 100 field-level index exemptions per collection; array cap policies above.
- **Import sizing:** 5,000 rows × (item write + movement write + index fan-out) ≈ 10k+ writes → chunked at ~200 rows (≈ 400–600 writes incl. guards; chunk size tuned in Phase 7 against the 500 limit by splitting transactions).

---

## 10. Data retention and lifecycle

| Data | Retention | Mechanism |
|---|---|---|
| Items, movements, requests, orders, audit | Kept while the company exists; **never deleted on trial/subscription expiry** (D-018) | — |
| Expired/abandoned company data | **Kept indefinitely** (U-004 resolved). The manager may delete all company data and the account at any time (FR-LIFE-03). | — |
| Company deletion | After manager request (re-auth + typed confirmation) + short grace (default 7 days, cancellable) → recursive delete of company subtree + Storage prefix + membership mirrors; tombstone kept | `processCompanyDeletion` job |
| User account deletion | Remove `users/{uid}`, devices, membership mirrors, `members` → `removed`; history keeps `…ByName` snapshot + opaque uid | `deleteMyAccount` callable (blocked if sole manager) |
| Import source files (`importFiles/`) | Deleted after 30 days (job metadata kept); deleted at once when the job is cancelled or the file refused (D-143) | Bucket lifecycle rule by prefix, set with the `staging/` rule (CLOUD_DEV_RUNBOOK §55) |
| Import `rows` staging | **Kept with the job for as long as the company exists:** the 30-day cleanup was deferred (phase-7-import.md, "until then, rows stay"); deleted with the company (D-174 corrected this line) | — (cleanup not built) |
| Export files | 7 days (configurable) | Storage lifecycle + job |
| Rate-limit counters (`rateLimits`) | 1 day after the window ends | Firestore TTL policy on `expiresAt` (D-066) |
| Trial claims (`trialClaims`) | 3 years after the last trial, kept after account deletion (D-057, D-188) | Firestore TTL policy on `expiresAt` |
| Notifications | 90 days | TTL policy/job |
| Notification deliveries/events | 90 days | TTL/job |
| Audit log | ≥ 2 years (proposal; confirm with U-005) | no automatic delete in MVP |
| `billingEvents` | ≥ 2 years | |
| Erasure requests (privacy law) | Manual, documented procedure; replaces PII with placeholders in snapshots but preserves record integrity | U-004/U-005 |

---

## 11. Schema change policy
- Additive changes only on live data; new required fields need a backfill job and a code path tolerant of absence.
- Every change updates this doc, shared Zod schemas, rules, indexes, and tests in one PR.
- Destructive migrations require a documented rollback and an export snapshot first.
