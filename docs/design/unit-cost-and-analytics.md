# Unit cost, currency and usage analytics: design note

Status: **approved by the owner on 2026-11-01 as D-136**, with every §17 recommendation accepted and
one addition (§5: Duplicate copies the unit cost for managers only). **Part A comes before Phase 7
slice 1; Part B after Phase 8.** The edits this note lists for other docs (§6, §7) were applied at
approval. **Built:** A1 (D-137), **A2** (the server and the shared reader: money helpers, the
optional keys, the cost documents, the rules, `unitCost` in createItem/updateItem, `reorderTarget`
refused) and **A3** (the writer and the screens: currency and the sixth switch saved by
`updateCompanySettings`, the Unit cost field, Duplicate, the Details row, Settings, Activity,
journey 24). Two A3 details the screens settled: the Currency select is its own section directly
under Company profile (the profile saves through `updateCompany`, the currency through
`updateCompanySettings`, so one Save never calls both), and money is written in `en-US` style
("$12.50", "CA$12.50"), as §5's examples. **One name differs from this note's first draft:** the history subcollection is
`costHistory`, not `history`, because every collection name must be unique (D-109: the registry
test refuses two collections named `history`, so a collection-group query can never reach the wrong
one); §2, §4 and §11 say `costHistory`.

Sources:
- PRODUCT_SPEC §2, FR-DASH-01..05, FR-INV-01e (Usage, D-101, with D-109's counted part), FR-LOW,
  FR-IMP;
- SECURITY S-1..S-11 and §3.3;
- DATABASE_SCHEMA §3.3, §3.10, §3.11, §7;
- ARCHITECTURE §7.3, §12;
- `docs/design/phase-7-import.md` (D-133) and `docs/design/employee-permissions.md` (D-135);
- `packages/shared/src/inventory/usage.ts`, `apps/web/features/items/queries/usage-query.ts`, and
  `apps/web/features/restock/restock-messages.ts` (`suggestedQuantity`);
- the owner's decisions of 2026-11-01.

**Two parts, built at different times:**
- **Part A** (unit cost, currency, the sixth switch, removing "Reorder up to") comes **before Phase
  7 slice 1**, so the import is built with Unit cost in it.
- **Part B** (usage analytics) comes **after Phase 8**.

---

# Part A: unit cost and currency

## 1. The owner's decisions, confirmed or challenged

| # | Decision | Verdict |
|---|---|---|
| A1 | An optional **Unit cost** per item (what the company pays; no selling price), in integer minor units | **Confirmed.** Stored as an integer of cents (or the currency's minor unit), never a float |
| A2 | Managers only by default, so it lives in a **manager-only document with rules**, not on the item document (which every member reads) | **Confirmed.** Rules can't hide one field of a document, so a separate document is the only way. Consequence: the Items list never shows costs (it would cost a read per row); costs show on the item page, in export and, in Part B, in analytics |
| A3 | Entering and changing costs is **manager-only always** | **Confirmed.** It goes on the never-switchable list (D-135 §1) |
| A4 | A sixth switch, **"Employees can see item costs"**, default **Off**, view only, enforced by a **rule that reads the company's switch** | **Confirmed, with three notes** (§4): it is the first rule that depends on a switch; it adds one billed read to an employee's cost read; an open employee screen loses access the moment it's turned off |
| A5 | A company **currency**: USD by default; USD, CAD, EUR, GBP, AUD, NZD, MXN, INR, CHF, AED, all two decimals; changeable at any time, no warning, no lock; amounts never converted | **Confirmed**, and all ten use two decimals in ISO 4217, so one minor-unit rule fits all. **One challenge** (§17 Q3): a single plain line under the setting ("Costs already entered keep their numbers; they aren't converted."), which is a description, not a warning or a lock. And Part B stores the currency on each month's totals, so a change mid-history never mixes currencies silently |
| A6 | Unit cost on Add and Edit item (managers only), in the Phase 7 import, and in export | **Confirmed.** Import and export are manager-only already (D-133, FR-LIFE-01) |
| A7 | **"Reorder up to" removed from every screen**; stored values stay; Report low stock's "How many to order" starts empty | **Confirmed**, with the knock-ons in §6: the server keeps reading the field but stops taking new values from the web; Phase 7 no longer maps it; switch 3's wording changes |

## 2. Data

**`companies/{cid}/itemCosts/{itemId}`** (the item's own ID; one per item that has a cost):

```
{ unitCostMinor: integer 0..100_000_000 (1,000,000.00), updatedAt, updatedBy, version }
```

- **Strict schema.** A missing document means "no cost". Clearing a cost deletes the document.
- **No currency on the cost:** it is shown in the company's current currency, so changing the
  currency relabels it without converting it (A5).
- **History:** `itemCosts/{itemId}/costHistory/{entryId}`, append-only (entry IDs `0001`…`0500`):
  `{ unitCostMinor | null, currency, at, by }`, written in the same transaction as every change.
  - **Why from day one:** Part B's backfill can then price each past movement at the cost in force
    when it happened (§11), and "since when" is known.
  - **Bounds:** at most 500 entries per item (one per change); beyond it the oldest stay and the
    change is refused (`COST_HISTORY_FULL`).
- **`companies/{cid}.settings.currency`:** an enum of the ten codes. Optional: missing means `USD`, so
  there's no migration.
- **`settings.employees.seeItemCosts`:** the sixth switch. Optional, default `false`.

**Money:** all ten currencies have 2 minor digits; one shared helper (`packages/shared/src/money/`)
parses and formats.
- **Parsing** follows the company's locale choice of decimal separator, as the Phase 7 import does.
  At most 2 decimals, never rounded; ≥ 0; ≤ 1,000,000.00.
- **Formatting** uses `Intl.NumberFormat(locale, { style: 'currency', currency })`.
- **No float arithmetic anywhere:** minor units are integers.

## 3. Writes, audit and errors

**Who writes:** `createItem` and `updateItem` take an optional `unitCost`:
- a number of minor units;
- `null` on update to clear it;
- missing leaves it alone.

From anyone but a manager, `unitCost` is refused with `PERMISSION_DENIED` (`cost_managers_only` in
the log), whatever the switches say. An employee's Add or Edit form never shows or sends it, so an
employee's edit never clears a cost. Everything happens in **the item's transaction**: one save,
never an item saved without its cost.

**Currency and the switch:** `updateCompanySettings` takes `currency` and the sixth switch (managers,
audited, versioned, as slice 2 of D-135).

**Audit (never values):**
- **`item.cost_changed`:** target the item, metadata `{ cost: 'added' | 'changed' | 'removed' }`
  (as the order link, D-097).
- **`company.settings_updated`:**
  - the currency change, with `currencyFrom` and `currencyTo`, which are codes, not amounts;
  - `employees_seeItemCosts: 'on' | 'off'`.
- **Activity:**
  - "Morgan added a unit cost to Cyan ink" / "changed the unit cost of …" / "removed the unit cost
    of …";
  - "Morgan changed the currency from USD to CAD";
  - "Morgan let employees see item costs" / "… stopped employees seeing item costs".

**Errors:**
- `INVALID_INPUT` (shape, range, decimals, an unknown currency);
- `PERMISSION_DENIED` (an employee's `unitCost`);
- new: `COST_HISTORY_FULL`.

## 4. Rules: the first rule that reads a switch

```
match /itemCosts/{itemId} {
  allow read: if activeManager(cid)
    || (activeMember(cid) && costsVisible(cid));
  allow write: if false;
  match /costHistory/{entryId} { allow read: if activeManager(cid); allow write: if false; }
}
function costsVisible(cid) {
  return get(/databases/$(database)/documents/companies/$(cid)).data
           .get('settings', {}).get('employees', {}).get('seeItemCosts', false) == true;
}
```

- **The default lives in two places, and a test pins that they agree.** The rule's
  `get('seeItemCosts', false)` mirrors `EMPLOYEE_SWITCH_DEFAULTS.seeItemCosts`. A shared test reads
  the rules file and checks the literal default against the constant.
- **Read cost:**
  - A manager: as today. The member document is the only `get()`, cached within the request.
  - An employee: **+1 billed read per cost read**, the company document `get()`. So 2 reads for one
    cost document (the document and the rule's company read), and the member read is shared.
  - The item page reads one cost document; there is no list of costs for employees.
- **Turned off while an employee has the item page open:**
  - the cost listener gets `permission-denied`; the screen treats that as "no cost to show" and hides
    the row (no error message);
  - the company listener (D-135) already carries the switch, so the screen stops asking.
- **Turned on:** the screen sees the switch change and starts listening.
- **Rules tests:**
  - manager reads;
  - employee refused with the switch off, missing, or a non-boolean (`'yes'`, `1`);
  - employee reads with it on;
  - removed member refused;
  - other company refused;
  - history manager-only;
  - every client write refused;
  - a flip between two reads changes the answer;
  - collection-group reads refused.
- **Callables never return a cost to an employee.** Export and import are manager-only.

## 5. Screens and words

- **Add and Edit item (managers):**
  - **Unit cost** in the Stock card, after the quantities: a money field with the currency's
    symbol as a prefix ("$", "CA$", "€", "£", …). No description under it: the first draft had
    "What you pay for one {unit}. Only managers can see it unless you let employees.", which the
    owner removed after A3 (D-139).
  - Employees never see the field.
- **Duplicate (owner, at approval):** a manager's copy carries the unit cost into the pre-filled
  Add item form. An employee's copy has none: they never see or send a cost.
- **The item page, Details:** a row **Unit cost**: "$12.50 per box". Shown to managers, and to
  employees while the sixth switch is on. Empty: the row is left out for employees, and managers
  see "—" with Edit.
- **Settings:**
  - **Company profile** gains **Currency**: a select of the ten, by name ("Canadian dollar (CAD)"),
    with the line "Costs already entered keep their numbers; they aren't converted." (§17 Q3).
  - **What employees can do** gains a sixth switch, **See item costs**, "See each item's unit cost
    on its page. Only managers can enter or change costs.", under the five, **Off**.
- **Import (Phase 7):** a mapping target **Unit cost** (§7).
- **Export (Phase 8):** a column **Unit cost** with the currency code in its header ("Unit cost
  (CAD)"); blank when none.

The words "permission", "capability" and "role" appear nowhere.

## 6. Removing "Reorder up to"

**Gone from every screen:**
- Add and Edit item: the field and its part of the honey note;
- the item page's Details row;
- Duplicate's copy;
- Activity's "reorder target" field name: old entries keep their words, but new ones never name it.

**Report low stock's "How many to order" starts empty.** `suggestedQuantity` (`restock-messages.ts`)
is removed, and the sheet's description stays.

**What stays the same:**
- Mark as ordered's per-item amount still comes from the report's own suggested quantity.
- Low stock is decided by the minimum only, as now.

**Data and server:**
- `items.reorderTarget` stays in the schema, readable, untouched.
- `createItem` and `updateItem` stop accepting it from the web: the input schema refuses the key
  with `INVALID_INPUT`. Nothing writes new values, and stored ones are never cleared.
- §17 Q6 asks whether to keep accepting it instead.

**Switch 3 (D-135):** label **"Set the minimum"**, description "Set the low-stock minimum on new
items, and on existing items when they can edit details."; and the matching lines in the D-135
note, PRODUCT_SPEC §2 and runbook §50.

**The Phase 7 note:** the mapping target "Order up to" is removed (§7).

## 7. Amendments to the Phase 7 import note (applied when this note is approved)

- **§5.1 targets:**
  - remove **Order up to**;
  - add **Unit cost**: optional; money in the file's decimal style; ≥ 0, at most 2 decimals, ≤
    1,000,000.00;
  - a blank cell keeps what's there (as every field, D-133 Q4), and an import never clears a cost.
- **§6 the row schema and preview:** `unitCostMinor?`, with its diff ("Unit cost $12.00 →
  $12.50"), or a Problem `ROW_COST_INVALID` ("Unit cost must be an amount like 12.50").
- **§7 the commit:** a row with a cost writes `itemCosts/{itemId}` and a history entry in the row's
  transaction, plus one `item.cost_changed` audit entry, if the cost changed. Per transaction that's
  up to 50 more writes plus 50 history entries, about 310 in all, still under 500.
- **§12 cost per 1,000 rows:** with costs, about +1,000 reads (cost documents) and +2,000 writes
  (the cost and its history), and +1,000 audit entries when every cost changes.
- **§13:** `ROW_COST_INVALID`.

## 8. Tests (Part A)

- **Shared:**
  - money parsing in both decimal styles: `12.5`, `12,50`, `1,234.56` and `1.234,56` in the chosen
    style only;
  - 3 decimals refused, negatives refused, the cap;
  - formatting for all ten currencies;
  - the currency enum;
  - the six switches' defaults (`seeItemCosts` false);
  - schemas strict.
- **Functions:**
  - `createItem`/`updateItem` with `unitCost` as a manager: the document, the history and the audit
    without values;
  - clearing deletes the document;
  - an employee's `unitCost` refused with nothing written, even with every switch on;
  - an employee edit leaves the cost alone;
  - `reorderTarget` refused (§17 Q6);
  - currency and switch saves audited;
  - `COST_HISTORY_FULL`.
- **Rules:** §4's list.
- **Web:**
  - the cost field for managers only;
  - the Details row for managers, and for employees with the switch on (live, both ways), hidden
    when off;
  - the listener's `permission-denied` handled quietly;
  - Settings' currency and sixth switch;
  - "Reorder up to" absent everywhere;
  - "How many to order" empty;
  - Activity's sentences.
- **E2E journey 24:**
  - a manager sets USD, gives an item a cost, changes the currency to CAD (the cost still reads 12.50,
    now CA$);
  - an employee sees no cost until the manager turns the switch on, and then without a reload;
  - the manager turns it off again;
  - at 390 and 1280 px, light and dark.
- **Mutation checks:**
  1. The rule's default flipped to true.
  2. The rule reading the wrong key, or `!= false` (a non-boolean would pass).
  3. A manager's read made to depend on the switch.
  4. An employee's `unitCost` accepted.
  5. An employee's edit clearing the cost.
  6. The audit holding the amount.
  7. Money parsed with floats (0.1 + 0.2), or rounded instead of refused.
  8. A currency change converting amounts.
  9. "Reorder up to" shown again, or "How many to order" prefilled.
  10. The cost field shown to employees.
  11. The constant and the rule's default drifting apart (the pin test removed).

## 9. Slices and owner steps (Part A)

| Slice | What | Days |
|---|---|---|
| A1 | **"Reorder up to" off the screens:** the form, Details, Duplicate, Activity's words; "How many to order" empty; switch 3's words. Web, and the D-135, PRODUCT_SPEC and runbook text. | 1 |
| A2 | **Server and the shared reader:** money helpers; currency and `seeItemCosts` as optional schema keys, with **nothing writing them** (D-135's reader-before-writer: both schemas are strict on server and web); `itemCosts` and history schemas; the rules (tests first); `createItem`/`updateItem` `unitCost`; `reorderTarget` refused; audit. **Owner deploy:** rules → functions → web. | 3 |
| A3 | **The writer and the screens:** `updateCompanySettings` takes currency and the sixth switch; the form's Unit cost; the Details row; Settings; Activity; journey 24. **Owner deploy:** functions → web. | 3 |
| A4 | **The Phase 7 note's amendments (§7)** applied; Phase 7 slice 1 starts with them. | 0.5 |

**Total: about 7.5 working days.**

**Owner steps:**
- **A2:** deploy the rules (`firestore:rules`). There are no new indexes: the item page reads the
  cost by ID.
- **A2 and A3:** functions, then web, in that order.
- **No config.**

---

# Part B: usage analytics (after Phase 8)

## 10. The owner's decisions, confirmed or challenged

| # | Decision | Verdict |
|---|---|---|
| B1 | The item page, **managers only**: a Usage chart. Default the last 12 months; **This month** and **Last month** as daily bars; **This year** and **Last year** as monthly bars; a **Year** picker from the company's first year with data to now; cost per month beside usage | **Confirmed.** The D-101 Usage card (every member) stays as it is; the chart is a separate managers' section under it |
| B2 | **"Show on dashboard"** per item: one pin list for all managers, at most 10 | **Confirmed**: one company document, a callable that caps it in a transaction (`PIN_LIMIT_REACHED`) |
| B3 | The managers' dashboard: **"Total material costs"**, the cost of material used in the chosen month (a month picker); each pinned item with this month's usage and cost and the change from last month, opening the item page; items with no cost show units only, and the total says it is partial | **Confirmed** |
| B4 | Cost remembered **at the time of each stock change**, kept out of member-readable movements | **Confirmed**: a manager-only `movementCosts/{movementId}` beside each movement, written in the same transaction (§11) |
| B5 | **Per-item-per-month and per-company-per-month** totals written in the stock transaction, **with sharding or per-day documents** for contention | **Challenged.** Per-item-per-month, yes (the item's transaction already serializes those writes, so no contention). **Per-company, no:** the month's total comes from a **`sum()` aggregation over the item-month documents** (FR-DASH-04's own rule: aggregations, not counters on hot documents). That means no hot document, no shards, and about 1 read per 1,000 items. Shards stay a fallback (§17 Q10) |
| B6 | Corrections adjust the original month; imports count in neither (D-101); months in the company's zone | **Confirmed**, exactly as D-101 does for the units. The correction's cost uses the **corrected movement's remembered unit cost**, so a correction undoes exactly what it corrects |
| B7 | A backfill script for existing movements; months before an item had a cost show units only | **Confirmed.** It prices each past movement from Part A's cost history (§2), which is why that history starts in Part A |
| B8 | Hooks: "analytics included in plan", "years of history visible", as flags only | **Confirmed**: `plans.features.analytics` and `plans.limits.analyticsYears`, in the schema and the seed, read by nothing yet |

## 11. Data

**`movementCosts/{movementId}`** (the movement's own ID), written with each `manual`, `delivery` or
`correction` movement that has usage:

```
{ itemId, at (= usage.at), unitCostMinor | null, currency | null, usedCostMinor, receivedCostMinor }
```

- **The amounts:**
  - `usedCostMinor = round(used × unitCostMinor)`, in integer arithmetic on the item's
    integer-scaled quantity, rounding half up once per movement;
  - the same for `receivedCostMinor`;
  - a correction stores the difference, priced at the corrected movement's `unitCostMinor`.
- **No cost at the time:** `null` and zeros; the month marks the units as unpriced.
- **Overflow:** the caps (≤ 1e8 minor per unit, quantities ≤ 1e9) allow a product up to 1e17, above
  2^53. So the product is computed with BigInt. One above 2^53 minor units is stored as unpriced
  and logged as `cost_overflow` (§17 Q11).
- **Not for imports and the starting quantity:** they count in neither (D-101), so they get no cost
  document.

**`usageMonths/{itemId}_{YYYY-MM}`** (the month in the company's zone, from `usage.at`):

```
{ itemId, month: 'YYYY-MM', currency, used, received, usedCostMinor, receivedCostMinor,
  usedUnpriced, days: { 'DD': { used, usedCostMinor } } (≤ 31), updatedAt }
```

- **Written in the stock transaction** (`adjustStock`, `receiveItem`, `correctMovement`) with
  `FieldValue.increment` on the month of `usage.at`.
- **A correction** increments the original's month (and day).
- **`usedUnpriced`:** units used with no cost.
- **Currency:** `currency` is the company's at the month's first write, and the month keeps it.
  After a currency change within the month, priced use counts as unpriced for that month, so
  amounts are never added across currencies (§17 Q4).
- **The time zone:**
  - months already written keep the zone they were written in;
  - a later zone change applies from then on;
  - the item page says nothing about it, as D-101 does.

**The dashboard pins:** `analytics/pins` holds `{ items: [{ itemId, name }] (≤ 10), updatedAt, updatedBy }`.
`pinItem` and `unpinItem` are managers-only, class `write`, transactional, and capped at 10. The
names are snapshots, refreshed by `updateItem` when an item is renamed.

**Plan flags:** `plans.features.analytics: boolean` and `plans.limits.analyticsYears: number`. They
are in the schema and the seed (true and 10 for every plan), and enforced by nothing yet.

**Costs per stock change:** +2 reads (the item's cost document and the month document) and +2 writes
(`movementCosts` and the month) on `adjustStock`, `receiveItem` and `correctMovement`. The same
transaction already reads the item, so there's no new contention.

## 12. Rules and indexes

**Rules:** `movementCosts`, `usageMonths` and `analytics/pins` are read by **active managers**, with
no client writes. The sixth switch doesn't open analytics to employees; it is about unit cost only
(§17 Q12).

**Indexes:**
- **New:**
  - `usageMonths (itemId ↑, month ↓)`: the item's chart and the year picker (the first month: the
    same index, ascending, limit 1);
  - `usageMonths (month ↑, usedCostMinor)`: the dashboard's `sum()`;
  - `usageMonths (month ↑, usedUnpriced)`: the partial check, a `count()` where `usedUnpriced > 0`.
- That's 3 composite indexes, from 53 to 56 (`firebase/firestore.indexes.json` holds 53 at D-138;
  the first draft said 60 to 63).
- **Single-field exemptions:** `days` (a map, never queried) and `currency`.

## 13. Screens and words

**The item page (managers): a section "Usage over time"** under the Usage card.
- **The range:** a segmented choice: **Last 12 months** (default), **This month**, **Last month**,
  **This year**, **Last year**, and **Year ▾** (every year from the first with data to this one).
- **The bars:** daily for a month, monthly otherwise. The bar is units used, and the cost sits beside
  each bar's label ("12 box · $150.00").
- **A table under the chart** with the same numbers, for screen readers and for reading exact
  values.
- **Unpriced units:** months with them say "12 box (8 without a cost)". Months before the item had a
  cost show units only, with "No cost was set then."
- **"Show on dashboard":** a checkbox. At the cap: "The dashboard shows up to 10 items. Take one off
  first." (`PIN_LIMIT_REACHED`).

**The dashboard (managers): a section "Material costs".**
- **The headline:** **Total material costs**, "$4,210.50 used in October", with a month picker
  (this month by default).
- **Partial:** "Some items have no unit cost, so this total leaves them out."
- **Each pinned item:** name, "18 box · $225.00 this month", and "↑ 4 box from last month" (or ↓,
  or "Same as last month"). It opens the item page.
- **Without a cost:** units only.
- **Empty:** "Pin up to 10 items from their pages to follow them here."

## 14. Read and write cost (Part B)

| Screen | Reads |
|---|---|
| Item chart, last 12 months | 12 month documents, + 1 for the year picker's first month |
| Item chart, This month or Last month (daily) | 1 |
| Item chart, a year | ≤ 12 |
| Dashboard section | 1 `sum()` (~1 read per 1,000 item-months that month) + 1 `count()` (unpriced) + 1 pins document + 2 month documents per pinned item (≤ 20) = **≤ 23** |
| A stock change (`adjustStock`, `receiveItem`, `correctMovement`) | +2 reads, +2 writes |
| Pin or unpin | ~5 reads (membership, entitlement), 1 write, 1 audit |
| Backfill, per 1,000 movements | 1,000 movement reads + their items' cost histories (1 query per item) + writes of 1,000 cost documents and one month document per item-month (batched) |

## 15. Backfill, audit, errors and tests (Part B)

**`scripts/operator/backfill-analytics.mjs --project … [--apply]`:**
- **The input:** every movement with `usage` (D-101), in the company's zone. Movements from before
  usage was stored have no `usage` and stay out, as on the Usage card.
- **Pricing:** from `itemCosts/{id}/costHistory` in force at `usage.at`, else unpriced.
- **Writes:** the cost documents and the month documents. It's idempotent: each document is set
  whole from the movements, never incremented, and the run takes a short company lock so it doesn't
  collide with live stock changes.
- **A dry run first**, then a summary line per company, and no amounts in the logs.

**Audit:** `analytics.pinned` / `analytics.unpinned` (target the item). The totals aren't audited:
they follow from movements.

**Errors:** `PIN_LIMIT_REACHED`, and `ANALYTICS_NOT_IN_PLAN` reserved for when the flag is enforced.

**Tests:**
- **Shared:**
  - the cost math, integer-scaled at 0–3 decimals, with rounding at the half;
  - a correction priced at its original's cost;
  - month and day keys in the company's zone, across a DST change and at midnight;
  - the currency rule within a month.
- **Functions and the emulator:**
  - each stock writer writes the cost and month documents in its transaction;
  - an import writes none;
  - a correction moves the original month, not today's;
  - concurrency: 10 parallel changes on one item give the exact month totals; changes on 50
    different items have no shared document;
  - the pins cap under a race;
  - the backfill, run twice, gives the same result, and equals what the live path writes.
- **Rules:** managers only on all three, employees refused with the sixth switch on, no writes.
- **Web:**
  - each chart range and its table;
  - the year picker's years;
  - partial and units-only wording;
  - pins at the cap;
  - the dashboard's month picker;
  - employees never see either section.
- **E2E journey 25:** changes over two months (a time-shifted seed); the chart; pinning;
  the dashboard's total and change; a correction moves an earlier month; 390 and 1280 px, light and
  dark.
- **Mutation checks:**
  1. A correction counted in today's month.
  2. An import counted.
  3. Cost priced at today's unit cost instead of the remembered one.
  4. Float math.
  5. The partial note dropped.
  6. A pin past 10.
  7. An employee reading `usageMonths`.
  8. The month in UTC instead of the company's zone.
  9. Two currencies summed.
  10. The backfill incrementing (a second run doubling).

## 16. Slices and owner steps (Part B, after Phase 8)

| Slice | What | Days |
|---|---|---|
| B1 | Shared: the schemas (`movementCosts`, `usageMonths`, pins, plan flags), cost math, month and day keys | 2 |
| B2 | Server: the three stock writers write cost and month documents; `pinItem`/`unpinItem`; the rules and 3 indexes (tests first); the plan flags in the seed. **Owner deploy:** rules and indexes (wait for **Enabled**) → seed `plans` → functions | 3 |
| B3 | The backfill script and its cloud check. **Owner:** dry run, then `--apply`, per runbook | 2 |
| B4 | The item page's "Usage over time" and Show on dashboard | 3 |
| B5 | The dashboard's Material costs section | 2.5 |
| B6 | E2E journey 25, runbook, by-hand checks, docs | 1.5 |

**Total: about 14 working days.**

## 17. The owner's answers (2026-11-01, D-136)

**All 15 recommendations below are accepted as written**, plus the owner's addition: Duplicate copies
the unit cost for managers only (§5).

1. **Decision number.** **Recommended:** D-136 for this note. Part A and Part B are recorded as its
   two halves; Part B is approved now and built after Phase 8.
2. **Where the cost lives.** **Recommended:** `itemCosts/{itemId}`, one document per item with a
   cost, plus its history. The alternative, a subcollection under the item, reads the same but makes
   the rules path longer.
3. **The currency line.** **Recommended:** one plain sentence under the select ("Costs already
   entered keep their numbers; they aren't converted."). No dialog, no lock, no confirm, so your "no
   warning" still holds.
4. **Changing the currency mid-month (Part B).** **Recommended:** a month keeps its first currency.
   Priced use in another currency counts as unpriced that month, and the total says it's partial.
   Never added together.
5. **The cost cap.** **Recommended:** 1,000,000.00 per unit (Part A). Part B's overflow is handled by
   Q11.
6. **`reorderTarget` from the web after removal.** **Recommended:** refused (`INVALID_INPUT`) so it
   can't creep back in; stored values stay untouched and readable. Alternative: keep accepting and
   ignore it.
7. **Employees' Add item when a cost is required later?** Not asked for. **Recommended:** Unit cost
   is never required.
8. **Cost history bound.** **Recommended:** 500 changes per item, then `COST_HISTORY_FULL`. Very
   unlikely to be reached.
9. **Received cost (Part B).** **Recommended:** store it, so purchases can be reported later without
   another backfill, but don't show it yet.
10. **The company total.** **Recommended:** a `sum()` aggregation over the item-month documents, not
    per-company shards (B5's challenge). If the dashboard ever feels slow at your largest company, add
    shards then; the item-month documents don't change.
11. **Overflow (Part B).** **Recommended:** compute a movement's cost with BigInt. If it would pass
    2^53 minor units, store it as unpriced and log `cost_overflow`. That's 90 trillion dollars, so it
    never happens in practice.
12. **Does "See item costs" open analytics to employees?** **Recommended:** no. It shows the unit
    cost only; analytics stay managers-only, as you described.
13. **Pin list names.** **Recommended:** snapshots in the pins document, refreshed by `updateItem` on
    a rename (one extra read when the item is pinned). That saves 10 reads per dashboard load.
14. **The year picker's first year.** **Recommended:** the item's first month document (one indexed
    read), not the company's first year. The picker lists only years where this item has data.
15. **Part B and plan flags.** **Recommended:** seed `analytics: true` and `analyticsYears: 10` on
    every plan now, and enforce nothing. The flags exist so pricing can switch them later without a
    migration.
