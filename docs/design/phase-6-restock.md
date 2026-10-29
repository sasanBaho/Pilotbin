# Phase 6, low-stock reports, ordering and receiving: design note (for review)

Status: **draft for the owner's review, 2026-10-29.** No code yet. Nothing here is decided until the
questions in §16 are answered; the recommended answers are marked.
Sources: PRODUCT_SPEC FR-LOW-01..04, FR-PUR-01..08, US-LOW-01..04, US-PUR-01..04; IMPLEMENTATION_PLAN
Phase 6; ARCHITECTURE §6.4 and §12; DATABASE_SCHEMA §3.10, §3.12, §3.13, §5, §7; D-026, D-027, D-028,
D-070, D-093, D-109, D-111, D-116–D-121; the owner's additions of 2026-10-29.

## 1. What the owner asked for, and what it means

- **Report low stock** from three places, for every member: the item page, each item row's "⋯"
  menu on Items, and the dashboard's low-stock list.
- **The same three places** offer a Follow-up and the "warn a manager" action. This note reads
  "warn a manager about a low item" as **reporting it**: a report is the warning, and managers
  see it at once (§9, §11). If a second kind of warning is meant, see question 2.
- **The dashboard gets the three cards left out of Phase 5:** pending reports, Ordered and Overdue.
  The bell gets them as sources, and a manager's bell counts pending reports.
- **No muting** of reminders or follow-ups in this phase.
- **Names that never clash with "Ask to confirm"** (D-093). Proposed in §2.

## 2. Names: two families that never share a word

Today the confirm feature uses "Ask to confirm", "Please confirm quantity", "Confirm", "Items to
confirm", "Inventory check requests" (the dashboard heading) and **"Requests"** (the Activity tab).
"Request" is the word Phase 6's data model uses too (`purchaseRequests`), so the UI must split them.

**Proposed rule (question 1):** purchasing never says *request*, *confirm* or *check*. Confirming
never says *report*, *order*, *low* or *restock*.

| | Confirming (D-093, existing) | Restocking (Phase 6, new) |
|---|---|---|
| Family word | **Count check** | **Restock** |
| Start it | Ask to confirm (unchanged) | **Report low stock** |
| What it is called | a count check | a **low-stock report**; once ordered, an **order** |
| Item badge | "Please confirm quantity" notice (unchanged) | **Reported** · **Ordered · arrives Thu 5 Nov** · **Overdue · was due Tue 3 Nov** |
| Nudge | — | **Follow up** |
| Manager actions | Cancel (unchanged) | **Mark as ordered**, **Don't order** (reject), **Change arrival date**, **Cancel order** |
| Member actions | Confirm (unchanged) | **Receive delivery**, **Withdraw report** (own, while reported) |
| The list | Activity tab **"Count checks"** (renamed from "Requests") | **Items → Restock** (§11), tabs **Reported**, **On order**, **Closed** |
| Dashboard section | **"Count checks"** (renamed from "Inventory check requests"); its cards "Items to confirm", **"Open count checks"** (from "Open requests") | **"Restock"**: **Reported**, **On order**, **Overdue** |
| Bell lines | "N items to confirm" (unchanged); "N open count checks" and "N count checks with new answers" (from "N open requests", "N requests with new answers") | "N low-stock reports", "N orders overdue" (§12) |

The renames on the confirm side are wording only (labels, headings, the bell's lines, E2E names).
The `?view=requests` URL stays, so old links still work.

## 3. Data model

All under `companies/{cid}/`. Strict Zod schemas in `packages/shared` (unknown keys refused), and a
registry entry for each collection (members read, no client writes).

### 3.1 `purchaseRequests/{requestId}`: the report and, once ordered, the order line

The ID is derived from the reporter's submission, `pr_{hash(companyId|uid|requestId)}`, so a retried
report returns the one it made (like D-109's send).

| Field | Type and limits | Set by |
|---|---|---|
| `itemId` | auto ID | report |
| `itemName`, `unit`, `precision` | snapshots at report time (name ≤ 120, the unit label, 0–3) | report |
| `status` | `pending` · `ordered` · `received` · `rejected` · `cancelled` | every transition |
| `requestedBy`, `requestedByName`, `createdAt` | uid, name snapshot (≤ 80), server time | report |
| `suggestedQuantity?` | > 0, fits `precision`, ≤ 1e9 | report |
| `note?` | the reporter's note: plain single-line text, 1–200 characters (D-086's rules). Only here: never in audit entries, Activity, events or logs | report |
| `followUpCount` | 0–20 (`settings.followUp.maxPerRequest` is at most 20) | report (0), follow-up |
| `lastFollowUpAt?`, `lastFollowUpBy?` | Timestamp, uid | follow-up |
| `orderedBy?`, `orderedByName?`, `orderedAt?` | | mark ordered |
| `orderedQuantity?` | > 0, fits `precision`, ≤ 1e9 | mark ordered |
| `supplierId?`, `supplierName?` | an active supplier of this company; name snapshot | mark ordered |
| `orderId?` | the group, when two or more were ordered together (§3.3) | mark ordered |
| `expectedArrivalDate?` | `YYYY-MM-DD`, in the company's time zone | mark ordered, change date |
| `expectedArrivalTime?` | `HH:MM`, 24-hour, optional | mark ordered, change date |
| `overdueFrom?` | Timestamp: the end of that day in the company's time zone, or that time (§6) | mark ordered, change date |
| `receivedQuantity` | ≥ 0, running total (0 until a delivery) | receive |
| `lastReceivedAt?`, `lastReceivedBy?`, `lastReceivedByName?` | | receive |
| `closedAt?`, `closedBy?`, `closedByName?` | when it left `pending`/`ordered`: received, rejected or cancelled | close |
| `closeReason?` | `received` · `rejected` · `withdrawn` · `cancelled` · `item_archived` | close |
| `decisionNote?` | the manager's reason for Don't order (required) or Cancel order (optional): plain single-line text, 1–200; on the request only | reject, cancel |
| `updatedAt`, `version` | every write (`version` + 1) | every transition |

Changes from DATABASE_SCHEMA §3.12:
- The estimate is stored as the **date and time the person typed**, plus the instant it becomes
  overdue, instead of one `expectedArrivalAt` timestamp and a "has time" flag. A date has no
  instant until a time zone is applied; storing what was typed keeps "arrives Thu 5 Nov" exact.
- `completedAt`/`decidedAt` become one `closedAt` with a `closeReason`.
- The note is 200 characters on one line (D-086), not 500.

**The pending-report and open-order limits.** One open request per item (§8.1). No company-wide cap:
items are already capped by the plan, so open requests are too.

### 3.2 `purchaseRequests/{requestId}/history/{entryId}`: append-only

`{ type, actorUid?, actorName?, at, quantity?, expectedArrivalDate?, expectedArrivalTime?, fromStatus?, toStatus? }`

- `type`: `reported`, `follow_up`, `ordered`, `arrival_changed`, `received_partial`,
  `received_complete`, `rejected`, `withdrawn`, `cancelled`, `item_archived`.
- **No notes in history.** The report's note and the decision note stay on the request.
- **Deterministic IDs:** `{n}_{type}`, where `n` is the request's `version` after the write. A
  retried transaction writes the same ID, and the entries sort in order by ID.
- `actorUid` is absent only on `item_archived` when a system job did it (never today: archiving is
  a manager's action).
- At most about 30 per request (one report, at most 20 follow-ups, a handful of changes), so a
  request's history is one read of ≤ 30 documents.

### 3.3 `purchaseOrders/{orderId}`: a group, only when several were ordered together

`{ requestIds (2–50), itemCount, supplierId?, supplierName?, expectedArrivalDate, expectedArrivalTime?, orderedBy, orderedByName, orderedAt, createdAt }`

- Written once, by `markOrdered`, and never updated. Each request keeps its own estimate and status
  (FR-PUR-03: "estimates remain editable per request"), so the group needs no status.
- **No order number** (question 8). DATABASE_SCHEMA §3.13 takes one from `meta/counters`, a
  per-company hot document; the guide (rule 17) asks to avoid that. The UI says "Ordered with 4
  other items on Thu 29 Oct" instead.

### 3.4 The item's `procurement` field

The existing field stays, with one rename and one addition:

```ts
procurement: {
  state: 'none' | 'reported' | 'ordered',
  requestId?,            // present unless 'none'
  reportedAt?,
  orderedAt?,
  expectedArrivalDate?, expectedArrivalTime?,   // replace expectedArrivalAt / expectedArrivalHasTime
  overdueFrom?,          // new: the list, the item page and the dashboard list compare it with now
  receivedSoFar?,        // > 0 after a partial delivery
}
```

- Every member already reads items, so the list, the item page and the dashboard show Reported,
  Ordered with the date, and Overdue **with no extra read**.
- **No migration:** every item written so far has `{ state: 'none' }`.

### 3.5 The movement

A delivery is an ordinary immutable movement:
- `source: { type: 'delivery', refId: requestId }`;
- `usage.received` is the quantity (D-101);
- the ID is `mv_{hash(companyId|uid|requestId)}`, as for manual changes;
- an optional `note` (D-086).

No new movement fields.

## 4. `updatedAt` and `version` on the item

**D-109's rule, extended:** sending or cancelling a count check sets only `pendingConfirm` and
`confirmRequestId`, and never changes `updatedAt` or `version`. Its reasons apply here unchanged:
- an open edit form (`expectedVersion`) must not conflict because someone reported the item;
- "Recently updated" must not reorder;
- the integrity job's changed set must not grow.

**Proposed rule (question 4):**
- **Procurement-only writes never touch `updatedAt`, `updatedBy` or `version`.** That covers report,
  withdraw, reject, mark ordered, change date, cancel order, and closing on archive. They write only
  `procurement`.
- **A delivery is a stock change.** It writes `quantity`, `lowStock`, `lastMovementAt`, `updatedAt`
  and `updatedBy`, never `version`, exactly as `adjustStock` does. It also writes `procurement` in
  the same transaction.
- **A follow-up doesn't write the item at all.**
- **`updateItem` keeps `procurement`.** It already keeps fields it doesn't own; a test pins it, as
  for `pendingConfirm`.
- **Duplicate never copies it.** The form builds a new item with `{ state: 'none' }`; a test pins it.

## 5. Status machine and who may do what

```text
                 reportLowStock (any member)
                          │
                          ▼
   ┌──────────────── pending ────────────────┐
   │ sendFollowUp (§7) stays pending         │
   │                                         │
   │ markOrdered (manager)          rejectPurchaseRequest (manager, note)  → rejected
   ▼                                withdraw: cancelPurchaseRequest       → cancelled
 ordered ── updateExpectedArrival (manager) ── stays ordered
   │     ── receiveItem partial (any member) ── stays ordered
   │     ── receiveItem complete (any member) → received
   └──── cancelPurchaseRequest (manager, optional note) → cancelled
 archiveItem (manager) on an item with an open request → cancelled (closeReason item_archived)
```

| Transition | Employee | Manager | Notes |
|---|:--:|:--:|---|
| report (none → pending) | ✅ | ✅ | the item must be active and have no open request |
| follow up (pending) | the reporter only (question 2) | the reporter only | throttled (§7) |
| withdraw (pending → cancelled) | own report | any | `closeReason: withdrawn` (own) or `cancelled` |
| mark ordered (pending → ordered) | ❌ | ✅ | one or many; arrival date required |
| change arrival date (ordered) | ❌ | ✅ | |
| receive, partial or complete (ordered) | ✅ | ✅ | not on a pending report (§10) |
| reject: Don't order (pending → rejected) | ❌ | ✅ | note required |
| cancel order (ordered → cancelled) | ❌ | ✅ | optional note |
| archive the item | ❌ | ✅ | closes its open request (question 5) |

**Every other transition is refused** with `REQUEST_NOT_PENDING` or `REQUEST_NOT_ORDERED`. A closed
request is final, and the item can be reported again at once. The machine is a pure, table-tested
function in `packages/shared` (`nextRequestStatus(status, action)`), used by every callable.

## 6. Arrival date and the overdue rule

- **The estimate is a date, with an optional time,** in the company's time zone. The date must be
  from today (in the company's zone) up to 365 days ahead. The time is `HH:MM` (question 9).
- **`overdueFrom`** is computed once, when the date is set or changed:
  - with a time: that time on that date, in the company's zone;
  - without one: midnight at the **end** of that date, so "arrives Thu 5 Nov" is overdue from Fri 6
    Nov 00:00.
- **Overdue is derived at read time:** `status == 'ordered'` and `overdueFrom <= now`. Nothing writes
  "overdue"; the item badge and the lists compare `overdueFrom` with the device's clock.
- **A later change of the company's time zone** doesn't move estimates already set. They keep the
  instant computed when they were typed, and the date shown is the stored one. (The zone changes
  rarely; recomputing would mean rewriting every open order.)
- **The dashboard counts it in one aggregation:** `count()` of `purchaseRequests` where
  `status == 'ordered'` and `overdueFrom <= now`, on a composite index `(status ↑, overdueFrom ↑)`.
  That's 1 read per 1,000 overdue orders. The same index orders the On order tab (soonest first).
- **Managers' one notification per overdue order (FR-PUR-05):** a scheduled job, `notifyOverdueOrders`,
  runs every 15 minutes. It runs one **collection-group** query, `status == 'ordered'` and
  `overdueFrom` in (the last run, now], and writes one event per hit:
  - the event ID is `order_overdue_{requestId}_{overdueFromMs}`, so a rerun or overlap writes nothing
    twice, and a changed date that passes again gives one new event;
  - the last run time is kept in a server-only document, `jobState/notifyOverdueOrders`.
  
  The job writes events only; Phase 9 turns them into notifications (question 15).

## 7. Follow-up throttle

The settings already exist: `settings.followUp` holds `minDaysBeforeFirst`, `minDaysBetween` and
`maxPerRequest`, in whole days 1–30 and 0–20 per request (D-070). Settings already edits them. The
callable reads them **inside the transaction**, so a change applies to every pending report at its
next follow-up.

A pure, table-tested rule in `packages/shared`:

```ts
followUpAvailability(request, settings, nowMs):
  | { ok: true }
  | { ok: false, reason: 'not_pending' | 'not_reporter' | 'none_allowed' | 'limit_reached', }
  | { ok: false, reason: 'too_soon', availableAtMs }
```

- **"Whole days" means whole 24-hour periods** from the report, or from the last follow-up (question
  10). So 1 day after a report made at 14:05 means 14:05 the next day. That's simpler and
  zone-proof; calendar days would let a report at 23:59 be followed up at 00:00.
- `maxPerRequest: 0` means no follow-ups. The button is hidden, with "Follow-ups are turned off for
  this company" in the item's restock card.
- **The UI shows when it becomes available:** "Follow up (from Thu 30 Oct, 14:05)", disabled until
  then, using the same function. The server is the authority.
- **A follow-up** writes the request (`followUpCount + 1`, `lastFollowUpAt`, `lastFollowUpBy`), a
  history entry, an audit entry and the event `request_follow_up_{requestId}_{n}`, all in one
  transaction. A retried call carries the same `requestId`, finds its history entry and returns it.
- **No muting** in this phase (owner).

## 8. Concurrency

Every callable is one transaction that reads the item and the request (and any guard) before it
writes.

### 8.1 One open report per item

**Recommended (question 3): the item's own `procurement.requestId` is the guard,** without a separate
`uniq/openreq_{itemId}` document.
- Every request transaction reads the item and writes its `procurement`, so two reports for one
  item conflict on the item document. Firestore re-runs the loser, which then sees `reported` and is
  refused with `REQUEST_ALREADY_OPEN`, naming the open request.
- The guard document would duplicate this, add a write to every open and close, and could drift.
- The AI guide rule 15c and DATABASE_SCHEMA §3.12 name the guard; both would be amended.
- **Test:** 10 parallel reports for one item give exactly one request and nine refusals that each
  name it.

### 8.2 Parallel receives

Each receive reads the item and the request.
- **Deliveries never conflict:** they add quantities, each with its own `requestId`, so both apply
  in turn and `receivedQuantity` and the item's quantity both end as the sum.
- **Two "complete"s:** the second finds `received` and is refused with `REQUEST_NOT_ORDERED`. The
  dialog then offers to save the quantity as an ordinary Add stock instead (question 16), so a real
  delivery is never lost.
- **Test:** 5 parallel partial receives, then 2 parallel completes. Expected: the quantity, the
  movements and `receivedQuantity` exact, one `received_complete` entry, one refusal.

### 8.3 Receive versus adjust

Both change the same item document, so Firestore serialises them. Neither reads a quantity the user
typed as an absolute, except a `set` Update with `expectedQuantity` (D-087), whose conflict check
already sees the delivery.
- **Test:** a receive and an Update in parallel. Both apply, the movement chain is unbroken, and
  the integrity job finds no drift.

### 8.4 Double mark-ordered

Two managers order the same reports:
- the second finds `ordered` and is refused, all or nothing (question 17);
- a retry of the same call (same `requestId`) returns the first result;
- a request in a multi-select that is no longer pending (withdrawn, ordered by someone else)
  refuses the whole call, naming the items, and nothing is written. The queue re-reads.

**Test:** two parallel `markOrdered` calls over overlapping selections. Expected: one succeeds, the
other writes nothing, and no request belongs to two orders.

### 8.5 Reporting or ordering against archiving

Archiving closes the open request in its own transaction. A report racing it is refused with
`ITEM_ARCHIVED`, and an order racing it with `REQUEST_NOT_PENDING`.

## 9. Callables

All are **class `write`**:
- a **read-only** company (trial ended, subscription ended) refuses them with `ENTITLEMENT_READ_ONLY`;
- so does a **deactivated** one (D-120: deactivated resolves to read-only);
- a blocked one is refused too.

None is `lifecycle` or `account`. The UI shows the actions off, with why, through
`readOnlyText(reason, 'restock')`, a new effect worded like the others ("This company is deactivated,
so restocking is turned off.").

| Callable | Capability (role) | Input (strict) | Writes |
|---|---|---|---|
| `reportLowStock` | `report_low_stock` (any) | `companyId, itemId, requestId, suggestedQuantity?, note?` | request, history, item `procurement`, audit, event `request.created` |
| `sendFollowUp` | `send_follow_up` (any; the service checks the reporter, §7) | `companyId, purchaseRequestId, requestId` | request, history, audit, event `request.follow_up` |
| `cancelPurchaseRequest` | `cancel_own_request` (any; own and pending, or a manager) | `companyId, purchaseRequestId, requestId, note?` (managers only) | request, history, item `procurement`, audit, event `request.cancelled` |
| `rejectPurchaseRequest` | `manage_purchasing` | `companyId, purchaseRequestId, requestId, note` | request, history, item, audit, event `request.rejected` |
| `markOrdered` | `manage_purchasing` | `companyId, purchaseRequestIds (1–50, distinct), requestId, expectedArrivalDate, expectedArrivalTime?, supplierId?, orderedQuantities?` (per request) | each request, history and item; the order when ≥ 2; audit (one entry); one event per request `request.ordered` |
| `updateExpectedArrival` | `manage_purchasing` | `companyId, purchaseRequestId, requestId, expectedArrivalDate, expectedArrivalTime?` | request, history, item, audit, event `request.eta_changed` |
| `receiveItem` | `receive_items` (any) | `companyId, purchaseRequestId, requestId, quantity (≥ 0), complete, expectedQuantity?, note?` | movement (delivery), item quantity and `procurement`, request, history, audit, event `request.received`; the low-stock event if it crosses (FR-LOW-04) |

- **IDs:** every input ID is loaded from the same company path (rule 3). The supplier must be
  active.
- **Refusals** are by stable code: `REQUEST_ALREADY_OPEN` (with the open request's ID),
  `REQUEST_NOT_PENDING`, `REQUEST_NOT_ORDERED`, `FOLLOW_UP_TOO_SOON` (with `availableAtMs`),
  `FOLLOW_UP_LIMIT_REACHED`, `FOLLOW_UPS_OFF`, `NOT_REPORTER`, `ITEM_ARCHIVED`,
  `ARRIVAL_DATE_INVALID`, `SUPPLIER_NOT_FOUND`, `STOCK_CONFLICT` (receive with `expectedQuantity`),
  `NEGATIVE_STOCK_NOT_ALLOWED` (never for a delivery; it only adds).
- **Quantity 0** is allowed only with `complete: true` on an order that has already received
  something. That's "the rest isn't coming; close it" (question 11).
- **`archiveItem` gains the close:** an open request on the item becomes `cancelled`
  (`closeReason: item_archived`), with history, an audit line and an event, in the same transaction.
  Restore doesn't reopen it (question 5).
- **The manifest** gets the seven new entries, and the entitlement-contract and tenant-isolation
  suites cover them.

## 10. Receiving, and "Mark order as received?"

**Receive delivery** appears on an item that is **Ordered**, on the item page's restock card and in
the On order tab, for every member. It opens a sheet with:
- Quantity received, prefilled with what's left (`orderedQuantity − receivedQuantity`, when an
  ordered quantity was given; else empty), at the item's precision;
- **"Is the order complete?"**: Yes, everything has arrived (the default when the quantity reaches
  the ordered amount) / No, more is coming;
- an optional note (D-086).

Saving calls `receiveItem`.
- **Complete:** the request becomes `received`, the item's `procurement` is cleared, and the badge
  goes.
- **Partial:** it stays `ordered`, and the badge reads "Ordered · 6 of 10 box received · arrives Thu
  5 Nov".

**"Mark order as received?" in the Update dialog (FR-PUR-04; question 6).** Recommended: decide
**before** saving, so a delivery is never counted twice.
- When the item is Ordered and the person enters an increase (Add stock, or a counted quantity
  above the current one), the dialog shows one more line: "Is this the order arriving? ○ No, an
  ordinary change ● Yes, record it as the delivery". The second choice reveals "Is the order
  complete?".
- With Yes, the save goes through `receiveItem` with the increase (and `expectedQuantity` for a
  counted value), so the movement is a `delivery` tied to the order.
- With No, it is an ordinary `adjustStock`.
- Asking after the save would either add the quantity again or need a "close without stock"
  action that leaves the movement mislabelled as manual.

**Count checks and deliveries:** a delivery never answers a count check (D-093). If the item is in
an open count check, the dialog says so, and Yes saves a delivery that leaves the check waiting.

**Receiving a pending report** (not yet ordered) isn't possible. An ordinary Add stock works as
always, and the restock card then suggests "Stock went up. Withdraw your report?" (to the reporter
or a manager).

## 11. Screens (slices 3 and 4)

**Report low stock** opens one sheet from three places, each passing the item:
- the item page's restock card;
- the item row's "⋯" menu (every member; today it holds Ask to confirm, Duplicate and Delete item);
- the dashboard's low-stock list (a "⋯" beside Update, holding Report low stock and Follow up).

The sheet asks for a suggested quantity (prefilled with `reorderTarget − quantity` when a reorder
level is set) and a note (200, with a counter), then Report. When a report is already open, the
same places show its state instead, with Follow up for the reporter.

**The item page's restock card** sits under the stock card. Its states:
- none: "Report low stock" (on any active item, not only low ones; FR-LOW-02);
- Reported: who, when, the note, Follow up / Withdraw;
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

Reached from the dashboard's Restock cards, the bell, every badge, and a link on the Items page
header ("Restock").

**Dashboard: a new "Restock" section.** Three cards in the same compact row as Stock (D-124):
- **Reported** (pending reports);
- **On order**;
- **Overdue** ("Overdue · was due …" for the oldest is not shown; the count is enough).

Every member sees them (question 7), and each links to its tab.

**Activity** gets one line per audit entry (§14). Notes are never shown there.

## 12. The bell (question 6b)

Recommended sources:
- **Managers:** "N low-stock reports" (pending; `count()`, 1 read) and "N orders overdue" (the
  overdue count, 1 read). Both link to Items → Restock.
- **Every member:** "N orders overdue" too, since anyone can receive. Ordered isn't a bell source:
  it isn't news, and it would sit in the bell for days.
- **Cost on pages other than Home:** employees +1, managers +2 (`BELL_QUERIES` 3 and 6). On Home the
  dashboard's own counts are shared (+0).
- **Not proposed:** a reporter's "your report was ordered/rejected" line. That's the Phase 9 event
  `request.ordered` / `request.rejected` to the reporter. A device seen-mark like D-121 would need
  another index (`requestedBy, updatedAt`) for a stop-gap.

## 13. Events for Phase 9

All in the transaction that causes them, with deterministic IDs. The payloads are scalars only:
`requestId`, `itemId`, `itemName`, quantities, dates. Never a note.

| Type (new in `EVENT_TYPES`) | ID | For (Phase 9) |
|---|---|---|
| `request.created` | `request_created_{rid}` | managers |
| `request.follow_up` | `request_follow_up_{rid}_{n}` | managers |
| `request.ordered` | `request_ordered_{rid}` | the reporter |
| `request.eta_changed` | `request_eta_{rid}_{version}` | the reporter |
| `request.received` | `request_received_{rid}_{movementId}` (partial and complete; payload says which) | the reporter |
| `request.rejected` | `request_rejected_{rid}` | the reporter |
| `request.cancelled` | `request_cancelled_{rid}` | the reporter, unless they withdrew it |
| `order.overdue` | `order_overdue_{rid}_{overdueFromMs}` (the job, §6) | managers |

The existing `item.low_stock` is unchanged. FR-LOW-04 holds: a report never comes from automatic
detection.

## 14. Audit entries

`targetType: 'purchase_request'`, `targetId: requestId`. The metadata holds the item ID, the item
name (snapshot), quantities, dates and the supplier name. **Never a note** (D-086). The summary is in
words, and the actions are:

- `purchase_request.reported`;
- `purchase_request.follow_up` (n of max);
- `purchase_request.withdrawn`;
- `purchase_request.rejected` (the metadata says a reason was given, never the reason);
- `purchase_request.ordered`: **one entry per call**, listing up to 50 items by name in the
  metadata, capped like D-111's names at 500 characters with "+N";
- `purchase_request.arrival_changed` (from → to);
- `purchase_request.received` (quantity, partial or complete);
- `purchase_request.cancelled` (by a manager, or `item_archived`).

Activity's wording gets a line for each, for example "ordered 5 items, arriving Thu 5 Nov" and
"received 6 box of “Cyan ink” (order complete)".

## 15. Rules, indexes, deploy order, read cost

**Rules:**
- `purchaseRequests/{id}`, `…/history/{id}` and `purchaseOrders/{id}`: **read by any active member**
  (`activeMember(cid)`, the existing helper), **no client writes**;
- `jobState/*` (top-level, server-only): denied to all clients;
- the default deny covers everything else.

The rules tests cover the read and write matrix for every actor in two companies, collection-group
reads denied, and the app's queries.

**Indexes:** 4 new composite indexes, 49 → 53.

| Scope | Fields | For |
|---|---|---|
| `purchaseRequests` | `status ↑, createdAt ↓` | Reported tab; Closed tab uses `status in [...]` with it |
| `purchaseRequests` | `status ↑, overdueFrom ↑` | On order tab (soonest first); the Overdue count |
| `purchaseRequests` | `status ↑, closedAt ↓` | Closed tab, newest closed first |
| `purchaseRequests` **(collection group)** | `status ↑, overdueFrom ↑` | the overdue job, across companies (server only) |

Not added:
- DATABASE_SCHEMA §5's `items (status, procurement.state, procurement.expectedArrivalAt)`: no
  Items filter for Ordered is proposed, and the counts come from requests;
- `requestedBy, createdAt` ("my reports");
- `itemId, createdAt` (an item's past reports): the item's History shows deliveries, and the audit
  shows the rest.

Single-field exemptions: `note` and `decisionNote` on `purchaseRequests` (never queried; saves
index writes).

**Deploy order:**
1. Rules and indexes (slice 1). Wait until the indexes are built; runbook check.
2. Functions (slices 1 and 2).
3. Web (slices 3 and 4).

Each slice's rollout has a runbook section and cloud-check lines (§17).

**Read cost (rows for DATABASE_SCHEMA §7, to add on approval):**

| Screen / part | Reads | Notes |
|---|---|---|
| Dashboard, Restock cards (every member) | 3 `count()`s: `status=='pending'`; `status=='ordered'`; `status=='ordered' && overdueFrom<=now` | ~1 read each per 1,000; Home: employee 7 → 10 queries, manager 8 → 11 |
| The bell, other pages | managers: pending `count()` + overdue `count()`; employees: overdue `count()` | +2 / +1 per page; Home +0 (shared); `BELL_QUERIES` 3 and 6 |
| Items list, badges | 0 | from the item documents |
| Item page, restock card | the open request 1, only when `procurement.requestId` is set | its history when opened: ≤ 30 |
| Items → Restock, Reported | 25 a page | Load more 25 |
| Items → Restock, On order | 25 a page | soonest first |
| Items → Restock, Closed | 25 a page | |
| Report sheet / Mark as ordered sheet / Receive sheet | 0 (the names copy is shared with Items) | |
| `reportLowStock` (server) | *est.* 4: entitlement 2, the item, the request (retry check) | |
| `sendFollowUp` (server) | *est.* 4: entitlement 2, the request, the company settings (in the transaction) | |
| `markOrdered` (server) | *est.* 2 + 2 per request (the request and its item), + the supplier | 50 requests: ≤ 103 |
| `receiveItem` (server) | *est.* 5: entitlement 2, the item, the request, the movement (retry check) | |
| `notifyOverdueOrders` (job, every 15 min) | 1 collection-group query: N hits in the window (usually 0, at least 1 read) + the job state 1 | ~2 reads per run, 192 a day |

## 16. Questions, with recommended answers

1. **Names.** Purchasing as "Restock" (low-stock report, order, Follow up, Receive delivery, Mark as
   ordered, Don't order), and the confirm side renamed to "Count checks" in the dashboard heading,
   the Activity tab and the bell. Purchasing never says request/confirm/check; confirming never says
   report/order/low/restock. **Recommended: yes, as in §2.**
2. **Who may follow up.** The spec (FR-LOW-03, D-028) says the reporter only. But one open report
   per item means a second person who sees the item low can neither report nor follow up.
   **Recommended: keep reporter-only** (it protects managers from many voices), and show everyone
   else "Reported by Sam, Tue 27 Oct" so they know it's in hand. If "warn a manager" means something
   beyond reporting, tell me what.
3. **Drop the `uniq/openreq_{itemId}` guard** and use the item's `procurement.requestId` (§8.1),
   amending AI guide rule 15c and DATABASE_SCHEMA §3.12. **Recommended: yes.**
4. **Procurement writes never touch the item's `updatedAt` or `version`; deliveries update
   `updatedAt` as stock changes do** (§4, D-109's rule). **Recommended: yes.**
5. **Archiving an item with an open report or order** closes it as cancelled (`item_archived`);
   restoring doesn't reopen it. The alternative is to refuse archiving while one is open.
   **Recommended: close it**, and the archive confirmation says so ("Its open order is cancelled").
6. **(a) "Mark order as received?"** is asked in the Update dialog **before** saving, so the save
   becomes the delivery (§10). **Recommended: yes.** **(b) Bell sources:** pending reports for
   managers, overdue orders for everyone, no Ordered line. **Recommended: yes, as in §12.**
7. **Who sees the dashboard's Restock cards:** every member (transparency, D-026). **Recommended:
   yes.**
8. **Orders:** a group record only when two or more are ordered together, with **no order number**
   (no hot counter). **Recommended: yes.**
9. **Arrival date:** from today to 365 days ahead, an optional time; overdue from the end of the
   day, or from the time. **Recommended: yes.**
10. **"Whole days"** for follow-ups are 24-hour periods from the report or the last follow-up.
    **Recommended: yes.**
11. **Receiving:** more than ordered is allowed (deliveries vary); quantity 0 only to close an order
    that has received something. **Recommended: yes.**
12. **Notes:** the report note and the decision note are plain text on one line, at most 200
    characters (D-086's rules), never copied anywhere; Don't order requires one, Cancel order
    doesn't. A report can't be edited: withdraw it and report again. **Recommended: yes.**
13. **Suggested quantity** prefilled with `reorderTarget − quantity` when a reorder level is set.
    **Recommended: yes.**
14. **Lists:** Reported, On order and Closed tabs for every member; no "My reports" list yet (one
    more index). **Recommended: yes.**
15. **The overdue job** in Phase 6, writing events only (Phase 9 notifies). Waiting for Phase 9
    would leave FR-PUR-05's event unbuilt, and the bell already shows overdue counts.
    **Recommended: build it in slice 2.**
16. **A delivery saved after the order was completed by someone else** is refused, and the sheet
    offers to save it as an ordinary Add stock. **Recommended: yes.**
17. **Multi-select Mark as ordered is all or nothing:** if any chosen report is no longer pending,
    nothing is written and the result names the items. **Recommended: yes.**
18. **A manager ordering an item nobody reported:** "Mark as ordered" on the item page creates the
    report already ordered (one call, `markOrdered` with `itemId` instead of a request). This skips
    a pointless report-then-order for managers. **Recommended: yes, in slice 2 and slice 4.**
19. **Supplier on the order:** optional, prefilled from the item; a supplier archived after ordering
    stays on the order by name. **Recommended: yes.**

## 17. Slice plan

Each slice is one commit and gets the full process:
- tests run;
- mutation checks;
- a clean-clone CI-equivalent run;
- a report with by-hand phone checks, screenshots at 390 and 1280 px in light and dark, and the
  rollout steps.

| Slice | What | Estimate |
|---|---|---|
| **1. Server foundations** | Shared: schemas (request, history, order, procurement, inputs), the status machine, `followUpAvailability`, `overdueFrom` and the overdue rule, the event and audit types, the registry. Rules, the 4 indexes and the exemptions. Callables `reportLowStock`, `sendFollowUp`, `cancelPurchaseRequest`, `rejectPurchaseRequest`; the archive hook; `updateItem` keeping `procurement`. Batteries, the follow-up throttle with an injected clock, parallel reports. Deploy: rules and indexes, then functions. | **3 days** |
| **2. Ordering and receiving on the server** | `markOrdered` (one or many, orders, and the item-without-report case if question 18 is yes), `updateExpectedArrival`, `receiveItem` (delivery movement, usage, partial/complete, `expectedQuantity`, the low-stock event), cancel of an order, `notifyOverdueOrders`. Concurrency: parallel receives, receive versus adjust, double mark-ordered, archive races; the integrity and usage suites with deliveries mixed in. | **3–4 days** |
| **3. Report screens** | The Report sheet from the item page, the row "⋯" menu and the dashboard list; badges on rows, the item page and the dashboard list; the restock card (Reported state, Follow up with "available from", Withdraw); the dashboard's Restock section; the bell sources; the confirm-side renames; read-only wording; E2E for reporting and follow-up. | **3 days** |
| **4. Manager and receiving screens** | Items → Restock (three tabs, select mode, Mark as ordered sheet, Don't order, Change arrival date, Cancel order); Receive delivery; the Update dialog's "Is this the order arriving?"; Activity wording; E2E journey 4 end to end (report → follow up → order → partial → complete) at 390 and 1280 px. | **4 days** |

About **13–14 working days** in all, including the review rounds the earlier slices needed.

## 18. Tests and cloud-check lines

**Shared (pure, table-tested):**
- every (status, action) pair, valid and invalid;
- `followUpAvailability` for each reason, at the exact boundaries, with an injected clock;
- `overdueFrom` across time zones and DST (date only and with a time; the end of the day);
- the date range;
- `procurement` derivation;
- the input schemas (limits as literals; unknown keys refused).

**Rules:** the matrix for the three paths and `jobState`; collection-group reads denied; each app
query allowed for members and refused to outsiders and removed members.

**Emulator, per callable:**
- the standard battery: auth, membership, role, read-only, deactivated, tenant isolation, unknown
  keys, retry;
- the feature tests: every refusal with nothing written; `updatedAt` and `version` untouched for
  procurement writes; the movement's source, usage and ID; the events and audit (no notes); the
  archive close.

**Concurrency (§8):** 10 parallel reports; parallel receives and completes; receive versus adjust;
overlapping `markOrdered`; archive races.

**Components and accessibility:** every sheet, card, badge and tab, including read-only, loading,
empty and error states; axe clean in light and dark.

**E2E:**
- journey 4, end to end, for both roles;
- the dashboard's Restock cards;
- the bell;
- the renamed count-check labels in journeys 12, 13, 16 and 17.

**Cloud check, a new `cloud-check-restock` (about 14 lines, each a verdict naming no IDs, emails or
notes):**
1. a member reports;
2. a second report is refused and names the first;
3. a follow-up too soon is refused with its time;
4. a non-reporter's follow-up is refused;
5. an employee's `markOrdered` is refused;
6. a manager orders with a date, and the item shows Ordered with `overdueFrom`;
7. the item's `updatedAt` and `version` are unchanged by steps 1–6;
8. a partial receive (movement `delivery`, quantity and `receivedSoFar`);
9. a complete receive (`received`, procurement cleared);
10. a second complete is refused;
11. Don't order needs a note;
12. archiving closes an open report;
13. the overdue count query runs on its index;
14. the history entries are in order and hold no notes.

It runs against `pilotbin-dev` by the owner only, as before.
