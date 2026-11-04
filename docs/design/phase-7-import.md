# Phase 7, Excel/CSV import: design note

Status: **approved by the owner on 2026-10-31, with the answers in §17 (D-133). Slice 1 built
(D-140): `packages/shared/src/import/` and `packages/shared/src/errors/import-codes.ts`. Slice 2
built (D-142): the readers in `functions/src/features/imports/reader/`. Slice 3 built (D-143):
upload and parse on the server (`createImportJob`, `startParse`, `cancelImport`, the lock, the
rules); the sheet previews live in `rows/sheet_{nnnn}`, not on the job (§4). Slice 4 built
(D-144): `runPreview`, the row documents (≤ 50 rows and < 700 KB each), the problem report (≤ 2 MB)
and `downloadImportReport`, and saved mappings (`saveImportTemplate`, `deleteImportTemplate`).
Slice 5 built (D-153): the commit through Cloud Tasks. Slice 6 designed in
[phase-7-import-screens.md](phase-7-import-screens.md) (D-159); 6a built: Past imports and File →
Preview; 6b built: the commit onward, with the job's `result`.**
Sources: PRODUCT_SPEC US-IMP-01..04, US-NOT-03, FR-IMP-01..12, FR-STK-02, FR-AUD-01, FR-INV-01e;
IMPLEMENTATION_PLAN Phase 7; ARCHITECTURE §6.3, §7.3; SECURITY S-1..S-11, §6; DATABASE_SCHEMA
§3.10, §3.11, §3.16, §3.17, §3.20 (`uploadIntents`), §4 (`plans`, `platformConfig`); TEST_STRATEGY §6.6,
§7; AI_DEVELOPMENT_GUIDE §4 rules 1–4, 7, 9–11, 14, 18 and §11; D-009, D-071, D-072, D-075, D-086,
D-094, D-101, D-109, D-120, D-125.

## 1. What the owner asked for, and the scope

A manager can bring an existing spreadsheet of items into Pilotbin. The manager uploads an `.xlsx`
or `.csv` file, picks the sheet and the header row, and maps columns to fields. The preview shows
every row's outcome and errors **before anything is written**. The manager then confirms, and the
items are created or updated with their stock recorded as movements.

**In scope:**
- Items: create, update and match.
- Quantities in the three modes: replace, add, or leave alone.
- References to categories, suppliers and locations by name.
- Custom-field values.
- A problem report and import history.
- Saved column mappings (templates).
- One shortage summary at the end.

**Out of scope (MVP):**
- AI-assisted mapping (FR-IMP-12).
- Undo import (ARCHITECTURE §6.3 step 7; post-MVP, through compensating movements).
- `.xls`, `.xlsm`, `.xlsb`, `.ods` and Google Sheets links.
- Importing movement history, photos, restock reports, members, or separate supplier, category or
  location files.
- Archiving or restoring items through an import.
- Clearing a field through an import (§5.4).

## 2. Names

| | Import |
|---|---|
| Where | **Items → Import** (managers), next to Restock in the Items header |
| Start it | **Import items** |
| Steps | **File** → **Sheet** → **Columns** → **Options** → **Preview** → **Import** |
| Row outcomes in the preview | **New**, **Updated**, **No change**, **Problem** |
| Row outcomes after importing | **Imported**, **Skipped**, **Changed meanwhile** (a conflict), **Not imported** |
| Quantity modes | **Replace the quantity** (`set`), **Add to the quantity** (`add`), **Don't change quantities** (`ignore`) |
| Report | **Download problem report** (CSV) |
| History | **Past imports** |

"Conflict" and "error" stay internal words. The screens always say what happened in plain
words, for example "Changed meanwhile: someone updated this item after the preview."

## 3. File formats and caps

| Limit | Value | Where it's enforced |
|---|---|---|
| Formats | `.xlsx` (OOXML zip) and `.csv` | the server, by the file's bytes; the extension and `Content-Type` are only hints |
| Refused | `.xls` (OLE), `.xlsm`, `.xlsb`, `.ods`, password-protected `.xlsx` (an OLE container), any zip with `xl/vbaProject.bin`, external links (`externalLinks/`, `TargetMode="External"` relationships), DDE | the server (`IMPORT_FILE_TYPE`, `IMPORT_FILE_PROTECTED`, `IMPORT_FILE_UNSAFE`) |
| File size | **5 MB** hard ceiling; the plan's `maxImportFileMb` can only lower it (§17 Q1) | the upload intent's `maxBytes`, checked by the Storage rule; the server checks again |
| Data rows | **5,000** hard ceiling; `maxImportRows` can only lower it | the server, while reading |
| Columns | 50 | the server |
| Sheets | 50 listed; only the chosen sheet is read in full | the server |
| Header row | within the first 20 rows; detected, and the manager can change it | shared helper |
| Cell | trimmed; tabs and line breaks kept (`\r\n` becomes `\n`), other control characters removed; at most 2,001 characters kept (so the preview says "too long"), and a cell over Excel's 32,767 refuses the file (D-142); an error cell (`#N/A`) is its text, never blank | the reader |
| CSV line | 64 KB; quoted newlines allowed | the reader |
| CSV encoding | UTF-8, BOM stripped; invalid UTF-8 → `IMPORT_FILE_UNREADABLE` ("Save it as CSV UTF-8 and try again") | the reader |
| CSV delimiter | comma, semicolon or tab, detected from the first 20 lines | the reader |
| ZIP container | at most 200 entries; at most 100 MB uncompressed in all; each entry at most 100× its compressed size (entries under 1 MB exempt, D-142); no `..`, absolute or backslash paths, no duplicate names; stored or deflate only, never encrypted; each local header matching the central directory; no overlapping entries | inspected **before inflating** anything |
| XML | UTF-8 only (any other byte-order mark, UTF-16 without one, or another declared encoding is refused); no `<!DOCTYPE` or `<!ENTITY`, in any case (XXE, entity expansion); only the five XML entities; nesting ≤ 64; 50 MB for a sheet or the shared strings, 5 MB for other parts (D-142) | the reader |
| Formulas | **never evaluated**: the cached value is used, or the cell is blank when there is none, and those are counted so the screens can say how many (D-142) | the reader |
| Merged cells | the value sits in the top-left cell only, as Excel stores it | the reader |
| Time and memory | 60 s for reading, in a function with 1 GiB; over budget → `IMPORT_FILE_UNSAFE` | the function |

**The reader:**
- **CSV:** a streaming parser.
- **xlsx:** a small reader of our own over a zip library and a SAX XML parser. It reads only
  `workbook.xml`, the `sharedStrings.xml` part, `styles.xml` (to tell date cells from numbers) and
  the chosen sheet.

It never loads styles beyond the number formats, drawings or anything else. Its inputs are untrusted
(S-7), so a smaller surface is the point. The libraries are **yauzl 3.4.0, sax 1.6.1 and papaparse
5.7.0**, added at slice 2 on the owner's yes (D-142). **sax replaced saxes**, whose repository is
archived (last release 2021). They are bundled into `lib/`, like zod; the deployed dependencies stay
firebase-functions and firebase-admin. The workbook's own relationships are read (an external target
there refuses the file); a sheet's relationships (its hyperlinks) are never read. A sheet's size in
the sheet list is its declared dimension, unknown when it has none.

## 4. Upload path

**Who may import:** managers only (`import_data`, already in the permission matrix). The screens are
managers-only, and every callable checks the capability. Employees have no entry point. The Storage
rule also requires the manager role.

1. **`createImportJob({ companyId, requestId, fileName, sizeBytes, kind: 'xlsx'|'csv' })`** runs the
   standard pipeline:
   - membership, `import_data`, entitlement `write`, the rate limit (§11);
   - the per-company **one active import** guard (§11);
   - `sizeBytes` against the cap.

   It creates in one transaction:
   - `importJobs/{jobId}`, with status `uploaded` and an `expiresAt` 24 h away;
   - an upload intent at `uploadIntents/{jobId}`: `kind: 'import_source'`, `createdBy`,
     `expiresAt` (10 min), `maxBytes`, and `contentType` fixed by `kind`.

   `jobId` is derived from `(uid, requestId)`, so a retry returns the same job. The file name is
   stored for display only, after NFKC, control characters removed and 120 characters at most; it
   is never part of a path or a header (SECURITY §6.5).
2. **The client uploads** to `importFiles/{cid}/{jobId}/source` with the intent's content type in
   the upload's metadata.
   - **The new Storage rule:** `create` only;
     - an active **manager** (the membership read, which already holds the role);
     - the intent at `uploadIntents/{jobId}` has kind `import_source`, was made for this uid, is
       unused and unexpired;
     - size ≤ `maxBytes`, and content type equal to the intent's.
   - That is two Firestore reads, the most a Storage rule may make, as for photos.
   - **No reads, updates, deletes or lists** of `importFiles/**` for any client.
   - **Why a top-level `importFiles/` folder**, not SECURITY §6.1's `companies/{cid}/imports/…`:
     one bucket lifecycle rule by prefix can then delete sources after 30 days. This is the
     precedent of `staging/` (D-094). SECURITY §6.1 changes with it.
3. **`startParse({ companyId, jobId, requestId })`**, managers:
   - In a transaction: the job must be `uploaded`; the intent is marked used, after which Storage
     refuses the path; the status becomes `parsing`.
   - Outside the transaction, it reads the file and checks it (§3), then stores:
     - the sheet list (name, rows, columns);
     - the first 20 rows of each sheet, at most 10 sheets, each in its own document
       `rows/sheet_0001`… with text trimmed to 150 characters (D-143: ten sheets can't fit the
       job's 1 MiB);
     - the detected header row.
   - Status `needs_mapping`, or `failed` with a code. Calling it again returns the current state.
4. The file stays private. Every later step reads it again on the server; nothing is sent back.

**Why parsing runs in a callable, not a task:** within the caps it finishes in seconds. Setup is
1 GiB, 120 s, and a 60 s reading budget. The manager is waiting on that screen anyway. Only the
commit, which may take minutes, uses Cloud Tasks (§7).

## 5. Column mapping

### 5.1 Targets

| Target | Required | Rules |
|---|---|---|
| Name | for a new item | ≤ 120, NFKC, whitespace collapsed |
| SKU | no | ≤ 64; unique per company (the `uniq` guard) |
| Quantity | no (blank → 0 for a new item, unchanged for an update) | number, fits the item's decimals, \|q\| ≤ 1e9; below 0 only with "allow negative stock" |
| Unit | for a new item | a label from `settings.units`, ignoring case (§17 Q6) |
| Decimals | no | 0–3; a new item's default is the unit's precision. **Never changed on an existing item** |
| Min quantity | no | ≥ 0, fits decimals ("Order up to" is no longer a target: D-136 took "Reorder up to" off every screen) |
| Unit cost | no | money in the file's decimal style; ≥ 0, at most 2 decimals, ≤ 1,000,000.00 (D-136); shown in the company's currency, never converted |
| Description | no | ≤ 2,000 |
| Order link | no | the item form's `https://` rules (D-097) |
| Category, Supplier, Location | no | by name (`nameLower`); see "Unknown names" (§6) |
| Each active custom field | its `required` for new items | text ≤ 500; number; date (an xlsx date cell, or `YYYY-MM-DD`, in the company's zone, as the item form); select by option label (active options); yes/no (`yes, no, true, false, 1, 0, y, n`) |

Not importable: photo, status, procurement, confirm fields, movements, created/updated fields.

### 5.2 Suggestions

`suggestMapping` is a pure function in `packages/shared`. It uses no external service (FR-IMP-04):
- headers are normalized (NFKC, lower case, punctuation and spaces removed) and matched against a
  synonym table, in English only for now. For example, "qty", "quantity", "on hand", "stock" and
  "count" map to Quantity; "min", "reorder point", "reorder level" to Min quantity; "cost", "unit
  cost", "price" to Unit cost (D-136); "item",
  "product", "description" (when Name is otherwise unmapped) to Name;
- custom fields are matched by label;
- **a saved template wins**: when the file's `headerSignature` matches one, its mapping is offered
  first.

Each suggestion is marked "Suggested". The manager can change or clear any of them. A target can be
mapped once; a source column can be left out. Duplicate headers appear as "Qty (column C)". Without
Name and Unit mapped, a file can still only update existing items: the Options step then hides
"Create new items" and says why.

### 5.3 Templates

`saveImportTemplate({ companyId, requestId, name, mapping, headerSignature, matchKey, quantityMode? })`
saves a mapping: managers only, at most 20 per company (`TEMPLATE_LIMIT_REACHED`), names unique
ignoring case. A template can be renamed or deleted (`deleteImportTemplate`). Templates are
settings, not history, so a hard delete is fine. The template never stores a quantity mode
(§17 Q2): the manager picks one every time.

### 5.4 Blank cells

On an **update**, a blank cell means **"keep what's there"**. An import never clears a field
(§17 Q4).

## 6. Validation and preview

**`runPreview({ companyId, jobId, requestId, config })`**, managers. The job must be `needs_mapping`
or `preview_ready`, so the manager can go back and change the mapping. The config is:

```
{ sheetName, headerRow, mapping, matchKey: 'sku'|'name', existing: 'update'|'skip'|'fail',
  createNew: boolean, quantityMode: 'set'|'add'|'ignore' (required, no default),
  decimalSeparator: '.'|',', unknownRefs: 'create'|'blank'|'error', templateId? }
```

It reads the chosen sheet again from Storage (§3 caps). Each row is normalized and validated with
the shared row schema, the same Zod schema as the item form where fields overlap. Each row is then
classified:

| Outcome | When |
|---|---|
| **New** | no match, and `createNew` |
| **Updated** | a match, `existing: 'update'`, and at least one field or the quantity differs |
| **No change** | a match whose values are all equal, or `existing: 'skip'` (shown as "Skipped: already exists") |
| **Problem** | any validation error; a match with `existing: 'fail'` ("Already exists"); no match while `createNew` is off |

**Matching (FR-IMP-05):**
- **By SKU** when the row has one (`skuLower`).
- **Otherwise by name** (`nameLower`) when `matchKey` is `name`, or when the row has no SKU.
- **Two existing items with that name:** a Problem, "2 items are called 'Gloves'; add a SKU to
  choose."
- **The match is archived:** a Problem, "Archived; restore it first". SKU guards are kept for
  archived items (D-072).
- **Duplicates within the file** (the same SKU, or the same name without a SKU): **every** copy
  is a Problem, "Same SKU (GL-1) as row 6. Neither row will be imported." (D-159; was "Also in rows 4
  and 9."). The first row never wins silently.

**Numbers:**
- **The decimal separator is the manager's choice.** The screen asks only when the file is
  ambiguous: a value like `1,500` or `1.500` in a mapped number column.
- **When it asks, nothing is preselected:** "In this file, does 1,500 mean one and a half, or one
  thousand five hundred?"
- **Thousands separators** are accepted only in the chosen style. Too many decimals for the item
  is a Problem; nothing is rounded.

**The unit on an existing item:** a different unit is a Problem, "Units can't change in an
import." Quantities in different units are never combined (rule 12).

**Unknown names** (categories, suppliers, locations) follow `unknownRefs` (§17 Q5):
- `create`: new entries, listed in the preview as "3 new suppliers will be added";
- `blank`: the field is left empty;
- `error`: a Problem.

`create` respects the 500-per-kind cap (D-073): a file that would pass it is a Problem for the rows
beyond it. Archived entries are a Problem ("Supplier 'Acme' is archived").

**The quantity, in the preview:**
- `set`: "12 → 20";
- `add`: "12 + 8 = 20 now; it adds to whatever is there when you import." A negative value in
  `add` is a Problem;
- `ignore`: no quantity column is read.

**Unit cost (D-136):** the row keeps `unitCostMinor` (integer minor units) with its diff ("Unit cost
$12.00 → $12.50"). An invalid amount is a Problem, `ROW_COST_INVALID` ("Unit cost must be an amount
like 12.50"). A blank cell keeps what's there: an import never clears a cost.

**The plan limit:** if the new items exceed `maxItems − itemCount`, the preview says so, and Import
stays off until the file fits (§17 Q8).

**What it writes (nothing to items):**
- **Row documents.** `importJobs/{jobId}/rows/{action}_{nnnn}`, 50 rows each, grouped by outcome
  (`create_0001`, `update_0001`, `unchanged_0001`, `problem_0001`). Each row holds `rowNo`, the
  raw cells it used (≤ 50), normalized values, the per-field diff, the target item ID, **`baseVersion`
  and `baseQuantity`**, and its problems. A rerun replaces them.
  - **Why grouped by outcome:** the preview's tabs page with an `__name__` range on one prefix,
    so no new index is needed.
  - **Why 50 rows:** the commit's unit is one document (§7). A document also closes early before
    700 KB (D-144): 50 rows of long text and custom values could pass Firestore's 1 MiB.
- **The job:** the config, `summary` (counts per outcome, new references, quantity totals), status
  `preview_ready`, and `previewAt`. **A preview is valid for 24 hours**; after that, Import asks to
  run the preview again (`IMPORT_EXPIRED`).
- **The problem report:** `importFiles/{cid}/{jobId}/problems.csv`. It holds the original row
  number, the original cells, and the problem in words. Every cell is neutralized against formula
  injection (a `'` before `=`, `+`, `-`, `@`, tab and CR; SECURITY §6.5). At most 2 MB (D-144):
  past it the report stops at a whole row and its last line says how many rows were left out.

## 7. How it writes

**`commitImport({ companyId, jobId, requestId })`**, managers:
- **The checks:** the job is `preview_ready`, the preview is under 24 h old, the summary still fits
  the plan, and there is at least one New or Updated row.
- **The confirm sheet comes first.** Its plain summary covers:
  - **The quantity mode, in its own words:** "Quantities will be **replaced** for 120 items" /
    "**added to**" / "won't change".
  - **The counts:** "45 new items, 3 new suppliers, 12 rows with problems won't be imported."
- **In one transaction,** the call sets `committing`, `committedBy`, `committedAt` and
  `progress: { nextDoc: 0, docsTotal, applied: 0, skipped: 0, conflicts: 0, failed: 0 }`.
- **Then it enqueues the first task.** A second call while committing returns the current state.

**`importChunk` (Cloud Tasks function, `onTaskDispatched`):**
- **Callers:** not a callable, so only Cloud Tasks can invoke it.
- **Settings:** retries up to 5 times with backoff from 10 s; 512 MiB, 300 s.
- **Work per task:** up to 4 row documents, so 200 rows (D-009). Each row document is **one
  Firestore transaction**:
  1. **The checks:** re-verify the committer's membership and manager role, and entitlement
     `write`. A failure **pauses** the job (below).
  2. **Already done?** Read the row document. If it is marked `committed`, skip it. This is the
     idempotency check for a retried or resumed task.
  3. **The reads:** usage, the units, the references the rows use, each row's item (≤ 50) and each
     new SKU's guard.
  4. **For each row:**
     - **Update:**
       - `version ≠ baseVersion`, or the item is now archived → **Changed meanwhile**, skipped.
       - With `set`, `quantity ≠ baseQuantity` → **Changed meanwhile** ("the stock changed after
         the preview"). With `add`, the stock is not compared: adding is defined on the current
         quantity, and the preview said so.
       - Otherwise:
         - **Changed fields:** written with `version + 1`, `updatedAt` and `updatedBy`.
         - **A quantity change:** the stock rules of `adjustStock` (precision, negative stock),
           written with `updatedAt` and `updatedBy` but **not `version`**, as every stock write
           (D-075). `lowStock` is recomputed.
     - **New:**
       - **The item ID** is derived from `(companyId, jobId, rowNo)`, **not from the caller**, so a
         resume by another manager makes the same item.
       - The SKU guard is reserved. If the SKU was taken meanwhile → **Not imported**
         (`SKU_TAKEN`).
       - The plan limit is checked against usage. Over it → **Not imported**
         (`PLAN_LIMIT_EXCEEDED`).
       - The item is written as `createItem` writes it, with `version: 1`.
       - New references are created with their guards, idempotently by a derived ID. **As built
         (D-153):** they are created first, before any row, 100 per transaction (3 writes each), so a
         row document's transaction never has to: 50 rows naming 3 new names each would pass the
         500-write limit. A name someone took meanwhile is left alone and the rows use that entry;
         a kind at 500 entries makes no more, and rows naming those are Not imported.
     - **The movement:** for each row whose quantity changes, including a new item's starting
       quantity:
       - ID `imp_{jobId}_{rowNo}`;
       - `source: { type: 'import', refId: jobId }`, `mode: 'set'|'delta'`;
       - `performedBy`: the committer;
       - usage zeros (D-101: imports count in neither Used nor Received).

       A new item gets this movement **instead of** `init_{itemId}`.
     - **Unit cost (D-136):** a row with a cost that differs writes `itemCosts/{itemId}` and an
       entry in its history, and one `item.cost_changed` audit entry (never the amount).
     - **Never touched:** `procurement` (D-125, rule 15c), `pendingConfirm`/`confirmRequestId`
       (imports don't answer confirm requests, D-109), the photo.
  5. **The row document:** each row's `result` (`applied`/`skipped`/`conflict`/`failed`) and
     `committed: true`. Then usage (`itemCount`) **once per document**, and the job's `progress`.

  Writes per transaction: at most 50 items, 50 movements, 50 SKU guards, the new references
  (bounded by the preview), the row document, usage, the job and audit (§9). That is at most about
  210, under the 500 limit (rule 14). With unit costs (D-136), up to 50 cost documents, 50 history
  entries and 50 audit entries more: about 360, still under it.
- **When the task's documents are done,** it enqueues the next task with the deterministic task ID
  `imp-{jobId}-{n}`, so a retried enqueue does nothing. Tasks for one job run **one after another**:
  no contention on the job document, and rows apply in file order.
- **The last task finishes the job:**
  - status `completed`, or `completed_with_errors` when anything was skipped, changed meanwhile,
    or not imported;
  - the final problem report, now including the commit-time outcomes;
  - the shortage summary;
  - one event and the audit entry (§8, §9).

**Pause and resume:**
- **A pause is not a failure.** These stop a task cleanly, with status **`paused`** (new) and
  `progress.pausedReason`:
  - the company became read-only or deactivated;
  - the committer was removed or demoted;
  - a task ran out of retries.
- Any manager can press **Resume** (`resumeImport`) when the company can write again. It takes over
  as the committer for the rest, and enqueues from `progress.nextDoc`.
- Done documents are skipped, and deterministic IDs make a repeat a no-op, so **a resume never
  duplicates**.
- Rows not yet applied still check `baseVersion` and `baseQuantity`, so anything edited during the
  pause becomes **Changed meanwhile**.
- A job that shows no progress for 15 minutes shows Resume too: a lost task can't strand an
  import.

**Cancel:**
- `cancelImport`, by a manager, works in any status before `committing`. The source and problem
  files are deleted.
- **A paused job can be cancelled too:** what was imported stays, as with no undo, and the result
  says so.
- **A running commit can be cancelled** (owner, 2026-11-03, D-153; this replaces "A running commit
  can't be cancelled"). Cancel takes the job to `cancelled` and frees the lock; the task working on
  it stops before its next row document (each document's transaction reads the job, so one that
  races the cancel runs again and stops). What is already written stays, and the answer and the
  `import.cancelled` audit entry say how far it got (`progress`: applied, changed meanwhile, not
  imported).

**No all-or-nothing** (D-009). The trade-off is covered by the preview, the conflict check,
idempotency, the problem report and the result screen. These say exactly what was and wasn't
imported.

## 8. `updatedAt`, `version`, movements, events and notifications

| What changes | `version` | `updatedAt`/`updatedBy` | Movement | Audit |
|---|---|---|---|---|
| Fields on an existing item | +1 | yes | no | `item.imported` (§9) |
| Its quantity | no | yes | `imp_{jobId}_{rowNo}` | (in the same entry when fields change too) |
| A new item | 1 | yes | `imp_…` with its starting quantity (0 included) | `item.imported` |

- **Item History:** shows the import movement as "Imported (replaced 12 with 20)" or "Imported
  (+8)". Like deliveries, imports are **not correctable** (`MOVEMENT_NOT_CORRECTABLE`, already the
  rule). Fix a wrong quantity with Update.
- **No `item.low_stock` events during an import** (FR-IMP-11). Instead, at the end, **one
  `import.completed` event** at `import_completed_{jobId}`, with payload
  `{ jobId, created, updated, lowCount, outCount }`, with `items[≤ 20]: { itemId, itemName, quantity, minQuantity }`
  beside the payload (D-153: payloads hold scalars only, so the list is its own field, allowed only
  on this type, as `audience` is on a confirm request).
  Items are counted when the import left them low or out. The Phase 9 dispatcher turns that event
  into the one summary (US-NOT-03).
- **Until then,** the result screen shows the summary: "4 items are now low, 1 is out", linking to
  Items filtered to low.
- **The dashboard and bell** read counts as always. There is no new bell line.

## 9. Audit, read-only and deactivated companies

**Audit** (FR-AUD-01; never notes, never values of order links or supplier contacts):
- `import.started` (the commit). Metadata: `jobId`, `fileKind`, `rows`, `create`, `update`,
  `quantityMode`.
- `import.completed` or `import.paused`. Metadata: the counts.
- `import.cancelled`.
- `import.report_downloaded`.
- `import.template_saved` and `import.template_deleted`.
- **One `item.imported` per created or updated item** (§17 Q7). Target: the item. Metadata: `jobId`
  and the names of the changed fields, never their values. This keeps the item's History Edits
  complete.
- Activity sentences: "Imported 45 new items and updated 120 from stock.xlsx", "Paused an import",
  "Downloaded an import's problem report"; and, on the item, "Updated by an import (name, supplier)".

**Entitlement:**

| Callable | Class | Capability |
|---|---|---|
| `createImportJob`, `startParse`, `runPreview`, `commitImport`, `resumeImport`, `saveImportTemplate`, `deleteImportTemplate`, `cancelImport` | `write` | `import_data` |
| `downloadImportReport` | `read` | `import_data` |
| `importChunk` (task) | re-verifies `write` and the committer's role in each transaction | — |

- **Read-only and deactivated companies:** every step is off, and the reason uses the existing
  `readOnlyText(reason, 'import')` (new effect): "This company is deactivated, so importing is
  turned off."
- **What still works then:** Past imports and the problem report download. Reading is `read`
  class, so a read-only company can still see what happened.
- **A commit running when the company turns read-only** pauses (§7). It resumes after reactivation
  or a new subscription.

## 10. Rules, indexes, config, and the documents' shapes

**Firestore rules (a change; listed here for approval):**
- `importJobs/{jobId}`, `importJobs/{jobId}/rows/{docId}` and `importTemplates/{id}`: **read by
  active managers** (`activeManager(cid)`), no client writes.
- `uploadIntents` unchanged (server-only).
- Rules tests cover every actor in two companies, the list queries (history; one outcome prefix of
  rows), and collection-group reads denied.

**Storage rules (a change):** the `importFiles/{cid}/{jobId}/source` create rule of §4.
`problems.csv` has no client access at all; it is downloaded through `downloadImportReport`
(§17 Q10).

**Indexes:** **none new.**
- History orders `importJobs` by `createdAt ↓` (single-field).
- Row pages use `__name__` ranges.
- Templates are at most 20, read all.
- The cleanup of rows after 30 days needs a collection-group index on `importJobs.expiresAt`
  (DATABASE_SCHEMA §5). It is deferred to Phase 8, with the export cleanup; until then, rows stay.

**Bucket lifecycle (owner, at slice 3):** delete `importFiles/` objects after 30 days, **merged with
the existing `staging/` rule, never replacing it**. Setting a lifecycle replaces all of the bucket's
rules (CLOUD_DEV_RUNBOOK §15.4), so the runbook section for slice 3 does three things:
1. It reads the current rules first.
2. It sets both rules together:
   ```
   {"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["staging/"]}},
            {"action":{"type":"Delete"},"condition":{"age":30,"matchesPrefix":["importFiles/"]}}]}
   ```
3. It reads them back, to show both are there.

**Config (new `platformConfig.rateLimits` keys, each optional; each callable fails closed without its
own, as D-125):**

| Key | Seed |
|---|---|
| `createImportJobPerHourPerUser` | 10 |
| `runPreviewPerHourPerUser` | 30 |
| `commitImportPerHourPerUser` | 5 |
| `downloadImportReportPerHourPerUser` | 30 |

**Schema changes:**
- `importJobs.status` gains `paused`.
- `config` gains `existing`, `createNew` and `unknownRefs`; `quantityMode` has no default.
- `progress` becomes `{ nextDoc, docsTotal, applied, skipped, conflicts, failed, pausedReason? }`.
- Row documents as in §6.
- `uploadIntents` gains the kind `import_source` (no tokens, `contentType` per kind).
- The plan's `maxImportFileMb` and `maxImportRows` are capped by the hard ceilings in code.

**Functions:** Cloud Tasks needs the **Cloud Tasks API enabled** on `pilotbin-dev` (owner). Deploying
an `onTaskDispatched` function creates its queue. The Tasks emulator is already in `firebase.json`.

## 11. Rate limits and abuse cases

**One active import per company.** `meta/importLock`, server-only, holds `{ jobId, until }`:
- set by `createImportJob`;
- released on completed, failed, cancelled or expired;
- a job left before `committing` expires after 24 h of no activity, which frees the lock.

A second job is refused with `IMPORT_IN_PROGRESS`, which names the job, and the screen offers it.

| Abuse | Defense |
|---|---|
| Zip bomb, too many entries, path traversal | Central-directory checks before inflating; size and ratio caps; the 60 s, 1 GiB budget (§3) |
| XXE, billion laughs | Any `DOCTYPE` refused; the SAX parser resolves no entities |
| Macros, external links, DDE, `.xls`, an executable renamed `.xlsx` | Refused by bytes and parts |
| Formula cells (`=HYPERLINK`, `=cmd\|…`) | Never evaluated; cached values only. The report neutralizes any cell starting with `=`, `+`, `-` or `@` |
| A huge line, a huge cell, binary passed as CSV | Line and cell caps; a NUL or invalid UTF-8 → `IMPORT_FILE_UNREADABLE` |
| Filling Storage | One intent per job; the intent's `maxBytes`; one active job; the hourly cap; 30-day lifecycle |
| An employee, or another company's member | The capability in every callable; the manager role in the Storage rule; IDs loaded from the company path; the tenant-isolation suite |
| Calling the task function directly | Not a callable; Cloud Tasks' OIDC only |
| Committing twice, or a stale preview | The status moves in a transaction; the 24 h preview; `baseVersion`/`baseQuantity` |
| Getting around `maxItems` | Checked per transaction against usage |
| Flooding categories, suppliers or units | The 500-per-kind cap; unknown units are a Problem (§17 Q6) |
| An alert storm | No per-item events; one summary |
| Making previews expensive | 30 previews an hour; reads bounded by rows (§12) |
| A hostile file name | Display-only, normalized; paths use IDs; `Content-Disposition` uses `import-problems-{date}.csv` |

## 12. Read and write cost per 1,000 rows

These are estimates, to be measured in slice 5's performance run, with SKU matching. Index entries
are not billed as writes.

| Step | Reads | Writes | Notes |
|---|---|---|---|
| `createImportJob` | ~8 | 3 (job, intent, lock) + rate counter | |
| `startParse` | ~6 | 2 | + 1 Storage read |
| `runPreview` | ~1,100: 34 `in` queries of 30 SKUs or names (each ≥ 1 read) + the matched items (≤ 1,000) + references used (≤ 3 × 500, usually tens) + custom fields (≤ 100) + ~6 | ~22 (20 row documents, the job) | a rerun costs the same |
| `commitImport` + tasks, all updates | ~1,150: 20 transactions × (~7 checks + 1 row doc + 50 items) | ~3,060: 1,000 items + ~1,000 movements + 1,000 `item.imported` audit + 20 row docs + 20 usage + 20 job + event + 2 audits | `ignore` mode: no movements (~2,060) |
| `commitImport` + tasks, all new | ~2,150 (adds 1,000 SKU guard reads) | ~4,060 (adds 1,000 guards) | rows without a SKU: no guard |
| Progress (the job listener) | ~20 (one per update) | — | |
| Preview and result screens | 1 job + 1 per page of 50 rows | — | |
| Past imports | 25 a page | — | |

A 1,000-row update import is about **2,300 reads and 3,100 writes**. That's well under a US cent at
list prices; check the region's price sheet. Without per-item audit entries (§17 Q7), it would be
about 2,100 writes. **With unit costs (D-136):** about +1,000 reads (the cost documents), and when
every cost changes, +3,000 writes (the cost, its history and the audit entry). The DATABASE_SCHEMA §7 rows and the read-budget tests are updated in the slices
that add the screens.

## 13. Error codes

**Refusals** (new codes in `packages/shared/errors`, each with a plain message):

| Code | Message |
|---|---|
| `IMPORT_FILE_TYPE` | "Choose an .xlsx or .csv file. Older .xls files and files with macros can't be imported; save it as .xlsx first." |
| `IMPORT_FILE_PROTECTED` | "This file is password-protected. Remove the password and try again." |
| `IMPORT_FILE_UNSAFE` | "This file can't be read safely (it's damaged or unusually built). Save a fresh copy and try again." |
| `IMPORT_FILE_UNREADABLE` | "This file couldn't be read. For CSV, save it as 'CSV UTF-8'." |
| `IMPORT_FILE_TOO_LARGE` | "Files can be up to 5 MB." (the cap that applies) |
| `IMPORT_TOO_MANY_ROWS` / `IMPORT_TOO_MANY_COLUMNS` | "This sheet has more than 5,000 rows / 50 columns. Split it and import each part." |
| `IMPORT_IN_PROGRESS` | "Another import is in progress." (with its `jobId`) |
| `IMPORT_NOT_READY` | "This import has moved on; here's where it is now." (the screen reloads the job) |
| `IMPORT_EXPIRED` | "This preview is over a day old. Run it again to see the latest." |
| `IMPORT_MAPPING_INVALID` | "Choose a column for Name and Unit to add new items." |
| `TEMPLATE_LIMIT_REACHED` | "You can save up to 20 mappings." |

These are reused as they are: `UPLOAD_EXPIRED`, `PLAN_LIMIT_EXCEEDED`, `RATE_LIMITED`,
`ENTITLEMENT_READ_ONLY`, `PERMISSION_DENIED` and `INVALID_INPUT`.

(Built in slice 1 as `IMPORT_REFUSAL_CODES` with their messages, beside the thrown codes; they join
the thrown `ErrorCode` list in slice 3, with the callables that throw them, D-140.)

**Row problems** are stored on rows, never thrown. Each has a code (`ROW_NAME_MISSING`,
`ROW_UNIT_MISSING`, `ROW_UNIT_UNKNOWN`, `ROW_UNIT_CHANGE`, `ROW_NUMBER_INVALID`, `ROW_TOO_PRECISE`,
`ROW_NEGATIVE`, `ROW_TOO_LONG`, `ROW_DUPLICATE_IN_FILE`, `ROW_AMBIGUOUS_NAME`, `ROW_ITEM_ARCHIVED`,
`ROW_SKU_TAKEN_ARCHIVED`, `ROW_EXISTS`, `ROW_NO_MATCH`, `ROW_REF_UNKNOWN`, `ROW_REF_ARCHIVED`,
`ROW_REF_LIMIT`, `ROW_CUSTOM_INVALID`, `ROW_REQUIRED_FIELD`, `ROW_LINK_INVALID`, `ROW_COST_INVALID` (D-136)) and a sentence
naming the column.

**At commit time:** `ROW_CHANGED` (the version), `ROW_STOCK_CHANGED` (the quantity, in `set`),
`ROW_SKU_TAKEN` and `ROW_PLAN_LIMIT`.

## 14. Screens

**Where:** Items → **Import**, at `/c/items/import/` (Past imports and **Import items**), and
`/c/items/import/job/?id=…` for one job. These are static-export routes (D-010) for managers only.
- **Employees** see no link; at the URL they see "Only managers can import."
- **A read-only company** sees the link and Past imports, with **Import items** off and the
  reason.

**One job's page, as steps** (phone-first at 390 px, one column; 1280 px gives a two-column
preview):
1. **File:** a picker and drop zone, stating "An .xlsx or .csv file, up to 5 MB and 5,000 rows."
   Upload progress; then "Reading the file…" while parsing.
2. **Sheet:** a sheet picker, shown only with more than one sheet. The header row is shown as the
   first 10 rows with the detected one marked, and "My headings are in row [n]".
3. **Columns:** each target with a picker of source columns and three sample values; "Suggested"
   marks; the templates picker; "Save this mapping".
4. **Options:**
   - match by SKU, or by name;
   - **existing items:** Update them / Skip them / Treat them as problems;
   - Add new items, on or off;
   - **quantities:** three radio cards with plain explanations and **nothing selected** (§17 Q2);
   - the decimal question, only when ambiguous;
   - unknown categories, suppliers and locations.
5. **Preview:**
   - count chips New 45 · Updated 120 · No change 300 · Problems 12;
   - tabs by outcome, 50 rows a page;
   - each row shows its row number and its diff ("Quantity 12 → 20", "Supplier (empty) → Acme"), or its
     problem;
   - **Download problem report**; "Change options" goes back;
   - **Import** stays off until the preview is current and something will change.
6. **Confirm sheet:** the plain summary (§7), Import and Cancel.
7. **Progress:** "Imported 600 of 1,000 rows" (a live region); safe to leave, since it continues
   on the server.
8. **Result:**
   - the outcome counts;
   - "Changed meanwhile" rows listed;
   - the shortage summary with a link to low items;
   - Download problem report, and View items.
   - A paused job says why, and offers Resume.

**Past imports:** 25 a page. Each row shows the file name, who, when, the status and the counts.

**Accessibility:** labelled pickers; the file input works by keyboard; errors announced; focus moves
to each step's heading; touch targets of at least 44 px.

## 15. Tests

**Unit tests (shared):**
- header detection; synonyms; template signature;
- number parsing in both decimal styles; dates; yes/no; select labels;
- the row schema; classification; diffs;
- within-file duplicates; ambiguous names;
- the quantity modes; report neutralization.

**The reader (functions, with fixtures):** TEST_STRATEGY §7's whole list, valid and hostile. That
covers the zip bomb, the entry count, traversal, `vbaProject.bin`, external links, XXE and DOCTYPE,
`.xls`, a renamed executable, password-protected files, a 1M-row and a 100k-column sheet, a huge
cell and line, formula cells (asserting the cached value), control characters, binary data as CSV,
BOM, `;`, CRLF and quoted newlines. Each hostile fixture must fail with its code within the budget.

**Callables (the standard battery for each):** unauthenticated; non-member; employee; read-only,
deactivated and blocked; invalid input (unknown keys); rate limited; another company's `jobId`;
retry with the same `requestId`.

**Storage rules:**
- a manager with a valid intent uploads;
- refused: an employee, an expired or used intent, an oversized file, the wrong content type,
  another uid's intent, another company's path, a photo intent;
- every read, update, delete and list is refused.

**Firestore rules:** managers read jobs, rows and templates; employees and outsiders can't; no
client writes.

**Integration and concurrency (emulators):**
- **The preview writes nothing to items** (counts before and after).
- **Each quantity mode:**
  - `set` writes delta movements;
  - `add` only when chosen;
  - `ignore` leaves the quantity alone.
  - No default: a missing mode → `INVALID_INPUT`.
- **§6.6:** edits between the preview and the commit become Changed meanwhile:
  - a field edit (version);
  - a stock change, in `set` (quantity);
  - an archive.
- **Kill and resume:** stop the emulator mid-commit, then resume. No duplicate movements or items,
  and an accurate checkpoint. Also a resume by another manager.
- **Duplicates:** two `commitImport` calls at once ⇒ one commit. A retried task, and a retried
  enqueue, apply once.
- **The plan limit at the boundary,** with `limitOverrides`.
- **Read-only mid-commit ⇒ paused,** then resumed after reactivation.
- **The summary:** exactly one `import.completed` with the correct low and out lists, and no
  `item.low_stock` events.
- **Untouched fields:** `procurement` and the confirm fields.
- **Usage:** `itemCount` correct.
- **Performance:** 5,000 rows end to end, time recorded.

**E2E journey 22 ("journey 5" in TEST_STRATEGY):**
- upload a two-sheet xlsx; pick the sheet; fix a suggested mapping; save a template;
- choose Replace; the preview shows a duplicate-SKU problem; download the report;
- import; check items, History ("Imported"), Activity and the low-stock summary;
- a CSV with `;` and decimal commas;
- an employee sees no link; a deactivated company has everything off.
- At 390 and 1280 px, light and dark.

**Mutation checks** (each must be caught; the survivors get reported):
1. A quantity mode preselected, or `set` defaulted on the server.
2. `add` applied when `set` was chosen.
3. A blank cell clears a field.
4. An employee can create a job or call any step; the Storage rule without the manager check, or
   without the `kind` check.
5. The ZIP ratio check, or the DOCTYPE refusal, removed.
6. A formula's text used instead of its cached value.
7. The report's formula neutralization removed.
8. The `baseVersion` check removed; the `baseQuantity` check removed in `set`.
9. Movement or item IDs from a random value, or from the caller instead of the job (a resume
   duplicates).
10. The `committed` skip removed.
11. Per-item `item.low_stock` events not suppressed; two `import.completed` events.
12. A read-only company commits; the committer's role not re-verified.
13. `maxItems` checked only at the preview.
14. The first within-file duplicate wins.
15. Units changed on an existing item; an archived match updated.
16. `procurement` or `pendingConfirm` touched.
17. The 24 h preview expiry ignored.
18. The lock not released, or not checked.

## 16. Slice plan

| Slice | What | Days |
|---|---|---|
| 1 | **Shared foundations:** row schema, normalization, number, date and yes/no parsing, header detection, synonyms and `suggestMapping`, classification and diffs, report builder with neutralization, error codes and messages. Synthetic fixtures. Unit tests. | 3 |
| 2 | **The readers:** first, a report on yauzl, saxes and papaparse: for each, the exact version, licence, known advisories, install scripts and the number of transitive dependencies. Nothing is added before the owner's yes (§17 Q9). ZIP inspection, the xlsx reader (shared strings, number formats, cached values), the CSV reader, budgets. The hostile fixture suite. | 4 |
| 3 | **Upload and parse (server):** schemas, the `import_source` intent, the Storage and Firestore rules (tests first), `createImportJob`, `startParse`, `cancelImport`, the lock, rate-limit keys and seed, the manifest, the callable battery. **Owner deploy:** rules → config → functions; the `importFiles/` lifecycle rule, merged with `staging/`'s (§10). | 3 |
| 4 | **Preview (server):** `runPreview`, row documents, the problem report, `downloadImportReport`, templates. Integration tests. | 3 |
| 5 | **Commit (server):** the Cloud Tasks queue, `importChunk`, conflicts, usage, the event, audit, pause and resume. Concurrency and kill/resume tests; the 5,000-row performance run. **Owner:** enable the Cloud Tasks API on `pilotbin-dev`; deploy functions. **Built (D-153), not deployed:** `commitImport`, `resumeImport`, `importChunk` (private), cancel during a commit (owner), the measured cost (DATABASE_SCHEMA §7.0); owner steps in CLOUD_DEV_RUNBOOK §62. | 4 |
| 6 | **Screens:** Past imports, the steps, preview, confirm, progress, result, read-only states, Activity sentences, read budget. Component tests. | 5 |
| 7 | **E2E journey 22,** screenshots, runbook section and cloud check, by-hand phone checks, DATABASE_SCHEMA §7 and the docs. | 2 |

**Total: about 24 working days (accepted by the owner).** Slices 3 and 5 each need an owner deploy
(the owner steps are accepted). Slices 1, 2, 4 and 6 are local or web only.

**Docs updated with the slices that build them:** DATABASE_SCHEMA §3.16–3.17,
§3.20, §4, §7, SECURITY §6.1–§6.4 (paths; the report download), ARCHITECTURE §6.3 (paused, parse in
a callable, 50-row transactions), PRODUCT_SPEC FR-IMP-07 (no preselected mode), and the
IMPLEMENTATION_PLAN Phase 7 status.

## 17. The owner's answers (2026-10-31, D-133)

**Q1–Q8 and Q10–Q18 are accepted as recommended.** Q9 is approved in principle, with a condition
(below). Each question keeps its recommendation, which is now the design.

1. **File-size and row caps.** FR-IMP-02 and SECURITY say 5 MB and 5,000 rows, but the seeded
   `trial` plan has `maxImportFileMb: 10` (D-071 placeholder), and the `business` placeholder has
   25 MB and 20,000 rows. **Recommended:** hard ceilings of 5 MB and 5,000 rows in code, which a
   plan can only lower. Reseed the plans' import values to 5 and 5,000, and raise them later only
   with a measured run.
2. **Quantity mode preselected?** FR-IMP-07 says `set` is the default; US-IMP-04 says the manager
   "must explicitly pick". **Recommended:** nothing preselected, so Import stays off until one is
   chosen (as "Is this the order arriving?"). The server requires the field; it has no default.
   FR-IMP-07 gets updated.
3. **Existing items (SKU match): update, skip or fail; which default?** **Recommended:** **Update**
   preselected, since the preview shows every change before anything is written. Skip and "treat as
   problems" are one tap away.
4. **Blank cells on an update.** **Recommended:** keep what's there; an import never clears a
   field. Clearing stays a manual edit.
5. **Unknown categories, suppliers, locations.** **Recommended:** default **Create them**, listed by
   name in the preview, within the 500 cap. "Leave empty" and "Treat as problems" are the
   alternatives.
6. **Unknown units.** **Recommended:** a Problem ("Add 'pallet' in Settings → Units first").
   Units decide how quantities are read, so an import shouldn't invent them.
7. **Per-item audit entries.** **Recommended:** yes. One `item.imported` per created or updated
   item (field names only) keeps each item's History complete. It costs about +1 write per row.
8. **Over the plan's item limit at preview.** **Recommended:** Import stays off until the file fits
   ("Your plan has room for 40 more items; this file adds 45"), with no partial import.
9. **Parser dependencies (approval needed).** **Recommended:** our own small xlsx reader on
   **yauzl** (zip, central directory first) and **saxes** (SAX XML, no entity resolution), with
   **papaparse** for CSV. All three are MIT and actively maintained; I'll check their current
   versions and advisories at slice 2. The alternative is **exceljs** (D-009's choice). It's
   larger, inflates whole parts and evaluates nothing, but its last release I know of is 4.4.0
   (2023), which is weak for security-sensitive parsing. SheetJS stays excluded (D-009).
   **Owner's answer: Option A (yauzl, saxes, papaparse) approved in principle.** Before slice 2 adds
   any of them, a report gives each one's exact version, licence, known advisories, install scripts
   and number of transitive dependencies, and **nothing is added until the owner says yes**. SheetJS
   stays excluded.
10. **Problem report download.** SECURITY §6.4 says V4 signed URLs. They need the functions'
    service account to sign, which is an IAM change. **Recommended:** for now, `downloadImportReport`
    returns the CSV in the callable's response (≤ 2 MB, audited, no IAM change). Signed URLs come
    with exports in Phase 8.
11. **Cloud Tasks.** **Recommended:** yes, as D-009 says. You enable the Cloud Tasks API on
    `pilotbin-dev` before slice 5's deploy (owner step accepted). The alternative, the browser driving chunks, stops when
    the tab closes.
12. **Name matching when a row has no SKU.** **Recommended:** yes, as FR-IMP-05 says, by
    normalized name. Two existing items with that name make it a Problem, never a guess.
13. **A company turning read-only mid-commit.** **Recommended:** pause (new status `paused`), and
    any manager resumes once it can write. Rows check versions again, so nothing is overwritten.
14. **Where Import lives.** **Recommended:** Items header, next to Restock, managers only. Not in
    Settings.
15. **`add` with negative values.** **Recommended:** a Problem ("Add only takes 0 or more; use
    Replace to lower stock").
16. **Preview validity.** **Recommended:** 24 hours, and 24 hours of no activity before an
    unfinished job expires and frees the lock.
17. **The cleanup of row documents after 30 days.** **Recommended:** defer to Phase 8 with the
    export cleanup (it needs a collection-group index). Sources are deleted after 30 days by the
    bucket lifecycle from slice 3 (merged with the `staging/` rule, §10).
18. **Undo import.** **Recommended:** not in MVP (ARCHITECTURE §6.3). The result and History make
    every change visible, and Update fixes quantities.
