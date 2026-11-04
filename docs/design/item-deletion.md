# Design note: permanently deleting an archived item (D-151, approved)

Status: **approved (owner, 2026-11-03), with the answers in §15; not built.** Building it comes
**after Phase 7 slice 5 (D-153)**, which provides the Cloud Tasks setup (queue, IAM, the task
function pattern) this needs. Q6's rename is done on its own (D-154). Docs only. Read with
[AI_DEVELOPMENT_GUIDE](../AI_DEVELOPMENT_GUIDE.md), [SECURITY](../SECURITY.md) (S-4),
[DATABASE_SCHEMA](../DATABASE_SCHEMA.md) and the import note's Cloud Tasks pattern
([phase-7-import.md](phase-7-import.md) §7).

---

## 1. What the owner asked for (option B)

- **Deleting an item erases the item and all its history:** stock movements, usage figures,
  costs and cost history, photos, restock reports and their history, the stock count requests
  (confirm requests) that name it, and its Activity entries.
- **One Activity line stays:** who deleted which item (its name) and when. No quantity, amount or
  SKU, nothing beyond the name.
- **Managers only**, a never-switchable capability. **Only archived items**, and only when
  nothing is open on it (no pending or ordered restock). **Not restorable.**
- **The dialog** warns that the item and everything recorded about it (stock history, costs,
  photos, restock reports, Activity entries) will be deleted, that totals and reports including it
  will change, and that it can't be undone. The manager types the item's name to confirm.
- **Afterwards** the SKU and the name are free to reuse, and the item no longer counts toward the
  plan's item limit.

What already holds today, so the note builds on it:

- **An archived item already has nothing open.** `archiveItem` cancels a pending report
  (`item_archived`), refuses an item on order (`ITEM_ON_ORDER`), and takes the item out of its open
  stock count request (D-093, D-125). Deletion still checks, in its transaction (§4.2).
- **An archived item already doesn't count toward the limit:** `meta/usage.itemCount` counts
  **active** items (D-075). Deleting an archived item doesn't change it. What changes is that it can
  never come back, so it can never count again.
- **Item names are not unique** (only the SKU has a guard, `uniq/sku_{hash}`, D-072), so the name
  is reusable today. The SKU is not: an archived item keeps its guard. Deletion releases it.
- **The word "Delete" was taken.** "Delete item" in an active row's "⋯" menu archived the item
  (D-119: "a delete in words, an archive in fact"). This feature needs a different label (§9).

---

## 2. Names

| What | Name |
|---|---|
| The callable | **`deleteArchivedItem`** (verbNoun; not `deleteItem`, which would read as D-119's archive) |
| The task function | **`purgeItemChunk`** (`onTaskDispatched`, private) |
| The capability | **`delete_items_permanently`**, managers, in `NEVER_SWITCHABLE` |
| The rate limit | **`deleteArchivedItemPerHourPerUser`** (seed 30), optional in the schema, and the callable **fails closed** (`INTERNAL`) without it, as `photoUploadsPerHourPerUser` does (D-094) |
| The tombstone | **`companies/{cid}/itemDeletions/{itemId}`**, server-only (§5) |
| The audit action | **`item.deleted_permanently`**, `targetType: 'deleted_item'` (§8: **not** `'item'`) |
| The button | **Delete permanently** (§9) |

---

## 3. The callable: `deleteArchivedItem`

Built on `withCompanyContext`, the standard pipeline, declared in the operation manifest:

- **Class:** `write`. Refused in a `read_only` company (`ENTITLEMENT_READ_ONLY`) and a blocked one.
  (Open question Q5: should a read-only company be allowed to delete?)
- **Role:** the capability `delete_items_permanently` (managers; never switchable).
- **Input** (strict Zod, unknown keys refused): `{ companyId, itemId, confirmName, requestId }`.
  `confirmName` is what the manager typed. The server compares it with the item's name by
  `nameKey` (the same normalisation as the guards), so a stale or scripted call can't delete a
  different item than the one named. A mismatch is `CONFIRM_NAME_MISMATCH`.
- **Uniform denial:** an item in another company, a missing item, and an item the caller can't see
  are all `ITEM_NOT_FOUND`, with the same message and timing (one read either way). Never
  "exists elsewhere".
- **Refusals,** each with nothing written: `ITEM_NOT_ARCHIVED` (an active item),
  `ITEM_ON_ORDER` or `REQUEST_ALREADY_OPEN` (an open restock: cannot happen after archiving, still
  checked), `ITEM_PENDING_CONFIRM` (the item's request fields set: same), `IMPORT_IN_PROGRESS`
  (the company's `meta/importLock` is held by a job at or after `preview_ready`: its outcome rows
  name items by ID, §6.9), `RATE_LIMITED`, `CONFIRM_NAME_MISMATCH`.
- **Idempotency:** the tombstone's ID is the item's ID, and it records the `requestId` that made
  it. A retry with the same `requestId` returns `{ deleted: true, status }` from the tombstone. Any
  call for an item that is gone but has a tombstone returns the same (a double tap from a second
  manager is not an error). An item with neither is `ITEM_NOT_FOUND`.
- **Audit:** one entry, in the transaction (§8).
- **Result:** `{ deleted: true, status: 'purging' | 'done' }`. The screen says it is deleted either
  way: the item is gone at once (§4).

---

## 4. Order of work: the item is gone first, its history follows

### 4.1 Why the item document goes first

- **No half-deleted item can be read or restored.** Once the item document is gone:
  - its page shows the existing "not found" state;
  - `restoreItem`, `updateItem`, `adjustStock` and the restock and confirm callables read the item
    in their own transactions and get `ITEM_NOT_FOUND`;
  - no list, search or count shows it.
- **`integrityCheck` stays quiet.** It walks items and compares each quantity with its movements'
  sum (D-092). With the item gone first, half-deleted movements are never compared. (Deleting
  movements first would make a real item look broken for minutes.)
- **The other way round fails.** A "deleting" status kept on the item would need a rules change:
  "members read items except deleting ones". Rules are not filters, so every items query without a
  status filter would become unprovable and be refused. The Items banner's `pendingConfirm == true`
  `count()` is one such query.

### 4.2 Step 1: the callable's transaction

Reads first, then writes (Firestore's rule):

1. Re-verify the caller's membership and role (`reverify`), and the entitlement.
2. Read the item (`ITEM_NOT_FOUND`, `ITEM_NOT_ARCHIVED`, name check). Read its open restock request
   if `procurement.requestId` is set, and its confirm fields.
3. Read `meta/importLock`, the SKU guard (when the item has a SKU), and the tombstone (a retry).
4. **Write:**
   - delete the item;
   - delete the SKU guard, only when its `refId` is this item (another item may hold the same SKU
     key since a restore was refused; never delete someone else's guard);
   - create the tombstone (§5);
   - write the audit entry (§8).

`meta/usage` is not written (§1: archived items aren't counted), but it is read and left as it is.
A test pins that `itemCount` is unchanged.

### 4.3 Step 2: the purge job

- **Enqueues** the first `purgeItemChunk` task after the transaction commits, with the
  deterministic task ID `purge-{itemId}-{n}`, so a retried enqueue does nothing (the import's
  pattern, phase-7-import §7).
- **One task** works through the tombstone's phase list (§6) from its checkpoint. It deletes at most
  **2,000 documents a task**: 4 `BulkWriter` flushes of ≤ 500, inside the 60-second budget. It
  writes the new checkpoint to the tombstone, then enqueues `n + 1`.
- **Every step is idempotent:** deleting a deleted document is a no-op, and each phase is
  re-queried from its start on a retry. A task that dies halfway redoes at most its own 2,000
  deletes. Nothing is ever *created* by the purge, except the checkpoint.
- **The last task** deletes the Storage files (§6.10) and marks the tombstone `done` with
  `finishedAt`.

### 4.4 If it stops halfway

- **What is left:** some of the item's movements, audit entries, requests, events or files, with
  no item. Nothing can read them as an item (§4.1). They are orphans, findable only by `itemId`.
- **What a member can still see until the job ends:**
  - Activity's Log entries not yet deleted;
  - the dashboard's Recent activity and History lines for the movements, whose links lead to "not
    found";
  - the Requests view's rows for the item's requests.

  With 5,000 movements the job takes seconds (§10). This is risk R-1: the owner's wording says
  "erases"; it erases within the job's run, not in the callable's transaction.
- **Resume:**
  - Cloud Tasks retries a failed task (5 attempts, backoff).
  - A **scheduled sweep** (`sweepItemPurges`, every 15 minutes, private) finds tombstones still
    `purging` with no progress for 15 minutes and re-enqueues from their checkpoint, with a new
    task ID `purge-{itemId}-{n}-r{k}`.
  - No manager action is needed, and none is offered: there is nothing to decide, only to finish.
- **Restore is impossible at every point:** the item document is gone in step 1, and nothing ever
  recreates it. Item IDs are random, so a new item never takes the old ID.

---

## 5. The tombstone: `companies/{cid}/itemDeletions/{itemId}`

`{ status: 'purging' | 'done', requestId, deletedBy (uid), deletedAt, phase, cursor?, deleted:
{ [phase]: number }, finishedAt?, lastProgressAt }`.

- **No name, no SKU, no quantity:** the Activity line (§8) is the only place the name stays.
- **Server only:** a registry entry with no client read or write, deny-all in the rules, with the
  registry's coverage test.
- **Kept after `done`** (a few fields, no business data), so a late retry is answered `deleted`
  and not `ITEM_NOT_FOUND`. Phase 8's company deletion removes it with everything else.

---

## 6. Every collection that names an item, and what the purge does

The purge runs in this order: the most visible first, then the rest. **A coverage test** goes
through the collection registry (D-046), and every collection whose schema has an `itemId` field
or is keyed by item ID must appear in the purge's phase table. A collection added later without a
deletion rule fails CI. That is how Phase 8's analytics collections can't be forgotten.

| # | Phase | How it is found | Notes |
|---|---|---|---|
| 6.1 | `auditLog`, the item's own entries | `targetType == 'item' && targetId == itemId` (existing index `targetType, targetId, createdAt`) | `item.created`, `.updated`, `.archived`, `.restored`, `.cost_changed`, `.unit_changed`, … **Not** the new `item.deleted_permanently` (its `targetType` is `deleted_item`, §8). |
| 6.2 | `stockMovements` | `itemId == X` (existing index `itemId, createdAt`) | All of them, initial, manual, delivery, import and correction. Corrections have the same `itemId`. Usage figures live **on** the movements (`usage`, D-101), so they go with them. |
| 6.3 | `itemCosts/{itemId}` and `costHistory` | by ID; `costHistory` is ≤ 500 documents (D-136) | |
| 6.4 | `purchaseRequests` and `history` | `itemId == X` (existing index `itemId, createdAt`); each request's `history` (≤ 52) | All closed (§1). Their IDs are kept in the tombstone's cursor for 6.5–6.7. |
| 6.5 | `auditLog` for those requests | `targetType == 'purchase_request' && targetId in [ids]` (≤ 30 per query) | |
| 6.6 | `purchaseOrders` naming those requests | `requestIds array-contains id` | An order groups several items' requests. **Open question Q1.** Proposal: remove the ID, lower `itemCount`, and delete the order (and its `purchase_order` audit entry) if fewer than 2 remain. That is a second deliberate write to a "written once" document. |
| 6.7 | `events` | `lowstock_{itemId}_…` by a document-ID range; Restock events by each request's derived IDs (`restockEventId.*`) | Server only; payloads hold the item's name. |
| 6.8 | `confirmRequests/*/requestItems/{itemId}` | **No index can find them today**: the row's ID is the item's ID, and there is no `itemId` field. **Q4.** Proposal (no schema change): page through the company's `confirmRequests` and `get` `requestItems/{itemId}` under each, R + R reads for R requests. Alternative: add an `itemId` field (backfill) and a `COLLECTION_GROUP` index on it, which is a **new index** and needs the owner first. | Then, per request: delete the row and lower `itemCount` (and `remaining` if the row was `open`). A request left with 0 rows is deleted with its `confirm_request` audit entries and events. **Q2:** or delete every request that names it, other items' rows included? |
| 6.9 | `importJobs/*/rows` | the outcome documents hold rows by item ID (`update_…`, `unchanged_…`) | Open imports are refused (§3). For ended jobs' rows (kept 30 days, Phase 8): **Q3.** Proposal: rewrite each outcome document without the item's rows. |
| 6.10 | `uploadIntents` | `itemId == X` (automatic single-field index) | Expire in 10 minutes anyway. |
| 6.11 | **Storage** | prefix `companies/{cid}/items/{itemId}/` (every photo and thumbnail, D-094), and `staging/{cid}/{intentId}/` for 6.10's intents | `bucket.deleteFiles({ prefix })`, idempotent. The bucket's 1-day `staging/` lifecycle is the backstop. |
| — | `notifications` | not written yet (no dispatcher, D-083) | When the dispatcher lands, its notifications must be found by `eventId` and deleted with 6.7's events: the coverage test will demand it. |
| — | `usageMonths`, `movementCosts` | designed, not built (unit-cost note §9) | Must join the phase table when built: the coverage test again. |
| — | `items`' other references | categories, suppliers, locations and custom fields reference nothing back | Nothing to do. |
| — | `uniq/sku_*` | step 1 (§4.2) | |
| — | `meta/usage` | unchanged (§1) | |

Every phase deletes through its feature's repo, with one deletion function per immutable
collection (§7).

---

## 7. D-008 and S-4: the one deliberate exception

S-4 says no client and no **ordinary** server path updates or deletes `stockMovements` or
`auditLog`. This is the extraordinary one, and it must stay the only one.

- **Why it is justified:** the owner chose to erase (option B). Keeping the movements would keep
  the quantities, costs and names that the manager asked to remove. The exception deletes whole
  histories of one archived item, never single entries: a history is never rewritten to say
  something else. That is the tampering S-4 protects against (T-4).
- **How it is fenced:**
  - **One function each:**
    - `movement-repo.ts` gains `deleteItemMovements(context, itemId, limit)`, the only delete on
      `stockMovements` anywhere;
    - `audit.ts` gains `deleteTargetEntries(context, targetType, targetIds, limit)`, which refuses
      `deleted_item` as a target type.
  - **ESLint** (the same mechanism that keeps the movements collection to `movement-repo.ts`) allows
    importing those two functions only from `features/items/deletion/`.
  - **A source scan test:** no other `.delete(` on those collections, no `recursiveDelete`, and no
    `update(` of a movement or audit entry anywhere.
  - **Only from the purge task,** and only for an item whose tombstone exists. The functions take
    the tombstone and refuse without it, so even inside the deletion folder they can't erase a live
    item's history.
- **Rules don't change:** clients still can't write or delete either collection. The rules tests
  already pin that, for every actor.
- **SECURITY:** S-4 gains the sentence "except permanent deletion of an archived item (D-151), which
  removes the item's whole history and leaves one audit entry". T-4 gains the fence above.

---

## 8. The audit entry and the Activity line

- **Written once, in step 1:** `{ action: 'item.deleted_permanently', targetType: 'deleted_item',
  targetId: itemId, summary: 'Deleted an item permanently', metadata: { name } }`, and the
  standard actor fields (uid, name snapshot, time, `requestId`).
- **Its `targetType` is not `'item'`,** so 6.1's query never matches it. This is a mutation check.
- **Activity** reads it like any entry: "Morgan Manager deleted “Black ink” permanently". No link
  (there is nothing to open), no SKU, no quantity, no amount.
- **Not in Recent activity** (which reads movements), and nothing on the bell.

---

## 9. Screens (phone first)

- **Where:**
  - **The archived item's page, managers:** the "⋯" menu, which holds Restore today, gains
    **Delete permanently** (danger tone), under a separator.
  - **Items → Archived:** each row's "⋯" gains the same, managers only.
  - Employees see neither. A manager in a read-only company sees it off, with why (the usual
    `readOnly(...)` text).
- **The dialog** (the existing `Dialog`, full-height sheet on a phone):
  - Title: **Delete “Black ink” permanently?**
  - Body: "This deletes the item and everything recorded about it: its stock history, costs,
    photos, restock reports and Activity entries. Totals and reports that include it will change.
    This can't be undone."
  - A text field, label **Type the item's name to confirm**, with the name shown above it as text.
  - The danger button **Delete permanently**, off until the typed name matches (by the same
    `nameKey` as the server), and **Cancel**. Focus starts in the field, and Cancel returns focus to
    the "⋯" that opened it.
- **Done:** back to Items → Archived, with the notice "Deleted “Black ink” permanently." in the
  page's live region.
- **Errors** (`FormAlert` in the dialog; the dialog stays open):
  - `CONFIRM_NAME_MISMATCH`: "The name doesn't match. Type it exactly as shown."
  - `ITEM_NOT_ARCHIVED`: "Archive the item first."
  - `IMPORT_IN_PROGRESS`: "An import is running. Try again when it has finished."
  - `ITEM_NOT_FOUND`: "This item no longer exists." (Close returns to the list.)
  - `RATE_LIMITED`, read-only and the network failure: the shared texts.
- **Wording:** since D-154 the archive action says "Archive item", so "Delete permanently" is the only delete. Q6 asked
  whether D-119's label should become "Archive" now.

---

## 10. Cost: an item with 5,000 movements

**Firestore**, worst case for a long-used item. "≈" marks a count that depends on the item's life.

| Phase | Reads | Deletes / writes |
|---|---|---|
| Step 1 transaction | ≈ 8 (member, company, item, open request, import lock, SKU guard, tombstone, config) + the rate-limit counter | 4 (item, guard, tombstone, audit) + 1 rate-limit write |
| 6.1 item audit entries | ≈ 50 | ≈ 50 |
| 6.2 movements | 5,000 | 5,000 |
| 6.3 costs | ≤ 501 | ≤ 501 |
| 6.4 restock (say 40 reports × ≤ 52 history) | ≤ 2,120 | ≤ 2,120 |
| 6.5–6.6 their audit entries and orders | ≈ 200 | ≈ 200 (some are order updates) |
| 6.7 events (low-stock: at most one per movement that crossed the minimum) | ≤ 5,000, typically a few hundred | the same |
| 6.8 stock count requests (R requests in the company) | 2R | ≤ 2 per request that names it |
| 6.9 ended imports' rows | ≈ 10 | ≈ 10 updates |
| Checkpoints (one per task) | — | ≈ 7 |
| **Typical** | **≈ 6,000 + 2R** | **≈ 6,000** |
| **Worst case** | **≈ 13,400 + 2R** | **≈ 13,400** |

- **Query reads are billed per document returned,** and a delete needs the document's reference,
  so every delete costs a read too.
- **Tasks:** 5,000 movements is about 3 tasks; the worst case is about 7. Each task takes a few
  seconds.
- **Storage:** one prefix delete, plus a list call.
- **The same deletes by hand,** one by one, would be the same counts. There is no cheaper bulk
  delete in Firestore.

---

## 11. Tests

- **Callable battery:** every actor in two companies (tenant isolation):
  - a manager of B on A's item gets uniform `ITEM_NOT_FOUND`, the same as a missing ID;
  - an employee gets `PERMISSION_DENIED` even with every switch on (never switchable);
  - a removed member, an unverified email, a read-only company and a blocked one are each refused;
  - the rate limit, and a missing config failing closed;
  - unknown keys refused.
- **Feature tests:**
  - an active item, an item on order and an item still in an open request are refused;
  - an open import is refused, and an ended one isn't;
  - a name mismatch, by `nameKey` (case and spaces);
  - a retry with the same `requestId`, and a second manager's call, both return `deleted`;
  - after step 1: the item is unreadable, `restoreItem` gives `ITEM_NOT_FOUND`, the SKU guard is
    gone (a new item takes the SKU), a guard held by **another** item is untouched, and
    `itemCount` is unchanged.
- **The purge:**
  - 5,000 movements in chunks: every collection in §6 empty for the item, and another item's
    history untouched (same category, same request, same order);
  - a task killed after its third flush, then rerun: no error, the same end state;
  - the sweep re-enqueues a stalled tombstone;
  - the `deleted_item` audit entry survives;
  - Storage: both photo files and staged files gone, another item's photos kept.
- **Coverage:** the registry test from §6, and the source scan from §7.
- **Rules:**
  - `itemDeletions` denied to every actor;
  - `stockMovements` and `auditLog` still unwritable and undeletable by every client actor;
  - the existing items rules unchanged.
- **Web:**
  - the menu entries (manager, employee, read-only, active item: absent);
  - the dialog (the button off until the name matches, focus, Cancel, each error, the done notice);
  - axe.
- **E2E journey** at 390 and 1280 px, light and dark: archive, Delete permanently, the item gone
  from Archived and search, Activity's one line, the SKU reused by a new item.
- **`integrityCheck`:** run during a purge, it reports nothing.

**Mutation checks to require** (each must fail a test):

1. The item deleted last instead of first.
2. The SKU guard deleted without checking its `refId`.
3. The deletion audit entry written with `targetType: 'item'`.
4. A phase skipped (each of 6.1–6.11 in turn).
5. `ITEM_NOT_ARCHIVED` not checked.
6. The open-restock check removed.
7. The import-lock check removed.
8. The name comparison removed, or made exact-case.
9. The task's `deleteItemMovements` callable without a tombstone.
10. The capability made switchable.
11. The rate limit defaulted instead of failing closed.
12. `itemCount` decremented.
13. A retry re-enqueuing with a new task ID (two chains at once).
14. The checkpoint written before the deletes it records.
15. The sweep picking up `done` tombstones.

---

## 12. Rollout (proposed order, each with its proof line)

1. **Config:**

   ```bash
   node scripts/seed-config.mjs --project pilotbin-dev --set rateLimits --apply
   ```

   Check the project's current values first: `--set` replaces the whole map. **Proof:** the printed
   map holds `deleteArchivedItemPerHourPerUser: 30`.
2. **Rules** (the `itemDeletions` deny-all):

   ```bash
   pnpm exec firebase deploy --only firestore:rules --project pilotbin-dev
   ```

   **Proof:** `✔  Deploy complete!`.

   No new index if Q4 takes the scan. The alternative needs one, and the owner decides first.
3. **The Cloud Tasks queue** for `purgeItemChunk`: created by the functions deploy, as the
   import's is (slice 5, which this depends on: the queue setup and the IAM roles land there
   first). **Proof:**

   ```bash
   gcloud tasks queues describe purgeItemChunk --location northamerica-northeast2 --project pilotbin-dev
   ```

   prints the queue with `maxConcurrentDispatches: 1` (one chain per company) and the retry policy.
4. **Functions:**

   ```bash
   pnpm exec firebase deploy --only functions:deleteArchivedItem,functions:purgeItemChunk,functions:sweepItemPurges --project pilotbin-dev
   ```

   **Proof:** `pnpm exec firebase functions:list --project pilotbin-dev` lists all three, and
   RELEASE_RUNBOOK §4 prints only the private ones:
   - `integritycheck`, `sweeptrials`;
   - the new `sweepitempurges` and `purgeitemchunk`;
   - the import's task function.

   `deleteArchivedItem` must not be among them.
5. **Cloud check** (`cloud-check-item-deletion.mjs`, `pilotbin-dev` only):
   - a throwaway company, an item with movements, a cost, a photo and a closed report;
   - archive it, delete it, wait for `done`;
   - check every §6 collection is empty for it, its Storage prefix too, and one audit entry is left;
   - clean up.

   **Proof:** every line `PASS`.
6. **Web, staging first:** RELEASE_RUNBOOK §1, then §2. **Proof:** each step's proof line, and
   the phone check (the dialog at 390 px, light and dark).
7. **Production** (Phase 10 order): the same steps with `--project pilotbin-prod`.

**If the order is wrong:**
- Web before functions: the button calls a callable that doesn't exist (`NOT_FOUND`, shown as the
  network failure). Nothing is deleted.
- Functions before config: the callable fails closed (`INTERNAL`). Nothing is deleted.
- Functions before rules: nothing changes for clients, since the tombstone is server-written and
  the rules' default already denies it.

---

## 13. Reuse by Phase 8's company deletion

- **Reused:**
  - the purge runner (tombstone with checkpoint, deterministic task IDs, the stalled-job sweep);
  - the per-collection phase table and its registry coverage test;
  - the Storage prefix delete;
  - the fenced delete functions for the immutable collections (§7). Company deletion is their
    second and last caller, again behind a tombstone (`deletedCompanies/{cid}`).
- **Not reused as it is:** deleting a company item by item would read every movement through
  `itemId` queries. Company deletion deletes whole collections under `companies/{cid}`, with the
  same runner and chunking, then the Storage prefixes `companies/{cid}/`, `staging/{cid}/` and
  `importFiles/{cid}/`.
- **The shared helper:** `purgeInChunks(context, tombstoneRef, phases)`, where a phase is
  `{ name, query or refs, onDocs? }`. Item deletion passes §6's phases; company deletion passes one
  phase per collection.

---

## 14. Risks and open questions

**Risks:**
- **R-1** History stays visible for seconds to minutes after the item is gone (§4.4), longer if
  the job stalls (≤ 15 minutes before the sweep).
- **R-2** Backups and point-in-time recovery still hold the data for their retention. The privacy
  text should say so (Phase 10).
- **R-3** Totals change. Usage and cost reports that included the item no longer do, and an
  exported file from before keeps it.
- **R-4** The exception to S-4 (§7) is a permanent attack surface. The fence and the source scan
  are what keep it to one path.
- **R-5** This depends on the Cloud Tasks setup from Phase 7 slice 5 (queue, IAM, the task
  function pattern). It is built after that slice.

**The questions the owner answered (§15 has the answers):**
- **Q1** Stock orders that grouped this item with others: remove it from the order (and delete
  an order left with one request), or leave the order with a dangling request ID?
- **Q2** Stock count requests that named this item and others: remove only its row (lower the
  counts), or delete the whole request?
- **Q3** Ended imports' rows that name it: rewrite them without it, or leave them to their 30-day
  expiry?
- **Q4** Finding its stock count rows: scan the company's requests (no schema change, 2 reads per
  request), or add an `itemId` field and a collection-group index (a new index, cheaper later)?
- **Q5** A read-only company (trial ended): may a manager still delete archived items? (Proposal:
  no, class `write`, as every other change.)
- **Q6** Should D-119's "Delete item" (which archives) be renamed "Archive", so that "delete" means
  one thing?
- **Q7** The typed-name check: by `nameKey` (case and spacing ignored, proposed) or exact?
- **Q8** The rate limit's value (30 an hour proposed), and whether a company-wide daily cap is
  wanted too.

---

## 15. The owner's answers (2026-11-03): all eight recommendations

- **Q1, orders:** remove the deleted item's report from each order that grouped it, lowering the
  order's `itemCount`; an order left with fewer than 2 reports is deleted with its
  `purchase_order` audit entry. A second fenced write to a "written once" document, like §7's.
- **Q2, stock count requests:** remove only the item's `requestItems` row, lowering `itemCount` (and
  `remaining` if the row was open); a request left with no rows is deleted with its
  `confirm_request` audit entries and events. Other items' answers stay.
- **Q3, ended imports:** rewrite each outcome document that holds the item's rows without them, so
  the problem report no longer names it.
- **Q4, finding the stock count rows:** the scan (2 reads per request in the company; no schema
  change, no new index). A field and collection-group index can come later as their own change,
  with the owner's approval of the index.
- **Q5, read-only companies:** no. The callable is class `write`, as every other change. Deleting
  data while leaving belongs to Phase 8's export and company deletion.
- **Q6, "Delete item" that archives:** renamed **Archive item** (and matching wording) in its own
  screen-only batch, D-154, done before this is built, so "delete" means one thing.
- **Q7, the typed name:** compared by `nameKey` (case and spacing ignored), on the screen and again
  on the server.
- **Q8, the rate limit:** `deleteArchivedItemPerHourPerUser` 30, failing closed without it; no
  company-wide cap for now.
