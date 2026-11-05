# Phase 7, import slice 6: the screens (design note)

Status: **approved by the owner on 2026-11-04 (D-159), with the five answers in §12 as
recommended.** Built in two commits: **6a** (Past imports and File → Preview; built) and **6b**
(the commit onward, with §9's server additions; built, not deployed: CLOUD_DEV_RUNBOOK §63). Two changes while building 6a: the job's
page is `?job=…` (not `?id=`), like `?item=` (D-042); and the decimal question names the mark
(§5.4). In 6b: "added to the stock of 120 items" for the add mode's line (§6), and Import… also
waits for the decimal question to be answered in this visit, since the server's `decimalAsk`
stays set whatever the answer.
Builds on [phase-7-import.md](phase-7-import.md) (D-133), mainly §2 (names), §6 (preview), §7
(commit, pause, resume, cancel), §8–§9 (History, audit, Activity), §13 (messages), §14 (screens)
and §16 (slice 6). Server pieces it uses: D-143 (upload, parse, cancel), D-144 (preview, report,
mappings) and D-153 (commit, resume, cancel during a commit). Style: Graphite & tangerine (D-155,
D-157, D-158).

## 1. Scope, and one thing to settle first

**The repo has no import screens yet.** `apps/web/features/imports/` holds only
`import-messages.ts`. Slices 3 to 5 were server only. The plan's slice 6 (§16) is **every** screen:
Past imports, File, Sheet, Columns, Options, Preview, confirm, progress and result, plus the
Activity sentences and the read budget.

Your brief for slice 6 lists the part from the commit onwards: the commit step, progress,
pause/resume/cancel, the result screen with the problem report, and the Activity sentences.
**A manager can't reach the commit step without File → Preview**, so this note covers the whole of
slice 6. Q1 (§12) asks how you want it split.

**In this slice:**
- Items → **Import** for managers, with Past imports.
- One job's page, as steps: File, Sheet, Columns, Options, Preview.
- The confirm sheet, the progress, and Stop, Resume and Cancel.
- The result screen, with the problem report.
- Activity sentences for every `import.*` action and for `item.imported`.
- History's line for an import's movement.
- Read-only, deactivated and employee states.
- Two small server additions the result screen needs (§9).

**Not in this slice:**
- E2E journey 22, screenshots, the runbook section and the cloud check. Those are slice 7.
- Any change to how the commit writes.
- Undo, as before (§17 Q18).

## 2. Routes and the entry point

| Route | What | Who |
|---|---|---|
| `/c/items/import/` (`companyHref(…, 'imports')`) | Past imports, and **Import items** | managers |
| `/c/items/import/job/?job=…` (`'importJob'`) | one job, at whatever step it is in | managers |

Both are static-export routes (D-010), added to `COMPANY_PAGES`.

**The Items header** gains an **Import** pill beside Restock, for managers only, with an upload
icon and the same outline style as Restock. On a phone, the three pills (Restock, Import, Add item)
wrap onto a line under the title, as Add item already does when it is off with a reason. See Q5.

**Who sees what:**
- **An employee** gets no pill. At either URL they see "Only managers can import."
  (`IMPORT_MESSAGES.managersOnly`). The page makes no reads for them, and the rules refuse them
  anyway.
- **A read-only or deactivated company:**
  - The pill and Past imports stay.
  - **Import items**, Resume, Stop and every step's action are off, with
    `readOnlyText(reason, 'import')` once at the top.
  - **Download problem report** still works, because it is `read` class.

## 3. Past imports (`/c/items/import/`)

```
Import                                   [ Import items ]   ← tangerine; full width on a phone
Bring items in from a spreadsheet
┌──────────────────────────────────────────────────────────┐
│ ◷ stock-nov.xlsx                     In progress · 40%   │
│   Sam Lee · Today 14:02                        Open →     │
├──────────────────────────────────────────────────────────┤
│ ✓ suppliers.csv                  Finished with problems  │
│   Sam Lee · Mon 2 Nov · 45 new, 120 updated, 12 not imported │
└──────────────────────────────────────────────────────────┘
                     [ Show more ]
```

- **The query:** `importJobs` ordered by `createdAt ↓`, 25 at a time with Show more. It is one-time,
  not a listener, and its rules test already exists (D-143).
- **Each row** shows:
  - the file name, as text;
  - `createdByName` and the date;
  - a status pill (see the table);
  - the counts, from `result` (§9) or the preview's `summary`.

  The whole row links to the job's page.

| Status | Pill |
|---|---|
| `uploaded`, `parsing`, `needs_mapping`, `validating`, `preview_ready` | **Not imported yet** (grey) |
| `committing` | **Importing… 40%** (tangerine) |
| `paused` | **Paused** (honey) |
| `completed` | **Finished** (green; the heading says "Import finished") |
| `completed_with_errors` | **Finished with problems** (honey; one wording with the heading, 6b review) |
| `cancelled` | **Cancelled** (grey); "Stopped after 600 rows" when it had progress |
| `failed` | **Couldn't read the file** (grey) |
| `expired` | **Expired** (grey) |

**Import items** calls nothing. It opens the File step on the job page with no `id`; the job is
created when a file is chosen. When another import is open, the server refuses with
`IMPORT_IN_PROGRESS` and names the job. The File step then says "Another import is in progress."
with **Open it**.

**Empty state:** "No imports yet. Bring your items in from an .xlsx or .csv file." with Import
items.

## 4. One job's page: the frame

- **A listener on the job document** drives the page. The job's `status` decides the step, so a
  reload, a second tab or another manager always lands on the right step.
- **The header:**
  - "Import" with the file name under it;
  - **"Step 3 of 5 · Columns"**;
  - a thin progress bar.

  It is not a five-chip stepper, which doesn't fit 360 px. Earlier steps can be revisited with
  **Back** while the job is before `committing`.
- **The step heading takes focus** on every step change (AI guide §4.23). Errors appear in a
  `FormAlert` under the heading, announced.
- **Cancel import** is a visible link-style button at the header's end on Sheet, Columns,
  Options and Preview (owner, 6a review; first built as a "⋯" menu holding only it). In a
  read-only company it is off, with the reason under the header. Its confirm sheet says "Cancel this import? Nothing has been imported yet." It calls `cancelImport`, then
  goes to Past imports.
- **Choices made before a preview run** (sheet, header row, mapping, options) live in the page,
  and in `sessionStorage` per job so a reload keeps them. Once a preview has run, the job's
  `config` is the source, and Back starts from it. Storage that throws is ignored.

| Job status | Step shown |
|---|---|
| no job yet, `uploaded`, `parsing` | File |
| `needs_mapping` | Sheet (skipped when the file has one sheet and the detected header row is accepted), then Columns, then Options |
| `validating` | Options, with "Checking every row…" |
| `preview_ready` | Preview (Back: Options, Columns, Sheet) |
| `committing`, `paused` | Progress |
| `completed`, `completed_with_errors`, `cancelled` after a commit started | Result |
| `failed` | File, with the stored `errorCode` as its message (`importMessage`) and **Choose another file** |
| `cancelled` before a commit, `expired` | "This import was cancelled / expired." and **Start a new import** |

## 5. The steps before the commit

### 5.1 File

```
Choose a file
An .xlsx or .csv file, up to 5 MB and 5,000 rows.
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
     ⇪  Choose a file                ← a real <input type="file">, keyboard and screen reader
        or drop it here (desktop)
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
```

- **In the browser,** before calling anything:
  - the kind comes from the extension (`.xlsx` or `.csv`). Anything else gets `IMPORT_FILE_TYPE`'s
    message;
  - an empty file, or one over 5 MB, gets the size message.

  These checks are hints only. The server checks the bytes (§3).
- **Then the calls:**
  1. `createImportJob({ fileName, sizeBytes, kind })`. One upload session holds one `requestId`,
     so a retry returns the same job, as photos do (D-094).
  2. The upload to the returned `path`, with the returned `contentType`, using
     `uploadBytesResumable`. It shows "Uploading… 40%" (`role="progressbar"`).
  3. `startParse`.

  The page then shows "Reading the file…" until the listener sees `needs_mapping` or `failed`.
- **The URL** becomes `?job=<jobId>` as soon as the job exists (`router.replace`), so a reload
  resumes.
- **An upload that fails** offers Try again: the same session, then a new one if the intent
  expired (`UPLOAD_EXPIRED`, "The upload took too long. Choose the file again.").
- **Formula cells without a value** (`emptyFormulaCells > 0`) show a note on the next step: "12
  formula cells had no saved value and are read as blank. Open the file in Excel, save it, and
  import again if that's wrong."

### 5.2 Sheet

- **The sheet picker** appears only with more than one sheet. Each option shows its name and
  "about 1,200 rows" (unknown sizes say nothing).
- **The first rows** of the chosen sheet come from `rows/sheet_{nnnn}`, one read each, shown as a
  small table: up to 10 rows, scrolling sideways inside its own box, never the page. The detected
  header row is marked "Headings".
- **"My headings are in row [n]"** is a number field from 1 to 20.
- **A sheet past the first 10** has no stored preview. It says "No preview for this sheet; the
  headings are taken from row [n]."

### 5.3 Columns

- **One card per target,** in the order of §5.1 of the import note: Name, SKU, Quantity, Unit,
  Decimals, Min quantity, Unit cost, Description, Order link, Category, Supplier, Location, then the
  active custom fields.
- **Each card has a select** of the file's columns (`Qty (column C)` for duplicates), with
  "Don't import" first. Under it are up to three sample values from the sheet preview.
- **Suggestions:**
  - `suggestMapping` (shared, already built) fills the cards and marks each one **Suggested**.
  - **A saved mapping whose `headerSignature` matches** is applied first, and the step says
    "Using your saved mapping ‘Supplier list’."
- **Mapped once:** a column chosen for one target is removed from the other selects (it reads
  "used for Name").
- **Required targets:** Name and Unit, for new items. Without them the step says "Without Name and
  Unit, this import can only update items you already have." Continuing is still allowed.
- **Saved mappings** (`importTemplates`, at most 20, read once):
  - a "Saved mappings" select at the top;
  - **Save this mapping** opens a sheet with a name (≤ 60) and calls `saveImportTemplate`;
  - **Delete**, in that sheet's list, calls `deleteImportTemplate` after a confirm.
  - `NAME_TAKEN` and `TEMPLATE_LIMIT_REACHED` show their messages. A mapping never stores a
    quantity mode (§17 Q2).
- **Desktop (≥ 1024 px):** the cards sit in two columns, and the sheet sample shows beside them.

### 5.4 Options

This uses §14.4's list, with `IMPORT_OPTION_DEFAULTS`:
- **Match items by:** SKU (default) / Name.
- **Items you already have:** Update them (default) / Skip them / Treat them as problems.
- **Add new items:** a switch, on by default. It is hidden, with the reason, when Name or Unit is
  unmapped.
- **Quantities:** three radio cards, **with nothing selected** (§17 Q2):
  - **Replace the quantity:** "The file's number becomes the stock."
  - **Add to the quantity:** "The file's number is added to whatever is in stock when you import."
  - **Don't change quantities:** "Quantity columns are ignored."

  When nothing is chosen, **Run preview** is off, with "Choose how quantities are imported." under
  it.
- **The decimal question:**
  - It appears only when the sheet sample is ambiguous (`decimalStyleOf` on the mapped number
    columns' sample cells), or when a preview's `summary.decimalAsk` says so.
  - It reads: "In this file, does the “,” in 1,500 mark decimals or thousands?", with "Decimals:
    1,500 is between 1 and 2" and "Thousands: 1,500 is 1500", and nothing selected. (As built:
    the wording first proposed, "one and a half", fits only 1,500.) It is never asked about a
    column the import doesn't read: with "Don't change quantities", not about Quantity.
  - Until it is answered in this visit, Run preview (or Import, on the Preview step) stays off.
- **Categories, suppliers and locations not in Pilotbin yet:** Add them (default) / Leave the field
  empty / Treat as problems.
- **Run preview** calls `runPreview` with the whole config. It shows "Checking every row…" until
  `preview_ready` (or a refusal, through `importMessage`). A rerun after Back is the same call.

### 5.5 Preview

```
Preview                                 ← 5 of 5
45 new · 120 updated · 300 no change · 12 problems      ← chips; also the tabs
3 new suppliers will be added: Acme, Bolt Co, Delta     ← (first 10 names, "and 4 more")
[ New ] [ Updated ] [ No change ] [ Problems ]
┌──────────────────────────────────────────────┐
│ Row 4 · Primer 1 L                            │
│ Quantity 12 → 20 · Supplier (empty) → Acme    │
├──────────────────────────────────────────────┤
│ Row 3 · Gloves                                │
│ ⚠ Same SKU (GL-1) as row 6. Neither row will  │
│   be imported.                                │
└──────────────────────────────────────────────┘
          [ Show next 50 ]
[ Download problem report ]  [ Change options ]
[ Import… ]                           ← tangerine; off with the reason when it can't
```

- **The counts** come from the job's `summary`. **The tabs** read one row document per page:
  `create_0001`, `update_0001`, … (one read for 50 rows).
- **A row's label** is the row number plus the Name cell, or the SKU when Name isn't mapped.
- **The diff:**
  - one line per change: "Quantity 12 → 20", "Quantity 12 + 8 = 20", "Unit cost $12.00 →
    $12.50", "Supplier (empty) → Acme" (owner, 6a review: "(empty)", not a dash);
  - long values are cut at 60 characters, with the whole value in the row's details;
  - custom fields by label.
- **Problems** use the shared `rowProblemText`, one line each.
- **Download problem report** calls `downloadImportReport` and saves the CSV (a `Blob` link with
  the server's file name). It is shown only when there are problems.
- **Import… is off, with the reason, when:**
  - nothing is New or Updated: "Nothing to import: every row is unchanged or has a problem.";
  - the plan is over: "Your plan has room for 40 more items; this file adds 45." (`planRoom`,
    §17 Q8);
  - the preview is over 24 hours old: "This preview is over a day old. Run it again to see the
    latest.", with **Run it again**. The time shown uses the device clock; the server decides
    (`IMPORT_EXPIRED`);
  - the decimal question is unanswered;
  - the company is read-only.
- **Phone:** one column. **Desktop:** the chips and actions in a side column, the rows in the main
  column.

## 6. The confirm sheet (the commit step)

The existing `Dialog` is used as a bottom sheet on a phone and a centred dialog on desktop:

```
Import 165 items?
• 45 new items and 120 updates.
• Quantities will be replaced for 120 items.        ← or "added to" / "won't change"
• 3 new suppliers and 1 new category will be added.
• 12 rows with problems won't be imported.
Items are imported in order; you can leave this page.
                         [ Cancel ]  [ Import ]
```

- **The quantity line** follows §7, in the mode's own words, with `quantityChanges` as the count: existing items whose stock changes (the owner's staging test). A second line says what new items start with.
  With `ignore` it says "Quantities won't change."
- **Import** calls `commitImport` with one `requestId` per sheet opening. A retry after a lost reply
  returns the state. While it runs the button says "Starting…".
- **Refusals** go through `importMessage`:
  - `IMPORT_EXPIRED` takes the page back to the Preview step, with Run it again.
  - `PLAN_LIMIT_EXCEEDED`: "Your plan's item limit was reached since the preview."
  - `IMPORT_NOT_READY` reloads the job ("This import has moved on; here's where it is now.").
- On success the listener moves the page to Progress. There is no second confirm.

## 7. Progress, Stop and Resume

```
Importing stock-nov.xlsx
Imported 600 of 1,000 rows                       ← live region (polite)
▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░  60%
Adding 3 new suppliers…                          ← only while references are made
It keeps going if you leave this page.
                                  [ Stop import ]
```

- **The numbers:**
  - rows done = `applied + skipped + conflicts + failed`, out of `summary.new + summary.updated`;
  - the bar uses `nextDoc / docsTotal` for its steps;
  - the line under it shows "3 changed meanwhile" and "2 not imported" once they are above 0.
- **The live region** is announced at most every 10 seconds, and at each quarter, so a screen
  reader isn't flooded. The bar's `aria-valuenow` changes without being announced.
- **Stop import** (`cancelImport` while committing, D-153) opens a confirm sheet: "Stop this
  import? The 600 rows already imported stay. The other 400 won't be imported." Its buttons are
  **Keep importing** and **Stop import**. The answer's `progress` goes to the result.
- **Paused** (`status: 'paused'`) shows a honey `FormAlert` with the reason, in plain words, and
  **Resume** (`resumeImport`):

| `pausedReason` | Message |
|---|---|
| `read_only` | "Paused because this company can't make changes right now. Resume once it can." (Resume off with `readOnlyText` while it is so.) |
| `committer` | "Paused because Sam Lee is no longer a manager here. Any manager can resume it." (`committedByName`) |
| `retries` | "Paused after repeated errors on our side. Resume to try again." |

- **Stalled:** a `committing` job whose `progressAt` is 15 minutes old (`IMPORT_COMMIT_STALL_MS`;
  the device clock is used for showing, the server decides) shows "This import hasn't moved for
  15 minutes." with Resume.
  - Resume isn't shown before then: `resumeImport` would refuse with `IMPORT_NOT_READY`.
  - A minute timer re-checks the condition. It reads nothing.
- **Resume** asks for no confirmation, because it continues what was confirmed. A resumer becomes
  the committer (D-153), and the sheet says so in its button's description: "You'll be shown as
  the person importing."
- **Stop is also offered while paused** (the same sheet).

## 8. The result

```
Import finished                         ← "Import finished with problems" / "Import stopped"
stock-nov.xlsx · Sam Lee · Today 14:09
┌─────────────┬─────────────┬─────────────┬─────────────┐
│ 45 new      │ 118 updated │ 2 changed   │ 14 not      │
│             │             │ meanwhile   │ imported    │
└─────────────┴─────────────┴─────────────┴─────────────┘   ← 2 × 2 on a phone
4 items are now low, 1 is out           [ Show low items ] ← Items ?show=low
  • Primer 1 L — 2 box (min 5)    • Gloves — out
Changed meanwhile and not imported
  • Row 12 · Masking tape: changed meanwhile (someone updated it after the preview)
  • Row 30 · Brush 2": not imported (that SKU was taken meanwhile)
  …and 14 more in the problem report.
[ Download problem report ]   [ View items ]   [ Past imports ]
```

- **The counts** come from the job's new `result` (§9). **The row lines** come from
  `result.notApplied` (≤ 20) through `rowProblemText`. The full list is the problem report.
- **The shortage summary** comes from `result.lowCount`, `outCount` and `items` (≤ 20, the event's
  list). Each name links to its item. **Show low items** opens Items with `show=low`. Nothing
  shows when no item was left low or out.
- **A cancelled job after a commit started** says "Import stopped. What was imported before you
  stopped it stays." with the counts from `progress` (there is no `result` then).
- **Download problem report** shows when the final report has rows (§9 fixes the download after a
  clean preview).
- There is no Undo (§17 Q18). The page says nothing about undoing.

## 9. Two server additions (small; they need your OK, Q3)

The commit already works out every number the result screen shows, but it writes them only to the
event (which no client can read) and to the audit entry. Without these additions the screen would
need up to 100 row documents (up to 70 MB) to say what happened.

1. **`result` on the job,** written in `finishCommit`'s end transaction, which already has every
   value:
   ```
   result: { created, updated, changedMeanwhile, notImported, lowCount, outCount,
             items[≤ 20]: { itemId, itemName, quantity, minQuantity },
             notApplied[≤ 20]: { rowNo, status: 'conflict'|'failed', problem } }
   ```
   - `notImported` counts commit failures plus the preview's problem rows. This is what
     `import.completed` already records.
   - The job stays far under 1 MiB.
   - Schema: `importJobDocSchema` gains `result?` (strict). DATABASE_SCHEMA §3.16 gains it. No
     rule or index changes, and no extra reads or writes (one more field on an update the end
     already makes).
2. **The report download after the commit:** `downloadImportReport` refuses when the **preview**
   had no problems (`summary.problem === 0` → `ENTRY_NOT_FOUND`). So a clean preview whose commit
   had changed-meanwhile rows has a report that can't be downloaded. **A bug, to fix:** refuse
   only when no report file exists. The audit entry's `rows` then counts the final report's rows
   (stored as `result.reportRows`).
3. **Optional (Q3c): `import.resumed`** in the audit, with `jobId` and the progress counts. D-153
   left a resume unaudited because it wasn't in your list. A resume changes who the commit runs as,
   so I'd add it.

These need a **functions deploy to `pilotbin-dev`** before slice 7's cloud check. That is an owner
step, added to CLOUD_DEV_RUNBOOK as §63 when built.

## 10. Activity and History

**Activity sentences** (`describe-entry.ts`). Each is built only from the fields named; the file
name is never in an audit entry (Q4).

| Action | Sentence (after the bold actor) |
|---|---|
| `import.started` | "started an import: 45 new items and 120 updates, quantities replaced" (`create`, `update`, `quantityMode`: replaced / added to / unchanged) |
| `import.completed` | "finished an import: 45 new items and 118 updated" + ", 2 changed meanwhile" + ", 14 not imported" when above 0 |
| `import.paused` | standalone: "An import paused: the company can't make changes" / "…the person importing is no longer a manager" / "…after repeated errors", with "(600 rows imported so far)"; `by` the committer |
| `import.resumed` (if Q3c) | "resumed an import (600 rows already imported)" |
| `import.cancelled` | "cancelled an import"; with progress: "stopped an import after 600 rows (what was imported stays)" |
| `import.report_downloaded` | "downloaded an import's problem report (12 rows)" |
| `import.template_saved` | "saved an import mapping" / "updated an import mapping" (`created`) |
| `import.template_deleted` | "deleted an import mapping" |
| `item.imported`, created | "added the item “Primer 1 L” by import" |
| `item.imported`, updated | "updated the item “Primer 1 L” by import: SKU, supplier and unit cost" + "; replaced the quantity" / "; added to the quantity" (`fields`, `quantity`; ITEM_FIELD_LABELS gains `name`, `sku`, `orderLink`, `unitCost`) |
| `{category,supplier,location}.created` with `jobId` | the existing sentence + " (import)" |

- **Tags (D-155):** `import.*` gets a new grey **Import** tag. `item.imported` keeps **Item**.
- **A link:** each `import.*` entry gets "View import" to the job's page. Activity is
  managers-only, and so is the page.
- **Item History** (`describe-movement.ts`), for `source.type === 'import'`. This replaces "changed
  the stock of":
  - `mode: 'set'`: "replaced the stock of “Primer 1 L” by import";
  - `mode: 'delta'`: "added 8 box to “Primer 1 L” by import".

  The numbers stay in the stock line (D-100). Import movements stay not correctable (§8).
- History's Edits use the same `describeEntry`, so they gain the `item.imported` sentences too.

## 11. Reads, tests and docs

**Reads (the read-budget test pins them):**

| Screen | Reads |
|---|---|
| Past imports | 25 a page |
| The job page | 1 listener on the job: 1 read per update, about 100 for a 5,000-row commit |
| Sheet | 1 per sheet viewed (`rows/sheet_{nnnn}`) |
| Columns | the mappings (≤ 20), once; custom fields and units from the hooks the item form already uses |
| Preview | 1 per tab page of 50 rows |
| Result | 0 more (`result` is on the job) |

These go into the DATABASE_SCHEMA §7 rows.

**Tests:**
- **Component tests,** one file per step (File, Sheet, Columns, Options, Preview, confirm,
  Progress, Result) and for Past imports:
  - each status's step and pill;
  - every disabled reason;
  - read-only and the employee state;
  - focus moving to the heading;
  - the live region throttled;
  - Stop and Resume sheets;
  - each paused reason;
  - stalled after 15 minutes (a fake clock);
  - the decimal question never preselected;
  - the quantity radios never preselected.
- **Unit tests:**
  - the step from the status;
  - the row label and the diff lines;
  - every Activity sentence and tag, including unknown metadata showing nothing extra;
  - History's import lines.
- **Server (if Q3):**
  - `commit.test.ts`: `result` (counts, the 20 caps, `notApplied`), and the download after a clean
    preview (it failed before the fix);
  - integration: the result read through the rules, and the download.
- **Mutation checks:** a quantity mode preselected; Import on over the plan, past 24 hours or with
  the decimal question open; Resume shown before 15 minutes; Stop without its sheet; the file name
  or a value in an Activity sentence; the Import pill for an employee; a step's action on in a
  read-only company.
- **The full pre-commit list from a clean clone.** E2E journey 22 is slice 7. The existing
  journeys must still pass, since the Items header changes.

**Docs, when built:**
- this note's status;
- `phase-7-import.md` §14 and §16;
- DECISIONS D-159;
- DATABASE_SCHEMA §3.16 and §7;
- IMPLEMENTATION_PLAN Phase 7;
- CLOUD_DEV_RUNBOOK §63 (if Q3).

**Size:** about 5 days, as planned, plus half a day for §9.

## 12. Questions for you

1. **Scope and split.** Your brief lists the steps from the commit onwards. The rest (File →
   Preview) doesn't exist either.
   **Recommended:** build all of slice 6 as two commits for review:
   - **6a:** Past imports and File → Preview, with the header pill;
   - **6b:** confirm, progress, Stop/Resume, the result, Activity and History, and §9.

   I'd stop for your review after each one.
2. **Mock-ups first?** Activity, Catalog and Settings had Design-canvas mock-ups approved before
   building (D-155, D-157, D-158).
   **Recommended:** build from the wireframes above in the Graphite & tangerine style, then send
   you screenshots at 390 and 1280 px, light and dark, before each commit. If you'd rather approve
   mock-ups first, I'll stop after this note for them.
3. **The server additions (§9):**
   - (a) `result` on the job: **recommended yes**;
   - (b) the report download fixed: **recommended yes** (a bug);
   - (c) `import.resumed` audited: **recommended yes**.

   They mean a functions deploy to `pilotbin-dev` (yours).
4. **The file name in Activity.** §9 of the import note's example says "…from stock.xlsx", but
   no audit entry holds the file name, and audit entries are permanent (a file name can carry a
   person's name).
   **Recommended:** no file name in the sentence. Use "View import" to the job's page, which shows
   it.
5. **The Import pill on a phone.** Three pills wrap under the title.
   **Recommended:** accept the wrap, which keeps Import one tap away. The alternative is Import
   inside a "⋯" menu beside Add item.
