# Phase 6, low-stock reports, ordering and receiving: design note

Status: **approved by the owner on 2026-10-29, with the answers and fixes recorded in §16 (D-125).
Slices 1 and 2 deployed to `pilotbin-dev`; slice 3 built and approved (D-126); slice 4 built
(D-128), not deployed** (§17; rollouts in CLOUD_DEV_RUNBOOK §43–§47).
Sources: PRODUCT_SPEC FR-LOW-01..04, FR-PUR-01..08, US-LOW-01..04, US-PUR-01..04; IMPLEMENTATION_PLAN
Phase 6; ARCHITECTURE §6.4 and §12; DATABASE_SCHEMA §3.10, §3.12, §3.13, §5, §7; D-026, D-027, D-028,
D-070, D-093, D-109, D-111, D-116–D-121; the owner's additions and answers of 2026-10-29.

## 1. What the owner asked for, and what it means

- **Report low stock** from three places, for every member: the item page, each item row's "⋯"
  menu on Items, and the dashboard's low-stock list.
- **The same three places** offer a Follow-up. "Warn a manager about a low item" is **reporting
  it**: a report is the warning, and managers see it at once (§11, §12).
- **Any active member may follow up on any pending report** (owner): the limits are the report's,
  shared by everyone (§7).
- **The dashboard gets the cards left out of Phase 5:** Reported, On order and Overdue. The
  managers' bell gets "N low-stock reports" and "N orders overdue" (§12).
- **No muting** of reminders or follow-ups in this phase.
- **Names that never clash with "Ask to confirm"** (D-093; named "Stock count request" since D-150): §2.

## 2. Names

Restock screens use their own family of words; the confirm side keeps every word it has today
("Inventory check requests", the Activity tab "Requests", "Open requests", the bell's lines).

**The rule (one-way):** Restock screens never say *request*, *confirm* or *check*.

| | Restock (Phase 6) |
|---|---|
| Family word | **Restock** |
| Start it | **Report low stock** |
| What it is called | a **low-stock report**; once ordered, an **order** |
| Item badge | **Reported** · **Ordered · arrives Thu 5 Nov** · **Overdue · was due Tue 3 Nov** |
| Nudge | **Follow up** |
| Manager actions | **Mark as ordered**, **Don't order**, **Change arrival date**, **Cancel order** |
| Member actions | **Receive delivery**, **Withdraw report** (the reporter's own, while reported; managers may withdraw any) |
| The list | **Items → Restock** (§11), tabs **Reported**, **On order**, **Closed** |
| Dashboard section | **"Restock"**: **Reported**, **On order**, **Overdue** |
| Bell lines (managers) | "N low-stock reports", "N orders overdue" (§12) |

## 3. Data model

All under `companies/{cid}/`. Strict Zod schemas in `packages/shared` (unknown keys refused), and a
registry entry for each collection (members read, no client writes). **Built in slice 1:** the
three schemas, the item's new `procurement`, and the registry entries.

### 3.1 `purchaseRequests/{requestId}`: the report and, once ordered, the order line

The ID is derived from the reporter's submission (`deriveRequestDocId(company, uid,
'purchase_request', requestId)`, 20 letters and digits), so a retried report returns the one it made.

| Field | Type and limits | Set by |
|---|---|---|
| `itemId` | auto ID | report |
| `itemName`, `unit`, `precision` | snapshots at report time (name ≤ 120, the unit label, 0–3) | report |
| `status` | `pending` · `ordered` · `received` · `rejected` · `cancelled` | every transition |
| `requestedBy`, `requestedByName`, `createdAt` | uid, name snapshot (≤ 80), server time | report |
| `suggestedQuantity?` | > 0, fits `precision`, ≤ 1e9 | report |
| `note?` | the reporter's note: plain single-line text, 1–200 characters (D-086's rules). Only here: never in history, audit entries, Activity, events or logs | report |
| `followUpCount` | 0–20 (`settings.followUp.maxPerRequest` is at most 20) | report (0), follow-up |
| `lastFollowUpAt?`, `lastFollowUpBy?` | Timestamp, uid of whoever sent the last one | follow-up |
| `orderedBy?`, `orderedByName?`, `orderedAt?` | | mark ordered |
| `orderedQuantity?` | > 0, fits `precision`, ≤ 1e9 | mark ordered |
| `supplierId?`, `supplierName?` | an active supplier of this company; name snapshot | mark ordered |
| `orderId?` | the group, when two or more were ordered together (§3.3) | mark ordered |
| `expectedArrivalDate?` | `YYYY-MM-DD`, in the company's time zone | mark ordered, change date |
| `expectedArrivalTime?` | `HH:MM`, 24-hour, optional | mark ordered, change date |
| `overdueFrom?` | Timestamp: the end of that day in the company's time zone, or that time (§6) | mark ordered, change date |
| `arrivalChangeCount` | 0–10: date changes so far; the 11th is refused | report (0), change date |
| `receivedQuantity` | ≥ 0, running total (0 until a delivery) | receive |
| `receiptCount` | 0–20: deliveries so far; the 20th must complete or close the order | report (0), receive |
| `lastReceivedAt?`, `lastReceivedBy?`, `lastReceivedByName?` | | receive |
| `closedAt?`, `closedBy?`, `closedByName?` | when it left `pending`/`ordered` | close |
| `closeReason?` | `received` · `rejected` · `withdrawn` · `cancelled` · `item_archived` | close |
| `decisionNote?` | the manager's reason for Don't order (required) or a cancel (optional): plain single-line text, 1–200; on the request only | reject, cancel |
| `updatedAt`, `version` | every write (`version` + 1, at most 52, §3.2) | every transition |

`closeReason` and `status` go together: `withdrawn` (the reporter withdrew it), `cancelled` (a
manager cancelled someone else's report, or an order) and `item_archived` are all `cancelled`. The
schema refuses any other pairing, a closed request without who/when/why, an open one with them,
order fields on a report that was never ordered, and Don't order without a reason.

Changes from DATABASE_SCHEMA §3.12 (now amended):
- The estimate is stored as **the date and time typed**, plus the instant it becomes overdue,
  instead of one `expectedArrivalAt` and a "has time" flag. A date has no instant until a time
  zone is applied; storing what was typed keeps "arrives Thu 5 Nov" exact.
- `completedAt`/`decidedAt` become one `closedAt` with a `closeReason`.
- The note is 200 characters on one line (D-086), not 500.
- The two caps' counters, `arrivalChangeCount` and `receiptCount`, are new.

**One open request per item** (§8.1). No company-wide cap: items are already capped by the plan, so
open requests are too.

### 3.2 `purchaseRequests/{requestId}/history/{entryId}`: append-only

`{ type, actorUid, actorName, at, opId, fromStatus?, toStatus, quantity?, expectedArrivalDate?, expectedArrivalTime?, followUpNumber? }`

- `type`: `reported`, `follow_up`, `ordered`, `arrival_changed`, `received_partial`,
  `received_complete`, `rejected`, `withdrawn`, `cancelled`, `item_archived`.
- **Every entry names who** (`actorUid`, `actorName`): archiving is a manager's action too.
- **No notes in history.** The report's note and the decision note stay on the request.
- **IDs:** `{n}_{type}`, where `n` is the request's `version` after the write, **zero-padded to
  four digits** (`0007_ordered`), so ID order is write order. A retried transaction writes the
  same ID.
- **`opId`** is derived from the caller and the submission's `requestId`. A retried call (the same
  `requestId`) finds the entry it wrote with one indexed read and returns the first result.
- **The real bound is 52 entries:** 1 report + 20 follow-ups + 1 order + 10 date changes + 20
  deliveries (the 20th completes it); or 19 deliveries and a cancel. Every request write adds
  exactly one entry, so `version` ≤ 52 too (the schema refuses 53). A request's history is one
  read of ≤ 52 documents.

### 3.3 `purchaseOrders/{orderId}`: a group, only when several were ordered together

`{ requestIds (2–50, distinct), itemCount, supplierId?, supplierName?, expectedArrivalDate, expectedArrivalTime?, overdueFrom, orderedBy, orderedByName, orderedAt, createdAt }`

- Written once, by `markOrdered`, and never updated. Each request keeps its own estimate and status
  (FR-PUR-03: "estimates remain editable per request"), so the group needs no status.
- **No order number.** DATABASE_SCHEMA §3.13 took one from `meta/counters`, a per-company hot
  document; the guide (rule 17) asks to avoid that. The UI says "Ordered with 4 other items on
  Thu 29 Oct" instead.

### 3.4 The item's `procurement` field

```ts
procurement: {
  state: 'none' | 'reported' | 'ordered',
  requestId?,            // present unless 'none'; also the one-open-request guard (§8.1)
  reportedAt?,           // required when reported
  orderedAt?,
  expectedArrivalDate?, expectedArrivalTime?,   // replace expectedArrivalAt / expectedArrivalHasTime
  overdueFrom?,          // the list, the item page and the dashboard list compare it with now
  receivedSoFar?,        // > 0 after a partial delivery
}
```

- Every member already reads items, so the list, the item page and the dashboard show Reported,
  Ordered with the date, and Overdue **with no extra read**.
- `none` carries nothing else; only `ordered` carries the date, `overdueFrom` and `receivedSoFar`,
  and always the first two.
- **No migration:** every item written so far has `{ state: 'none' }`.

### 3.5 The movement

A delivery is an ordinary immutable movement:
- `source: { type: 'delivery', refId: requestId }`;
- `usage.received` is the quantity (D-101);
- the ID is `mv_{hash(companyId|uid|requestId)}`, as for manual changes;
- an optional `note` (D-086).

No new movement fields. **A delivery is not correctable in Phase 6** (§9).

## 4. `updatedAt` and `version` on the item

D-109's rule, extended (owner: yes):
- **Procurement-only writes never touch `updatedAt`, `updatedBy` or `version`.** That covers report,
  withdraw, Don't order, mark ordered, change date and cancel order. They write only `procurement`.
- **A delivery is a stock change.** It writes `quantity`, `lowStock`, `lastMovementAt`, `updatedAt`
  and `updatedBy`, never `version`, exactly as `adjustStock` does, and `procurement` in the same
  transaction.
- **A follow-up doesn't write the item at all.**
- **Archiving** is an item change (status, `updatedAt`, `version`, as today); it clears
  `procurement` in the same update.
- **`updateItem` keeps `procurement`:** it writes only the fields that change. Pinned by a test.
- **Duplicate never copies it:** the form builds a new item with `{ state: 'none' }` (slice 3 pins it).

## 5. Status machine and who may do what

```text
                 reportLowStock (any member)
                          │
                          ▼
   ┌──────────────── pending ───────────────────────────┐
   │ sendFollowUp (any member, §7): stays pending        │
   │                                                     │
   │ markOrdered (manager)       rejectPurchaseRequest (manager, reason)    → rejected
   ▼                             cancelPurchaseRequest (reporter or manager) → cancelled
 ordered ── updateExpectedArrival (manager, ≤ 10) ── stays ordered      archiveItem → cancelled
   │     ── receiveItem partial (any member, ≤ 19) ── stays ordered          (item_archived)
   │     ── receiveItem complete (any member; the 20th must be) → received
   └──── cancelPurchaseRequest (manager, optional reason) → cancelled
 archiveItem on an item on order → refused, ITEM_ON_ORDER
```

| Transition | Employee | Manager | Notes |
|---|:--:|:--:|---|
| report (none → pending) | ✅ | ✅ | the item must be active and have no open request |
| follow up (pending) | ✅ any report | ✅ any report | the shared throttle (§7) |
| withdraw (pending → cancelled) | own report | any | `withdrawn` (the reporter's own) or `cancelled` (a manager's, optional reason) |
| mark ordered (pending → ordered) | ❌ | ✅ | one or many; arrival date required |
| change arrival date (ordered) | ❌ | ✅ | at most 10 per order |
| receive, partial or complete (ordered) | ✅ | ✅ | not on a pending report (§10); at most 20 per order |
| reject: Don't order (pending → rejected) | ❌ | ✅ | reason required |
| cancel order (ordered → cancelled) | ❌ | ✅ | optional reason (slice 2) |
| archive the item | ❌ | ✅ | a pending report is cancelled; an item on order is refused (§8.5) |

**Every other transition is refused** with `REQUEST_NOT_PENDING` or `REQUEST_NOT_ORDERED`. A closed
request is final, and the item can be reported again at once. The machine is a pure, table-tested
function in `packages/shared` (`nextRequestStatus(status, action)`, `transitionRefusal(action)`),
used by every callable. **Built in slice 1.**

## 6. Arrival date and the overdue rule

- **The estimate is a date, with an optional time,** in the company's time zone. The date must be
  from today (in the company's zone) up to 365 days ahead (`arrivalDateProblem`). The time is
  `HH:MM`.
- **`overdueFrom`** is computed once, when the date is set or changed (`overdueFromMs`):
  - with a time: that time on that date, in the company's zone (a time the clocks skip counts from
    the change; a time that happens twice is its first occurrence);
  - without one: the start of the next day, so "arrives Thu 5 Nov" is overdue from Fri 6 Nov 00:00.
- **Overdue is derived at read time:** `status == 'ordered'` and `overdueFrom <= now`. Nothing writes
  "overdue"; the item badge and the lists compare `overdueFrom` with the device's clock.
- **A later change of the company's time zone** doesn't move estimates already set. They keep the
  instant computed when they were typed, and the date shown is the stored one.
- **The dashboard counts it in one aggregation:** `count()` of `purchaseRequests` where
  `status == 'ordered'` and `overdueFrom <= now`, on the composite index `(status ↑, overdueFrom ↑)`.
  That's 1 read per 1,000 overdue orders. The same index orders the On order tab (soonest first).
- **No overdue job in Phase 6** (owner). Managers see overdue orders on the dashboard and in the
  bell. `order.overdue` stays a **reserved event type** for Phase 9, which decides how to notify.

The rules are pure and table-tested (time zones, daylight-saving changes, the range). **Built in
slice 1.**

## 7. Follow-up throttle

The settings already exist: `settings.followUp` holds `minDaysBeforeFirst`, `minDaysBetween` and
`maxPerRequest`, in whole days 1–30 and 0–20 per request (D-070). Settings already edits them. The
callable reads them **inside the transaction**, so a change applies to every pending report at its
next follow-up.

**Any active member may follow up on any pending report (owner; FR-LOW-03 and D-028 amended).** The
throttle is **shared per report**:
- the first follow-up after `minDaysBeforeFirst` from the report;
- each later one after `minDaysBetween` from the last follow-up **by anyone**;
- at most `maxPerRequest` per report, whoever sends them.

History and audit record who sent each one. Withdraw stays with the reporter or a manager.

A pure, table-tested rule in `packages/shared` (built in slice 1):

```ts
followUpAvailability(request, settings, nowMs):
  | { ok: true, followUpNumber }
  | { ok: false, reason: 'not_pending' | 'none_allowed' | 'limit_reached' }
  | { ok: false, reason: 'too_soon', availableAtMs }
```

- **"Whole days" means whole 24-hour periods** from the report, or from the last follow-up. So 1 day
  after a report made at 14:05 means 14:05 the next day.
- The codes: `REQUEST_NOT_PENDING`, `FOLLOW_UPS_OFF` (`maxPerRequest: 0`), `FOLLOW_UP_LIMIT_REACHED`,
  and `FOLLOW_UP_TOO_SOON` with `{ availableAtMs }` (§9).
- `maxPerRequest: 0` means no follow-ups. The button is hidden, with "Follow-ups are turned off for
  this company" in the item's restock card.
- **The UI shows when it becomes available:** "Follow up (from Thu 30 Oct, 14:05)", disabled until
  then, using the same function. The server is the authority.
- **A follow-up** writes the request (`followUpCount + 1`, `lastFollowUpAt`, `lastFollowUpBy`), a
  history entry, an audit entry and the event `request_follow_up_{requestId}_{n}`, all in one
  transaction. A retried call (same `requestId`) finds its history entry and returns its number.
- **The setting's label (slice 3):** "Wait before allowing a follow-up (days)", with the helper text
  "If a low-stock report has had no answer after this many days, any member can send a reminder to
  the managers."
- **No muting** in this phase (owner).

## 8. Concurrency

Every callable is one transaction that reads everything it needs before it writes, and retries on
contention (`CONTENDED_MAX_ATTEMPTS`, 10).

**A transaction abort is retryable with the same `requestId`** (owner). When Firestore gives up
under contention the call fails with `INTERNAL`; sending the same submission again either finds what
the first attempt did (the derived request ID, or the history entry's `opId`) or does it once.

### 8.1 One open report per item

**The item's own `procurement.requestId` is the guard** (owner: yes), with no separate
`uniq/openreq_{itemId}` document; AI guide rule 15c and DATABASE_SCHEMA §3.12 are amended.
- Every request transaction reads the item and writes its `procurement`, so two reports for one
  item conflict on the item document. Firestore re-runs the loser, which then sees `reported` and is
  refused with `REQUEST_ALREADY_OPEN`, naming the open request.
- A pointer to a request that is missing, unreadable or closed (which nothing should leave) never
  blocks a report or an archive: it counts as none, is replaced, and is logged as one count-only
  warning.
- **Test (built):** 10 members report one item at once: exactly one request, nine
  `REQUEST_ALREADY_OPEN` naming it, one history entry, one event. Passed 3 runs out of 3 on the
  emulator, so the fallback to 6 (as D-110) wasn't needed.

### 8.2 Parallel receives (slice 2)

Each receive reads the item and the request.
- **Deliveries never conflict:** they add quantities, each with its own `requestId`, so both apply
  in turn and `receivedQuantity` and the item's quantity both end as the sum.
- **Two "complete"s:** the second finds `received` and is refused with `REQUEST_NOT_ORDERED`. The
  dialog then offers to save the quantity as an ordinary Add stock instead, so a real delivery is
  never lost.
- **Test:** 5 parallel partial receives, then 2 parallel completes. Expected: the quantity, the
  movements and `receivedQuantity` exact, one `received_complete` entry, one refusal.

### 8.3 Receive versus adjust (slice 2)

Both change the same item document, so Firestore serialises them. Neither reads a quantity the user
typed as an absolute, except a `set` Update with `expectedQuantity` (D-087), whose conflict check
already sees the delivery.
- **Test:** a receive and an Update in parallel. Both apply, the movement chain is unbroken, and
  the integrity job finds no drift.

### 8.4 Double mark-ordered (slice 2)

Two managers order the same reports:
- the second finds `ordered` and is refused, all or nothing;
- a retry of the same call (same `requestId`) returns the first result;
- a request in a multi-select that is no longer pending refuses the whole call, naming the items,
  and nothing is written. The queue re-reads.

**Test:** two parallel `markOrdered` calls over overlapping selections. Expected: one succeeds, the
other writes nothing, and no request belongs to two orders.

### 8.5 Archiving

**Split (owner):**
- **A pending report is cancelled** in archive's transaction: `closeReason: item_archived`, a
  history entry, an audit entry and the `request.cancelled` event; the item's `procurement` is
  cleared in the same update. Restore doesn't reopen it.
- **An item with an ordered request can't be archived:** `archiveItem` refuses with `ITEM_ON_ORDER`,
  writing nothing. The UI says "This item is on order. Receive or cancel the order first."
- **The archive confirmation** (slice 3) says the pending report will be cancelled, when there is one.
- **Races (built):** a report racing an archive either wins (and archiving then cancels it) or is
  refused with `ITEM_ARCHIVED`; never a pending report on an archived item. Withdraw racing Don't
  order: exactly one closes it, the other is `REQUEST_NOT_PENDING`.

## 9. Callables

All are **class `write`**:
- a **read-only** company (trial ended, subscription ended) refuses them with `ENTITLEMENT_READ_ONLY`;
- so does a **deactivated** one (D-120: deactivated resolves to read-only);
- a blocked one is refused too.

None is `lifecycle` or `account`. The UI shows the actions off, with why, through
`readOnlyText(reason, 'restock')`, a new effect worded like the others ("This company is deactivated,
so restocking is turned off.").

| Callable | Capability (role) | Input (strict) | Writes | Slice |
|---|---|---|---|---|
| `reportLowStock` | `report_low_stock` (any) | `companyId, itemId, requestId, suggestedQuantity?, note?` | request, history, item `procurement`, audit, event `request.created` | 1 |
| `sendFollowUp` | `send_follow_up` (any) | `companyId, purchaseRequestId, requestId` | request, history, audit, event `request.follow_up` | 1 |
| `cancelPurchaseRequest` | `cancel_own_request` (any; the reporter or a manager) | `companyId, purchaseRequestId, requestId, note?` (managers only) | request, history, item `procurement`, audit, event `request.cancelled` | 1 (pending); 2 (orders) |
| `rejectPurchaseRequest` | `manage_purchasing` | `companyId, purchaseRequestId, requestId, note` | request, history, item, audit, event `request.rejected` | 1 |
| `markOrdered` | `manage_purchasing` | `companyId, purchaseRequestIds (1–50, distinct) or itemId, requestId, expectedArrivalDate, expectedArrivalTime?, supplierId?, orderedQuantities?` | each request, history and item; the order when ≥ 2; audit (one entry); one event per request `request.ordered` | 2 |
| `updateExpectedArrival` | `manage_purchasing` | `companyId, purchaseRequestId, requestId, expectedArrivalDate, expectedArrivalTime?` | request, history, item, audit, event `request.eta_changed` | 2 |
| `receiveItem` | `receive_items` (any) | `companyId, purchaseRequestId, requestId, quantity (≥ 0), complete, expectedQuantity?, note?` | movement (delivery), item quantity and `procurement`, request, history, audit, event `request.received`; the low-stock event if it crosses (FR-LOW-04) | 2 |

- **IDs:** every input ID is loaded from the same company path (rule 3). The supplier must be
  active.
- **Refusals** are by stable code (built in slice 1 unless marked):
  - `REQUEST_ALREADY_OPEN`, sent with `{ purchaseRequestId }` (the open one);
  - `REQUEST_NOT_PENDING`, `REQUEST_NOT_ORDERED`;
  - `FOLLOW_UP_TOO_SOON`, sent with `{ availableAtMs }`; `FOLLOW_UP_LIMIT_REACHED`; `FOLLOW_UPS_OFF`;
  - `ITEM_ARCHIVED`, `ITEM_ON_ORDER`;
  - slice 2: `ARRIVAL_DATE_INVALID`, `ARRIVAL_CHANGE_LIMIT_REACHED` (an 11th date change),
    `RECEIPT_LIMIT_REACHED` (a partial 20th delivery: it must complete or close the order),
    `QUANTITY_CHANGED` (receive with `expectedQuantity`, the existing code of D-087), and
    `DELIVERY_NOT_CORRECTABLE` (`correctMovement` on a delivery); the supplier is `ENTRY_NOT_FOUND` or
    `ENTRY_ARCHIVED` as everywhere.
  - **Error details:** until now only `RATE_LIMITED` carried a detail. The wrapper now sends exactly
    one allowed detail per code (checked at run time, else dropped): `retryAfterSeconds`,
    `purchaseRequestId` (an auto ID every member reads on the item anyway) and `availableAtMs`.
- **Quantity 0** is allowed only with `complete: true` on an order that has already received
  something. That's "the rest isn't coming; close it".
- **Delivery movements are not correctable in Phase 6** (owner). `correctMovement` refuses them with
  its own code, and the item's History shows no Correct button on them; the message is "Deliveries
  can't be corrected; use Update to fix the quantity." Built and tested in slices 2 (server) and 4
  (History).
- **Rate limits (owner): one per callable, each per user per hour,** in `platformConfig.rateLimits`.
  Each call that writes writes an event (Phase 9's notifications), so these bound what one person
  can make managers receive. Retries of the same `requestId` and refused calls count nothing. Each
  callable fails closed (`INTERNAL`) until its key is in the project's config, so the seed step
  comes before the functions (§15).

  | Key | Callable | Seed |
  |---|---|---|
  | `reportLowStockPerHourPerUser` | `reportLowStock` | 60 |
  | `sendFollowUpPerHourPerUser` | `sendFollowUp` | 30 |
  | `cancelPurchaseRequestPerHourPerUser` | `cancelPurchaseRequest` | 60 |
  | `rejectPurchaseRequestPerHourPerUser` | `rejectPurchaseRequest` | 120 |
  | `markOrderedPerHourPerUser` | `markOrdered` | 60 |
  | `updateExpectedArrivalPerHourPerUser` | `updateExpectedArrival` | 60 |
  | `receiveItemPerHourPerUser` | `receiveItem` | 120 |

  All seven keys are in the schema and the seed from slice 1, so the config is set once.
- **`archiveItem` gains the split** (§8.5), in the same transaction.
- **The manifest** gets the seven new entries (four in slice 1), and the entitlement-contract and
  tenant-isolation suites cover them.

## 10. Receiving, and "Mark order as received?"

**Receive delivery** appears on an item that is **Ordered**, on the item page's restock card and in
the On order tab, for every member. It opens a sheet with:
- Quantity received, prefilled with what's left (`orderedQuantity − receivedQuantity`, when an
  ordered quantity was given; else empty), at the item's precision;
- **"Is the order complete?"**: Yes, everything has arrived (the default when the quantity reaches
  the ordered amount) / No, more is coming. On the 20th delivery only Yes is offered, with "This is
  the 20th delivery for this order, so it closes the order.";
- an optional note (D-086).

Saving calls `receiveItem`.
- **Complete:** the request becomes `received`, the item's `procurement` is cleared, and the badge
  goes.
- **Partial:** it stays `ordered`, and the badge reads "Ordered · 6 of 10 box received · arrives Thu
  5 Nov".

**"Mark order as received?" in the Update dialog (FR-PUR-04; owner: asked before saving, with no
preselected answer).**
- **Only when the item is Ordered and the change is an increase** (Add stock, or a counted quantity
  above the current one), the dialog shows a **required** choice with nothing selected: "Is this
  the order arriving? ○ No, an ordinary change ○ Yes, record it as the delivery". Save stays off
  until one is chosen. Yes reveals "Is the order complete?".
- With Yes, the save goes through `receiveItem` with the increase (and `expectedQuantity` for a
  counted value), so the movement is a `delivery` tied to the order.
- With No, it is an ordinary `adjustStock`.
- In every other case (not Ordered, or not an increase) the dialog is unchanged.

**Count checks and deliveries:** a delivery never answers a count check (D-093). If the item is in
an open count check, the dialog says so, and Yes saves a delivery that leaves the check waiting.

**Receiving a pending report** (not yet ordered) isn't possible. An ordinary Add stock works as
always, and the restock card then suggests "Stock went up. Withdraw your report?" (to the reporter
or a manager).

## 11. Screens (slices 3 and 4)

**Report low stock** opens one sheet from three places, each passing the item:
- the item page's restock card;
- the item row's "⋯" menu (every member; today it holds Stock count request (D-150; was Ask to confirm), Duplicate and Archive item (D-154; was Delete item));
- the dashboard's low-stock list (a "⋯" beside Update, holding Report low stock and Follow up).

The sheet asks for a suggested quantity (prefilled with `reorderTarget − quantity` when a reorder
level is set) and a note (200, with a counter), then Report. **Both note fields (the report's note
and Don't order's reason) say "Everyone in the company can read this."** When a report is already
open, the same places show its state instead, with Follow up for every member.

**The item page's restock card** sits under the stock card. Its states:
- none: "Report low stock" (on any active item, not only low ones; FR-LOW-02);
- Reported: who, when, the note, Follow up (anyone) / Withdraw (the reporter or a manager);
- Ordered: the date and supplier, received so far, Receive delivery, and for managers Change
  arrival date / Cancel order;
- Overdue: as Ordered, worded "was due …".

It reads the open request (1 read) only when `procurement.requestId` is set.

**Badges on Items rows and the dashboard's low-stock list** come from the item document:
"Reported", "Ordered · Thu 5 Nov", "Overdue". Each has a dot and words, never colour alone.

**Items → Restock** (`/c/items/restock/`), for every member (transparency, D-026):
- **Reported:** pending reports, newest first, 25 a page. Managers get select mode with **Mark as
  ordered** (the sheet: arrival date required, time optional, supplier prefilled from the items'
  supplier when they share one, a quantity per item) and **Don't order**.
- **On order:** soonest first, Overdue on top, with Receive delivery for everyone and Change arrival
  date / Cancel order for managers.
- **Closed:** received, rejected and cancelled, newest first, 25 a page.

Reached from the bell (each line its tab), a link on the Items page header ("Restock"), and the item
page's card. **As built (D-128):** the Reported and On order tabs show counts ("On order 3 · 1
overdue", owner); the arrival date stays required (owner); select mode orders 1–50 reports, two or
more as one order; the supplier is prefilled by reading the selected items (≤ 50, when the sheet
opens: a report doesn't carry its item's supplier); on this page the managers' bell takes the
page's counts instead of reading its own.

**Dashboard: no Restock section** (owner, 2026-10-29, D-126). Instead, each row of the low-stock
list has a chip the same size as "Low" or "Out", beside it: **Reported**, **On order** or
**Overdue**, each with an icon. The managers' bell keeps its two lines.

**The archive confirmation** says "Its low-stock report will be cancelled." when the item has a
pending one; on an item on order, Archive explains "This item is on order. Receive or cancel the
order first."

**History:** a delivery shows no Correct button (§9).

**Activity** gets one line per audit entry (§14). Notes are never shown there.

## 12. The bell

Owner's answer:
- **Managers:** "N low-stock reports" (pending; `count()`, 1 read) and "N orders overdue" (the
  overdue count, 1 read). They link to Items → Restock's Reported and On order tabs (D-128).
- **Employees get no restock line.**
- **Cost:** managers +2 on every page, Home too (`BELL_QUERIES` for managers 4 → 6; the dashboard
  has no restock counts to share, D-126); employees +0 (2).
- **Reporters' own updates** ("your report was ordered") wait for Phase 9's events.

## 13. Events for Phase 9

All in the transaction that causes them, with deterministic IDs. The payloads are scalars only:
IDs, the item's name, quantities, dates. Never a note.

| Type (new in `EVENT_TYPES`) | ID | For (Phase 9) | Slice |
|---|---|---|---|
| `request.created` | `request_created_{rid}` | managers | 1 |
| `request.follow_up` | `request_follow_up_{rid}_{n}` | managers | 1 |
| `request.ordered` | `request_ordered_{rid}` | the reporter | 2 |
| `request.eta_changed` | `request_eta_{rid}_{version}` | the reporter | 2 |
| `request.received` | `request_received_{rid}_{version}` (partial and complete, and a close without stock, which has no movement; the payload says which, and names the movement when there is one) | the reporter | 2 |
| `request.rejected` | `request_rejected_{rid}` | the reporter | 1 |
| `request.cancelled` | `request_cancelled_{rid}` (withdrawn, cancelled or item_archived) | the reporter, unless they withdrew it | 1 |
| `order.overdue` | reserved: nothing writes it in Phase 6 | managers | Phase 9 |

The existing `item.low_stock` is unchanged. FR-LOW-04 holds: a report never comes from automatic
detection.

## 14. Audit entries

`targetType: 'purchase_request'`, `targetId: requestId`. The metadata holds the item ID, the item
name (snapshot), quantities, dates and the supplier name. **Never a note** (D-086). The actions:

- `purchase_request.reported` (the suggested quantity and unit, when given);
- `purchase_request.follow_up` (n of max, and whether the reporter sent it);
- `purchase_request.withdrawn`;
- `purchase_request.rejected` (`reasonGiven: true`, never the reason);
- `purchase_request.cancelled` (by a manager, with `reasonGiven` when given; or
  `closeReason: item_archived`);
- slice 2: `purchase_request.ordered` (**one entry per call**, listing up to 50 items by name,
  capped like D-111's names at 500 characters with "+N"), `purchase_request.arrival_changed`
  (from → to), `purchase_request.received` (quantity, partial or complete).

Activity's wording gets a line for each, for example "ordered 5 items, arriving Thu 5 Nov" and
"received 6 box of “Cyan ink” (order complete)".

## 15. Rules, indexes, deploy order, read cost

**Rules (built):** `purchaseRequests/{id}`, `…/history/{id}` and `purchaseOrders/{id}` are **read by
any active member** (`activeMember(cid)`, the existing helper), with **no client writes**; the
default deny covers everything else. The rules tests cover the read and write matrix for every actor
in two companies, collection-group reads denied, and the app's queries (the three tabs, the three
counts, a request's history).

**Indexes (built): 3 new composite indexes, 49 → 52.**

| Scope | Fields | For |
|---|---|---|
| `purchaseRequests` | `status ↑, createdAt ↓` | Reported tab; the pending count |
| `purchaseRequests` | `status ↑, overdueFrom ↑` | On order tab (soonest first); the Overdue count |
| `purchaseRequests` | `status ↑, closedAt ↓` | Closed tab (`status in [...]`), newest closed first |

Single-field exemptions: `note` and `decisionNote` on `purchaseRequests` (never queried; saves
index writes). `history.opId` keeps its automatic index (the retry check filters on it).

Not added: DATABASE_SCHEMA §5's `items (status, procurement.state, procurement.expectedArrivalAt)`,
the collection-group index (no overdue job), `purchaseOrders (status, createdAt)` (no order list),
`requestedBy, createdAt` ("my reports") and `itemId, createdAt` (an item's past reports).

**Deploy order (owner), each slice:**
1. **Rules and indexes** (slice 1). Wait until the three indexes show **Enabled**.
2. **Rate limits:** `seed-config --set rateLimits`, a dry run first, then `--apply` (slice 1 sets all
   seven keys).
3. **Functions** (slices 1 and 2).
4. **Web** (slices 3 and 4).

Each slice's rollout has a runbook section and cloud-check lines (§18).

**Read cost (rows for DATABASE_SCHEMA §7):**

| Screen / part | Reads | Notes |
|---|---|---|
| Dashboard, Restock cards | none: removed (owner, D-126); the low-stock rows' chips come from the item documents | Home stays 7 and 8 queries |
| The bell | managers: pending `count()` + overdue `count()`; employees: none | managers +2 on every page, Home too (D-126); +0 on Items → Restock, which shares its counts (D-128) |
| Items list, badges | 0 | from the item documents |
| Item page, restock card | the open request 1, only when `procurement.requestId` is set | its history when opened: ≤ 52 |
| Items → Restock, the tab counts (D-128) | 3 `count()`s: pending, ordered, overdue | ~1 read each per 1,000; the managers' bell takes its two from them on this page |
| Items → Restock, Reported | 25 a page | Load more 25 |
| Items → Restock, On order | 25 a page | soonest first |
| Items → Restock, Closed | 25 a page | |
| Report sheet / Receive sheet | 0 | |
| Mark as ordered sheet | from the list: the selected items, 1 each (≤ 50), for the supplier prefill (D-128); from the item page: 0; the names copy is shared with Items | |
| The Update dialog on an item on order | the order, 1 (D-128) | |
| Item page, an order group's size | 1, only for a request in a group (D-128) | |
| `reportLowStock` (server) | about 7: membership and entitlement 3, the request (retry check), the item, the config and the rate counter; + the open request when the item points to one | |
| `sendFollowUp` (server) | about 8: membership and entitlement 3, the request, the history `opId` query (1), the company settings, the config and the rate counter | |
| `cancelPurchaseRequest` / `rejectPurchaseRequest` (server) | about 8: as `sendFollowUp`, with the item in place of the settings | |
| `archiveItem` (server) | + 1 when the item points to a request | |
| `markOrdered` (server) | *est.* 5 + 2 per request (the request and its item), + the supplier | 50 requests: ≤ 106 |
| `receiveItem` (server) | *est.* 8: as above, with the item and the movement (retry check) | |

## 16. The owner's answers (2026-10-29)

1. **Names:** yes for the Restock family. **Don't rename the count-check side** (keep "Inventory
   check requests", the "Requests" tab, "Open requests" and the bell's lines). The rule is one-way:
   Restock screens never say request, confirm or check. The confirm-side renames are out of slice 3.
2. **Follow-ups:** **any active member may follow up on any pending report** (the owner's decision).
   FR-LOW-03 and D-028 are amended; `not_reporter`/`NOT_REPORTER` are gone. The throttle is shared
   per report (§7). History and audit record who. Withdraw stays with the reporter or a manager.
   Cloud-check line 4: a non-reporter's follow-up is allowed and counts in the same limit.
3. **The guard:** yes, the item's `procurement.requestId`; AI guide rule 15c and DATABASE_SCHEMA
   §3.12 amended. A transaction abort is retryable with the same `requestId`. Use 6 parallel reports
   (as D-110) only if 10 flake (they didn't: §8.1).
4. **`updatedAt` and `version`:** yes (§4).
5. **Archiving: split** (§8.5). A pending report is cancelled (`item_archived`); an item on order
   makes `archiveItem` refuse with `ITEM_ON_ORDER` ("This item is on order. Receive or cancel the
   order first."). The confirmation says the pending report will be cancelled. Cloud-check line 12
   updated.
6. **(a)** Yes, asked before saving, **with no preselected answer**: a required choice shown only
   when the item is Ordered and the change is an increase (§10). **(b)** Bell: managers get "N
   low-stock reports" and "N orders overdue"; employees get no restock line; Home shares the
   dashboard's counts; reporters' own updates wait for Phase 9 (§12).
7. Every member sees the dashboard's Restock cards: yes.
8. Orders: a group only for two or more, no order number: yes.
9. Arrival date: today to 365 days ahead, optional time, overdue from the end of the day or the
   time: yes.
10. Whole days are 24-hour periods: yes.
11. Receiving: more than ordered allowed; quantity 0 only to close an order that has received
    something: yes.
12. Notes: one line, ≤ 200, never copied; Don't order requires one, a cancel doesn't; a report
    can't be edited (withdraw and report again): yes.
13. Suggested quantity prefilled with `reorderTarget − quantity`: yes.
14. Lists: Reported, On order and Closed for every member; no "My reports": yes.
15. **No overdue job in this phase.** `notifyOverdueOrders`, the collection-group index and
    `jobState` are removed; `order.overdue` stays a reserved event type for Phase 9. Indexes 49 → 52.
16. A delivery after someone else completed the order is refused, and the sheet offers an ordinary
    Add stock: yes.
17. Multi-select Mark as ordered is all or nothing: yes.
18. A manager may mark an unreported item ordered (one call): yes, in slices 2 and 4.
19. Supplier optional, prefilled from the item; kept by name if archived later: yes.

**The owner's fixes to the note (all applied above):**
- history IDs zero-padded (`0007_ordered`), so ID order is write order (§3.2);
- at most 20 deliveries per order (the 20th completes or closes it) and 10 arrival-date changes,
  with their refusals and tests, and the real history bound, 52 (§3.1, §3.2, §9);
- delivery movements aren't correctable in Phase 6: no Correct button, and `correctMovement`
  refuses them with "Deliveries can't be corrected; use Update to fix the quantity." (§9, §11);
- both note fields show "Everyone in the company can read this." (§11);
- rate-limit entries for the seven callables, and the seed-config step (dry run, then apply) in the
  rollout and the runbook (§9, §15);
- the follow-up setting's label and helper text (§7, slice 3).

## 17. Slice plan

Each slice is one commit and gets the full process: tests run; mutation checks; a clean-clone
CI-equivalent run; a report with the rollout steps (and, for the web slices, by-hand phone checks
and screenshots at 390 and 1280 px in light and dark).

| Slice | What | Estimate |
|---|---|---|
| **1. Server foundations (built)** | Shared: schemas (request, history, order, procurement, inputs), the status machine, `followUpAvailability`, `overdueFrom` and the arrival range, the event and audit types, the registry, the seven rate-limit keys. Rules, the 3 indexes and the exemptions. Callables `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest` (pending), `rejectPurchaseRequest`; the archive split; `updateItem` keeping `procurement`; error details. Batteries, the shared throttle, races (10 reports, follow-ups, archive against report, withdraw against Don't order). `cloud-check-restock` (9 check lines). | **3 days** |
| **2. Ordering and receiving on the server (built)** | `markOrdered` (one or many, orders, the item-without-report case), `updateExpectedArrival` (≤ 10), `receiveItem` (delivery movement, usage, partial/complete, ≤ 20, `expectedQuantity`, the low-stock event), cancelling an order; `correctMovement` refusing deliveries. Concurrency: parallel receives, receive versus adjust, double mark-ordered, archive races with orders; the integrity and usage suites with deliveries mixed in. | **3 days** |
| **3. Report screens (built, D-126)** | The Report sheet from the item page, the row "⋯" menu and the dashboard list; badges on rows, the item page and the dashboard list; the restock card (Reported state, Follow up with "available from", Withdraw); the low-stock rows' restock chips (no dashboard Restock section, owner); the managers' bell lines; the archive confirmation; read-only wording; the follow-up setting's label and helper; E2E for reporting and follow-up. | **3 days** |
| **4. Manager and receiving screens (built, D-128)** | Items → Restock (three tabs, select mode, Mark as ordered sheet, Don't order, Change arrival date, Cancel order); Receive delivery; the Update dialog's required "Is this the order arriving?"; no Correct button on deliveries; Activity wording; E2E journey 4 end to end (report → follow up → order → partial → complete) at 390 and 1280 px. | **4 days** |

About **13 working days** in all, including the review rounds the earlier slices needed.

### 17.1 Slice 2 as built

- **`markOrdered`** takes `target`: `{ kind: 'requests', lines: [{ purchaseRequestId, orderedQuantity? }] }`
  (1–50) or `{ kind: 'item', itemId, orderedQuantity? }` (an item nobody reported: its request is
  created already ordered, history `0001_ordered`, no `request.created` event), with
  `expectedArrivalDate`, `expectedArrivalTime?` and `supplierId?`. All or nothing. A retry finds the
  first request's history entry (or the derived request) and returns the first result.
- **`updateExpectedArrival`:** the same date and time again writes nothing (`changed: false`) and
  doesn't count towards the 10.
- **`receiveItem`:** the delivery's movement ID is a manual change's (`mv_…` from the submission);
  `expectedQuantity` uses the existing `QUANTITY_CHANGED`; a close at 0 writes no movement and only
  the item's `procurement`; the event is keyed by the request's version, since a close at 0 has no
  movement.
- **Cancelling an order:** managers only (the reporter too is refused); the deliveries so far stay
  in stock; the audit entry says `order: true` and what had arrived.
- **`correctMovement`:** a delivery is `DELIVERY_NOT_CORRECTABLE` (a new code, so slice 4's History
  can say "Deliveries can't be corrected; use Update to fix the quantity.").

## 18. Tests and cloud-check lines

**Shared (pure, table-tested; built):** every (status, action) pair; `followUpAvailability` for each
reason at the exact boundaries; `overdueFromMs` across time zones and daylight-saving changes;
`zonedWallTime`; the date range; the schemas (limits as literals, unknown keys refused, the
pairings in §3.1); the index file.

**Rules (built):** the matrix for the three paths; collection-group reads denied; each app query
allowed for members and refused to outsiders, removed members and the other company.

**Emulator, per callable:**
- the standard battery: auth, membership, role, read-only, deactivated, tenant isolation, unknown
  keys, retry;
- the feature tests: every refusal with nothing written; `updatedAt` and `version` untouched for
  procurement writes; the events and audit (no notes); the archive split; the rate limits (a retry
  and a refusal count nothing; a missing key fails closed);
- slice 2: the movement's source, usage and ID; the 20-delivery and 10-change caps; deliveries not
  correctable.

**Concurrency (§8):** 10 parallel reports, parallel follow-ups, archive against report, withdraw
against Don't order (slice 1); parallel receives and completes, receive versus adjust, overlapping
`markOrdered` (slice 2).

**Components and accessibility (slices 3, 4):** every sheet, card, badge and tab, including
read-only, loading, empty and error states; axe clean in light and dark.

**E2E (slices 3, 4):** journey 4 end to end for both roles; the dashboard's Restock cards; the
managers' bell.

**Cloud check, `cloud-check-restock`** (each line a verdict naming no IDs, emails or notes; run
against `pilotbin-dev` by the owner only). The full list, by slice:

1. a member reports (slice 1);
2. a second report is refused and names the first (slice 1);
3. a follow-up too soon is refused with its time (slice 1);
4. **a non-reporter's follow-up is allowed and counts in the same limit** (slice 1);
5. an employee's `markOrdered` is refused (slice 2);
6. a manager orders with a date, and the item shows Ordered with `overdueFrom` (slice 2);
7. the item's `updatedAt` and version are unchanged by the procurement writes (slice 1: report and
   follow-up; slice 2: ordering);
8. a partial receive: movement `delivery`, the quantity and `receivedSoFar` (slice 2);
9. a complete receive: `received`, procurement cleared (slice 2);
10. a second complete is refused (slice 2);
11. Don't order needs a reason (slice 1);
12. **archiving cancels a pending report; an item on order is refused with `ITEM_ON_ORDER`** (slice
    1: the pending half; slice 2: the order half);
13. the tab queries and the overdue count run on their indexes (slice 1);
14. the history entries are in order and hold no notes (slice 1).

Slice 1's check prints nine check lines (1–4, 7, 11, the pending half of 12, 13 and 14) between the setup and the cleanup (runbook §43).
