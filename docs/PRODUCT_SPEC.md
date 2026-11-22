# Pilotbin — Product Specification

Status: **Draft v0.1 (2026-10-18) — design only. Nothing described here is implemented or tested.**
Related: [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [SECURITY](SECURITY.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) · [DECISIONS](DECISIONS.md)

---

## 1. Vision and scope

Pilotbin is a multi-tenant inventory management SaaS for small businesses. It helps them **track materials, prevent unexpected shortages, and organize purchasing** without barcodes or enterprise software.

**Positioning:** "Excel replacement that is as easy as a spreadsheet, but with history, alerts, and purchasing."

### Target customers
Printing companies, sign-making businesses, small warehouses, workshops, and other small businesses that currently manage stock manually or in Excel. Typical size: 1–25 users, 50–5,000 items.

### Personas
| Persona | Description | Primary needs |
|---|---|---|
| **Floor employee** | Works with materials all day, often on a phone or shared tablet, gloves, little patience for forms. | Find an item fast, record "used 2 rolls", flag "we're almost out", ask for a reorder. |
| **Manager / owner** | Responsible for purchasing and cost. Currently owns the Excel sheet. | See what's low, approve/consolidate requests, record deliveries, invite staff, pay for the product. |
| **Pilotbin operator** (not a product role) | Pilotbin owner/staff. | Occasional operational tasks (extend a trial, suspend an abusive account) performed with internal admin scripts under cloud IAM — never through the product UI and never browsing customer inventory. |

### Product principles
1. **Fast for the floor.** Common actions (find item, adjust quantity, report low stock) take ≤ 3 taps on a phone.
2. **Trustworthy numbers.** Every quantity change is explained by an immutable movement record.
3. **Spreadsheet-friendly.** Import from and export to Excel/CSV are first-class.
4. **Never hold data hostage.** Expired accounts keep read-only access and can always export.
5. **Simple by default, configurable where it matters** (units, thresholds, custom fields, notification preferences).

---

## 2. Roles and permissions

Pilotbin has **exactly two product user types: Manager and Employee** (D-024). A user may belong to several companies, with a (possibly different) role in each; membership and role are explicit records (`companies/{companyId}/members/{uid}`). There is **no platform-administrator role, screen, or claim in the product**; the few operator tasks are internal scripts (ARCHITECTURE §12, SECURITY §11).

| Capability | Employee | Manager |
|---|:--:|:--:|
| View inventory, categories, suppliers, locations | ✅ | ✅ |
| View the **full** stock movement history (all users' entries) | ✅ | ✅ |
| Adjust stock quantities (increase, decrease, set a counted value) | ✅ | ✅ |
| Correct a recorded stock change (a compensating movement, with a required note; D-091) | ❌ | ✅ |
| Ask the team to confirm quantities, and cancel the request (D-093, D-109) | ❌ | ✅ |
| Answer a confirm request by saving an Update on the item (D-093) | ✅ | ✅ |
| See confirm requests: managers all; anyone else only those sent to everyone or to them (D-111) | ✅ (only theirs) | ✅ |
| Report low stock on an item | ✅ | ✅ |
| See an item's procurement status: "Reported", or "Ordered" + arrival estimate | ✅ | ✅ |
| Send a **Follow-up** on their own still-pending low-stock report | ✅ | ✅ |
| Record items **received** (adds to quantity, completes the order) | ✅ switch "Receive deliveries", on by default (D-135) | ✅ |
| View in-app notifications relevant to them | ✅ | ✅ |
| Get low-stock texts: add their own number, turn them on or off, remove the number (D-202) | ✅ only while the company chose them (Off and removing the number always) | ✅ |
| Turn the company's low-stock texts on or off and choose who gets them: all managers, or 1–2 people of any role (D-202) | ❌ | ✅ |
| Create items, with an optional order link (D-077, D-097) | ✅ switch "Add items", on by default (D-135) | ✅ |
| Set a new item's low-stock minimum (D-131) | ✅ switch "Set the minimum", on by default (D-135, D-136) | ✅ |
| Create categories from the item form (D-077) | ✅ | ✅ |
| Create a custom field from the item form's **Add custom field** (D-131); never a required one (D-134) | ✅ switch "Add custom fields", on by default (D-135) | ✅ |
| Add, replace and remove an item's photo, on an active item (D-094) | ✅ | ✅ |
| Duplicate an active item into a pre-filled Add item form (D-098) | ✅ switch "Add items" (D-135) | ✅ |
| Edit an item's details: name, SKU, description, order link, category, supplier, location, custom field values (D-135 §3) | ✅ switch "Edit item details", **off** by default (D-135) | ✅ |
| Change an existing item's minimum (Edit item) | ✅ switches "Edit item details" and "Set the minimum" both on (D-135, D-136) | ✅ |
| See an item's **unit cost** on its page (D-136) | ✅ switch "See item costs", **off** by default (D-136) | ✅ |
| Enter, change or clear a unit cost (Add item, Edit, Duplicate's copy) (D-136) | ❌ never switchable | ✅ |
| Choose the company's **currency** (Settings; a relabel, never a conversion; D-136) | ❌ | ✅ |
| Change an item's unit (its decimals follow the unit, D-146); archive and restore items; rename, archive and restore categories; create and manage suppliers and locations; edit, archive and restore custom fields; make a custom field required (D-115, D-131, D-134) | ❌ | ✅ |
| Choose what employees can do: Settings → **What employees can do** (D-135) | ❌ | ✅ |
| Mark an item **Ordered** with an arrival estimate; edit the estimate; reject/cancel requests; consolidate requests | ❌ | ✅ |
| Import inventory from Excel/CSV | ❌ | ✅ |
| **Export** data to Excel/CSV | ❌ | ✅ |
| See the member list (names, roles, emails) and the Members page (D-096) | ❌ | ✅ |
| Invite/remove members, change roles | ❌ | ✅ |
| Leave a company yourself (the last manager can't; employees are removed by a manager instead, D-102) | ❌ | ✅ |
| Create another company (up to `maxCompaniesPerUser`; anyone with no company yet may create their first, D-106) | ❌ | ✅ |
| Company settings and notification defaults | ❌ | ✅ |
| Edit the company profile: name and time zone (D-058, D-070) | ❌ | ✅ |
| View audit log | ❌ | ✅ |
| Manage subscription / billing | ❌ | ✅ |
| Delete the company's data and account (re-authentication + typed confirmation) | ❌ | ✅ |

Rules:
- **Creating companies (D-106):** a person with no active membership may create their first company. A person who is a manager of at least one company may create more, up to `maxCompaniesPerUser`. A person whose active memberships are all employee ones may not; they see "Only managers can create a company." The "Create another company" row above is across companies: it depends on the person's roles everywhere, not on one company's.
- A company must always have **at least one active manager**. The last manager cannot be demoted, removed, or leave (unless deleting the whole company).
- Authorization is enforced **on the server and in Firebase Security Rules**; the UI only reflects it.
- **Employee switches (D-135):** a company's managers choose, for every employee at once, five things in Settings → What employees can do (rows above marked "switch"). Managers are never limited by them. Updating quantities, reporting low stock, following up, withdrawing one's own report and photos stay with every member; everything marked ❌ stays manager-only whatever the switches say. An action a switch turns off is hidden from employees (in a read-only company it is shown off, with the reason).
- Personal notification preferences are per user; company-wide defaults are manager-configured.
- Operator tasks (trial extension, suspension, plan/config changes) are not available to any signed-in user of the product.

---

## 3. Entitlement (trial / subscription) summary

Full design in ARCHITECTURE §7 and DATABASE_SCHEMA §6. Behavior visible to users:

| Company state | Access mode | What users can do |
|---|---|---|
| Trial, within 30 days | **full** | Everything within plan limits. No credit card. |
| Trial expired | **read-only** | View inventory/history, **export data**, manage billing (subscribe). No writes to inventory, no imports, no new invites. |
| Subscription active | **full** | Everything within plan limits. |
| Payment failed (grace period, default 7 days) | **full** + banner | Everything; managers see "update payment method". |
| Grace period ended / subscription ended | **read-only** | As trial expired. |
| Suspended by Pilotbin operator | **blocked** | Sign-in works but company workspace shows a "contact support" screen; managers can still request export (decision U-006). |

Data is **never deleted** because a trial or subscription lapses. Deletion only happens through an explicit, confirmed company-deletion flow (FR-LIFE-03) (data is otherwise kept indefinitely; U-004 resolved).

---

## 4. User stories

IDs are referenced by the implementation plan and tests.

### Authentication & onboarding
- **US-AUTH-01** As a new user I can sign up with email+password or Google and verify my email.
- **US-AUTH-02** As a new user (no company yet) I can create a company by entering only its name and automatically start a 30-day trial without entering a credit card. The trial is once per person (D-057): a later company by the same person (same verified email, ignoring case, `+` aliases and Gmail dots, or same account) gets `repeatTrialDays` (default 0: read-only with export until extended or paid). Timezone (from my browser) and default units are pre-set, and a manager can change them in settings (US-CO-04; D-035).
- **US-AUTH-03** As an invited user I can accept an invitation and join the inviting company with the offered role.
- **US-AUTH-06** As a manager of at least one company I can create another company, up to the per-person limit. As someone who is only an employee, I can't; I'm told "Only managers can create a company." (D-106).
- **US-AUTH-04** As a user in several companies I can switch between them and always see which company I'm acting in. The header shows the company's name; with two or more companies the name is itself the link to my company list. My companies, Create another company and Sign out are in the account menu (D-105).
- **US-AUTH-05** As a user I can reset my password and sign out everywhere.

### Company & members
- **US-CO-01** As a manager I can invite people by email and choose Employee or Manager.
- **US-CO-02** As a manager I can change a member's role or remove a member; removal takes effect immediately.
- **US-CO-03** As a manager I can revoke a pending invitation.
- **US-CO-04** As a manager I can edit company settings (name, time zone, negative stock, follow-up timing in days). Units are added from the item form ("Other", D-070).

### Inventory
- **US-INV-01** As a manager I can create an item with name, optional SKU, description, category, photo, unit, quantity, minimum level, optional reorder target, optional supplier/location, and custom attributes.
- **US-INV-02** As any member I can search, filter (category, supplier, location, low-stock, archived), and sort the item list.
- **US-INV-03** As a manager I can archive and restore an item (archived items keep history and are hidden by default).
- **US-INV-04** As a manager I can define company-specific custom fields (text, number, date, select, boolean) and set them on items.
- **US-INV-05** As a manager I can manage categories, suppliers, and storage locations.

### Stock
- **US-STK-01** As an employee I can increase or decrease the quantity of an item ("used 2 rolls", "added 5"); no reason has to be entered.
- **US-STK-02** As an employee/manager I can set the quantity of an item to a counted value (stocktake).
- **US-STK-03** As any member I can see an item's movement history (who, when, before, after, source).
- **US-STK-04** As a manager I can correct a mistaken movement by recording a compensating movement; history is never edited or deleted.
- **US-STK-05** Two people adjusting the same item at once never lose each other's updates.

### Low stock & purchasing
- **US-LOW-01** As any member I see which items are low (quantity ≤ minimum) on the dashboard and in the list.
- **US-LOW-02** As an employee I can **report low stock** on an item (optional note and suggested quantity).
- **US-LOW-03** As a reporter, if my report is still **pending** after a waiting period, I can send an automatic **Follow-up** to the managers.
- **US-LOW-04** As any member I can see on the item whether it is "Reported" or **"Ordered"** and, when ordered, the **arrival estimate**.
- **US-PUR-01** As a manager I can review pending low-stock reports in a queue.
- **US-PUR-02** As a manager I can mark a report **Ordered** by entering the **arrival estimate** (and optionally supplier/quantity), or reject it with a note; the item status and estimate become visible to everyone.
- **US-PUR-03** As a manager I can select several pending reports and mark them Ordered together (shared estimate/supplier), and edit an estimate later.
- **US-PUR-04** As any member I can record that an ordered item **arrived** (quantity received); stock updates automatically and I say whether the order is complete.

### Import & export
- **US-IMP-01** As a manager I can upload an .xlsx or .csv, pick the worksheet and header row, map columns (with suggestions), preview what will change, and commit.
- **US-IMP-02** As a manager I can download an error report for rows that failed validation.
- **US-IMP-03** As a manager I can save a mapping as a template and reuse it, and see import history.
- **US-IMP-04** Importing never silently adds to existing quantities; I must explicitly pick a clearly explained mode.
- **US-EXP-01** As a manager I can export all inventory (and movement history) to CSV/XLSX at any time, including after trial expiry. *(Built as .xlsx, D-173.)*

### Notifications
- **US-NOT-01** As a member I see in-app notifications (low stock, request decisions, deliveries) and can mark them read.
- **US-NOT-02** (post-MVP) As a manager I choose which alert types go to which channels (in-app, email, push, SMS).
- **US-NOT-03** After a bulk import I receive **one** summary of resulting shortages, not one alert per item.

### Subscription
- **US-SUB-01** As a manager I see my trial end date and remaining days.
- **US-SUB-02** (post-MVP, pre-public-launch) As a manager I can subscribe, update payment details, cancel, and see invoices via Stripe.
- **US-SUB-03** After expiry I still see my data read-only and can export it.

### Operator (not a product role)
- **US-OPS-01** As the Pilotbin owner I can extend a trial or suspend a company with an internal admin script; each action is logged. (No in-app screens.)

---

## 5. Functional requirements

Priority: **M** = MVP, **P** = post-MVP (designed now, built later).

### 5.1 Authentication & onboarding
| ID | Requirement | Pri |
|---|---|---|
| FR-AUTH-01 | Firebase Authentication with email/password and Google sign-in. | M |
| FR-AUTH-02 | Email verification required before creating or joining a company. | M |
| FR-AUTH-03 | Company creation is a server operation that creates the company, first manager membership, and trial subscription atomically. It is refused (`PERMISSION_DENIED`, nothing written) for a caller whose active memberships are all employee ones (D-106). | M |
| FR-AUTH-04 | Invitations are single-use, expiring (default 7 days), bound to an email, and accepted through a server operation. | M |
| FR-AUTH-05 | Active company is explicit in the URL as a query parameter (`/c/<page>/?company={companyId}`, D-042); never inferred from stale client state. The URL value is untrusted: it is format-validated, and a user who is not an active member sees the same "no access" screen whether or not the company exists. | M |

### 5.2 Company workspace & members
| ID | Requirement | Pri |
|---|---|---|
| FR-CO-01 | Member list with role and status (invited, active, removed), for managers only (D-096): employees have no Members link, the page shows them "Only managers can manage members.", and Security Rules let them read only their own member document. Employees don't leave a company by themselves; a manager removes them, and the server refuses an employee's `leaveCompany` (D-102). The suspended-company screen has no Leave either. | M |
| FR-CO-02 | Last-manager protection (see §2). | M |
| FR-CO-03 | Plan limits (e.g. max members) enforced server-side. | M |
| FR-CO-04 | Company settings: name, time zone, negative stock, low-stock alert rules, follow-up timing in whole days (FR-LOW-03). The unit list is not edited here (D-070). | M |

### 5.3 Dashboard
| ID | Requirement | Pri |
|---|---|---|
| FR-DASH-01 | Show counts: active items, low-stock items, out-of-stock items, pending low-stock reports, items currently Ordered/overdue. **Built (D-116):** active, low-stock (the stored flag, still in stock: an out-of-stock item counts only as out, D-121) and out-of-stock (0 or below) items, each a card linking to that Items list; and Inventory checks: items to confirm (every member) and open requests with the soonest due date (managers). **Pending reports and Ordered/overdue wait for Phase 6**, which brings that data (a deviation from the Phase 5 plan, D-116). | M |
| FR-DASH-02 | Low-stock list (top N) with quick-adjust and quick-request actions. **Built (D-117):** the 10 lowest active low items with "+ / − Update" (the Update dialog, any member) and "See all" (no number since D-121), out-of-stock ones included and marked Out; quick-request ("Report low stock") comes with Phase 6. | M |
| FR-DASH-03 | Recent activity (latest movements). **Built (D-117):** the latest 10 stock movements in History's words, each opening the item; "See all in Activity" for managers. | M |
| FR-DASH-04 | Dashboard numbers must be cheap to compute (`count()` aggregation queries and bounded lists, not counters on hot documents; see DATABASE_SCHEMA §7 and §9). | M |
| FR-DASH-05 | The dashboard is easy to read at a glance. **Built (D-118):** each box its own accent (tint, 2 px border, icon), the three stock cards small squares in one row, accent icons on the section headings, coloured status chips; "Inventory check requests" as the heading; contrast checked by a test. | S |
| FR-NOT-00 | A bell in the header when there is something to act on, with a count badge (at most 99+), going straight to the page for one kind or offering a menu for two. **Built (D-118):** items to confirm (every member) and open requests (managers); Phase 6 purchase requests and Phase 9 notifications (FR-NOT-01) join it later. | S |

### 5.4 Inventory items
| ID | Requirement | Pri |
|---|---|---|
| FR-INV-01 | Fields: name (required), optional SKU, description, category, photo, custom attributes, unit, quantity, minimum level, optional reorder target, optional supplier, optional location, optional order link, status (active/archived). On Add item, Edit and Duplicate the Category dropdown ends with "New category…" (every member, D-077), and for managers the Supplier and Location dropdowns end with "New supplier…" and "New location…", which open the Catalog's own add dialog (D-152). | M |
| FR-INV-01a | **Order link** (D-097, D-114): an optional `https://` address (typed with or without `https://`: the form adds it, and turns `http://` into `https://`; other kinds of links are refused) saying where to order the item when it runs out (e.g. a shop's product page), at most 500 characters, with no spaces and no username or password; anything else (`javascript:`, `data:`, `http:`…) is refused, by the form and the server alike. Any member may set it on a new item; only managers change or clear it on an existing one. The item page shows its host name (e.g. "amazon.ca") as a link in Details, and a **Where to order** button in the stock section when the item is Low or Out of stock; it opens in a new tab with no referrer. The app never fetches the address. | M |
| FR-INV-01b | **Duplicate** (D-098): each active row of the item list has a "⋯" menu (a 44 px button, keyboard-operable, outside the row link) with **Duplicate**. It opens Add item pre-filled from that item: the same category, supplier, location and unit (at the unit's decimals, D-146), minimum, reorder level, custom values, description and order link; the name "Name (copy)", or "(copy 2)", "(copy 3)"… when taken; no SKU, no photo, starting quantity 0; focus on the name. Nothing is saved until Add item, and the normal create rules apply (item limit, active references, SKU uniqueness). What a new item can't use is left out and listed in a notice: an archived or deleted category, supplier or location, a unit no longer in the list, an archived choice; and, in an employee's copy, the minimum and reorder level (D-077). Item names aren't unique, so the copy name only avoids existing copies. | M |
| FR-INV-01c | **The item page** (D-099), phone first: a header row with the photo as a thumbnail (88 px; 120 px on desktop; a placeholder when none) beside the name, SKU and status. The thumbnail opens the photo full-size in a viewer (Close or Escape; focus kept inside and returned). Photo changes sit in a small **Photo** menu under the thumbnail (Add, or Replace and Remove, with Remove confirmed), for members who can change it; never on an archived item or without write access. A stock card holds the quantity and unit, the status, **Update** (the page's one primary action) and, when Low or Out with an order link, **Where to order**. Managers' Edit and Archive are secondary buttons. **Details** is a two-column table (label and value on one row at every width, at least 44 px a row): Category, Supplier, Location, Order link, Minimum, Reorder up to, Description, custom fields (D-115: those on all items, and those the item has a value for, in order; an empty one reads "—"), Added; an empty value reads "Not set". Decimals are shown only in Edit. | M |
| FR-INV-01d | **Organised History** (D-100): an item's History groups entries under day headings in the company's time zone ("Today", "Yesterday", then dates); each stock change shows its stock line ("−3 → 12 box") with its note under it. Filter chips (All, Stock changes, **Restock**, Edits, Photos, Corrections), an "Only mine" switch and a date range narrow the reads themselves (25 a page, at most 8 pages per filter). Employees see everyone's stock changes, corrections and **restock steps** (D-137: reported, followed up, ordered with its date, arrival date changed, delivered, not ordered, withdrawn, cancelled; never a note; under All a delivery with a quantity shows once, as its stock change); Edits and Photos (audit entries) are for managers only. | M |
| FR-INV-01f | **Unit cost** (D-136): an optional cost per unit, in the company's currency, entered by managers only on Add item and Edit (a money field after the quantities, with the currency's symbol and no line under it; at most 2 decimals, never rounded; 0 to 1,000,000.00; read with a dot for decimals like every number on the form; clearing it removes the cost). Duplicate by a manager copies it; an employee's copy has none. The item page's Details shows **Unit cost** ("$12.50 per box") to managers, and to employees only while the company's "See item costs" switch is on (live, both ways; never before the switches load); an empty cost reads "—" with Edit for managers and isn't shown to employees. Never in the Items list. The **currency** (Settings, under the profile: ten currencies by name, USD by default) labels costs and never converts them: "Costs already entered keep their numbers; they aren't converted." Every change is audited without the amount. | M |
| FR-INV-01e | **Usage** (D-101): the item page shows Used (every decrease) and Received (every increase) for this month, last month and this year in the company's time zone, every member. Corrections apply in the corrected change's period ("Earlier months can change when a correction is made"). The starting quantity and imports count in neither. Usage counts changes from when it was introduced; an older item says from when. **Of which counted** (D-109): under Used and under Received, the part that came from answering a confirm request with a different count; already inside the total, shown only for a period that has one. | M |
| FR-INV-02 | Quantities may be fractional; each item has a decimal **precision** (0–3). | M |
| FR-INV-03 | Units come from a company list (up to 100), seeded from the platform default list (each, pair, box, pack, case, roll, kg, litre; D-049, D-070) and grown through the item form's "Other" (FR-INV-03a). Each unit has a label and a decimal precision (0–3) that an item takes when it picks the unit. **The unit decides (D-146):** no item form asks for decimals; picking a unit on Add item or Edit, and a copy made with Duplicate, take the unit's precision. Precision set by hand before D-146 stays as stored. **No automatic unit conversion** between different units. | M |
| FR-INV-03a | The item form's unit dropdown ends with an **"Other"** option. Choosing it shows a text box for a custom unit and asks for its precision (default 0). "Other" itself is never stored. The custom label is trimmed, at most 40 characters, contains no control characters, and is unique ignoring case (a label matching an existing unit uses that unit). The server adds it to the company's unit list in the same transaction as the item write, subject to the 100-unit cap (at the cap the write is refused and nothing is saved). Custom labels are sanitized on export (FR-LIFE-05). | M |
| FR-INV-04 | SKU, when present, is unique per company (case-insensitive). | M |
| FR-INV-05 | Search by name/SKU prefix; filter by category, supplier, location, low-stock, out-of-stock (0 or below, lowest first, not combined with a search; D-116), status; sort by name, quantity, updated. | M |
| FR-INV-06 | One photo per item, added, replaced or removed by any member (D-094). The browser re-encodes it to JPEG (at most 1600 px, plus a 320 px thumbnail, 2 MB each; any format the browser can decode); the server checks the files and strips their metadata before attaching. | M |
| FR-INV-07 | Custom fields (text, number, date, select, boolean) defined per company, by managers. Each applies to **all items** or to **some items** (D-115; a field with no setting applies to all). A field shows on an item if it applies to all, or if the item has a value for it; on the item page an empty "all" field reads "—". On Add and Edit item the fields sit under Description, then managers, and employees while the company's "Add custom fields" switch is on (D-131, D-135; the default), get **Add custom field** (off, an employee gets **Use an existing field** for the first choice only): use an existing "some" field the item doesn't show yet, or create a new one (label, type, a select field's options, and "Add this custom field to all items", unticked by default), which is a company-wide change made at once, even if the item isn't saved. Only a field on all items can be required (for new items). Where a field applies is changed in Catalog → Custom fields. | M |
| FR-INV-08 | Archiving never deletes history; hard deletion of items is not offered in MVP. **D-119:** "Delete item" (named **Archive item** since D-154) in a row's menu (managers) archives the item after a confirmation; it can be restored from Archived. | M |
| FR-INV-09 | Changing an item's **unit** after movements exist requires an explicit manager confirmation and is audited (quantities are not converted). | M |

### 5.5 Stock adjustments & movements
| ID | Requirement | Pri |
|---|---|---|
| FR-STK-01 | Two adjustment modes: **delta** ("−2") and **set** ("counted 14"). | M |
| FR-STK-02 | Every change creates an immutable movement: company, item, previous quantity, new quantity, delta, user, server timestamp, and source (manual, delivery, import, initial, correction) with source reference, and an optional note (plain text, at most 200 characters) stored on the movement only (D-086, replacing D-025's "no reason field"). | M |
| FR-STK-03 | Adjustments are atomic server-side transactions; the item quantity and movement are written together or not at all. | M |
| FR-STK-04 | Idempotency key per client submission so retries/double taps don't double-apply. | M |
| FR-STK-05 | Quantity may not go negative unless the company enables "allow negative stock" (default off). | M |
| FR-STK-06 | Employees and managers have the **same** stock-adjustment abilities (increase, decrease, set); every change is attributed to its user. | M |
| FR-STK-07 | Movements are never updated or deleted by any client or ordinary server operation. Corrections are compensating movements linked via `reversesMovementId`/`correctsMovementId`. | M |
| FR-STK-08 | Item history view with pagination. | M |
| FR-STK-09 | "Please confirm quantity" (D-093, D-109; built and rolled out to `pilotbin-dev` 2026-10-27, D-111): a manager asks the team to check a category's or location's active items, or one item (the button and its sheet are named **Stock count request** since D-150; Stock count request on the Catalog row menu and the item page; a message of at most 300 characters, due in 1–30 days, 7 by default; at most 200 items and 100 open requests, D-110). **Sent to everyone, or to 1–20 chosen people (D-111):** the sheet's Send to (Everyone, or Choose people: search by name or email, any role, nobody pre-ticked, 20 at most; it opens on the mode used last on this device, with "Same people as last time"); Stock count request is also on each item's row menu on Items (managers; shown off, with why, for an archived item or a read-only company); Activity → Requests says "To:" whom. A member sees only the requests sent to everyone or to them; managers see all on Activity → Requests. **Answering (slice 4):** "N items to confirm" on Items (and Activity for managers) leads to To confirm (each request: who asked, due or Overdue, how many left, the message) and its items; an item waiting on a request for them shows "Please confirm quantity" with one-tap Confirm, and the Update dialog says saving answers it; History labels answers "confirmed 14 box" or "counted 11 box (was 14)". Any member's Update on a waiting item still answers it. Managers follow and cancel requests on Activity → Requests (open, overdue, done, cancelled; each item's answer or "Waiting"). | M |

### 5.6 Categories, suppliers, locations
| ID | Requirement | Pri |
|---|---|---|
| FR-REF-01 | CRUD (manager) for each; names unique per company (case-insensitive). | M |
| FR-REF-02 | Suppliers: name, contact name, email, phone, notes. | M |
| FR-REF-03 | Locations: flat list in MVP (hierarchy is post-MVP). | M |
| FR-REF-04 | Deleting a referenced entity is blocked; archive instead. | M |

### 5.7 Low stock and reporting
| ID | Requirement | Pri |
|---|---|---|
| FR-LOW-01 | `lowStock = minQuantity != null && quantity <= minQuantity`, maintained by the same transaction that changes quantity or minimum. Low-stock items are flagged for everyone. | M |
| FR-LOW-02 | Any member can **report low stock** on any active item (optional note, optional suggested quantity), from the item page, an item row's "⋯" menu on Items, or the dashboard's low-stock list (D-126); the note says "Everyone in the company can read this.". This creates a **request** (status `pending`) and sets the item's procurement state to "Reported". Only **one open request per item**; a second report is refused with a pointer to the existing report. While a report is open, those places show its state (Reported, Ordered, Overdue) instead. | M |
| FR-LOW-03 | **Follow-up:** while a request is `pending`, any active member can send a Follow-up (D-125; the limits below are shared by the report, whoever sends), from the item page or the same "⋯" menus (D-126); the item page says when it becomes possible ("You can follow up from …"), which generates an **automatic** in-app message to all managers ("Follow-up: low-stock report for *Item* from *date* is still pending"). Allowed only after `followUp.minDaysBeforeFirst` (whole days, default 1) since the report and `followUp.minDaysBetween` (default 1 day) since the previous follow-up by anyone; at most `followUp.maxPerRequest` (default 5) per request (D-070); not available once the request is `ordered`/`rejected`/`cancelled`. Each follow-up is recorded in request history. Free-text follow-ups are not in MVP. | M |
| FR-LOW-04 | A low-stock transition (not-low → low) emits **one** event; staying low does not re-emit. Automatic low-stock detection alone does **not** create a request. | M |

### 5.8 Ordering and receiving
| ID | Requirement | Pri |
|---|---|---|
| FR-PUR-01 | Request fields: item (snapshot name/unit), optional suggested quantity, optional note, requester, timestamps. Statuses: `pending`, `ordered`, `received`, `rejected`, `cancelled`. | M |
| FR-PUR-02 | Manager **Mark as Ordered** requires an **arrival estimate** (a date, optional time, shown in company timezone) and may add supplier and ordered quantity. The request becomes `ordered`; the item's procurement state becomes **"Ordered"** with the estimate, **visible to all members** (item list, item detail, dashboard). Managers can edit the estimate later; the reporter and other affected reporters are notified of changes. | M |
| FR-PUR-03 | **Consolidation:** a manager can mark several pending requests Ordered in one action (shared supplier/estimate); they are grouped as an *order* record. Estimates remain editable per request. | M |
| FR-PUR-04 | **Receiving:** any manager, and any employee while the company's "Receive deliveries" switch is on (D-135; the default), can record a received quantity on an ordered item; with it off, an employee's Update on an ordered item says to tell a manager instead of asking. This increases the item quantity through a stock movement with source `delivery` and attributes it to the user. The user states whether the order is **complete**: complete ⇒ request `received` and procurement state cleared; partial ⇒ stays `ordered` and shows the quantity received so far. Normal quantity adjustments remain available; when a member increases an Ordered item's quantity, the UI offers "Mark order as received". | M |
| FR-PUR-05 | Items past their arrival estimate are shown as **Overdue** to everyone (derived at read time); managers get one in-app notification when an order becomes overdue (Phase 9; in Phase 6 managers see overdue orders on the dashboard and in the bell, D-125). | M |
| FR-PUR-06 | **Reject** (manager, with note) and **cancel** (manager, or reporter while pending) keep the request and its history; the item's procurement state is cleared. Requests are never hard-deleted. | M |
| FR-PUR-07 | Request history is append-only: created, follow-up, ordered, estimate changed, received (partial/complete), rejected, cancelled — with actor and time. | M |
| FR-PUR-08 | Prices/costs, taxes, purchase-order documents and supplier emailing are **not** in MVP. | — |


### 5.9 Import (see ARCHITECTURE §6.3)
| ID | Requirement | Pri |
|---|---|---|
| FR-IMP-01 | Accept `.xlsx` and `.csv` (UTF-8, with BOM/semicolon-delimiter detection). Legacy `.xls` and macro-enabled files are rejected. | M |
| FR-IMP-02 | Server-side limits: default 5 MB, 5,000 data rows, 50 columns (plan-configurable). | M |
| FR-IMP-03 | Worksheet selection; header-row detection with manual override. | M |
| FR-IMP-04 | Suggested column mapping (header-name heuristics, no external AI) with manual correction, including mapping to company custom fields. | M |
| FR-IMP-05 | Validation: required fields, numeric parsing (locale-aware `1,5` vs `1.5` with explicit user choice), unit, duplicate detection within file and against existing items (SKU, then normalized name). | M |
| FR-IMP-06 | Preview lists rows as **create / update / unchanged / error / conflict** with per-field diffs; nothing is written until the manager confirms. | M |
| FR-IMP-07 | Quantity handling modes: **`set`** (default; imported value becomes the quantity; a delta movement is recorded), **`add`** (explicitly labeled "add imported quantity to current stock"), **`ignore`** (don't touch quantities). Never implicit addition. | M |
| FR-IMP-08 | Commit is chunked, resumable, idempotent; each row re-checks the item version used in the preview and is flagged `conflict` rather than overwriting concurrent changes. | M |
| FR-IMP-09 | Downloadable error report (CSV) per import job. | M |
| FR-IMP-10 | Import history and saved mapping templates. | M |
| FR-IMP-11 | Import-created movements have source `import` + import ID; no per-item notifications during import; one consolidated shortage summary at completion. | M |
| FR-IMP-12 | AI-assisted mapping for unfamiliar layouts — optional, off by default, never required. | P |

### 5.10 Notifications (MVP: in-app only)
| ID | Requirement | Pri |
|---|---|---|
| FR-NOT-01 | Persistent in-app notifications per recipient with read/unread state. | M |
| FR-NOT-02 | Domain events produce notifications via server code only (never from browsers). | M |
| FR-NOT-03 | Event identifiers + dedupe keys prevent duplicate alerts. | M |
| FR-NOT-04 | Per-user/company preference model (channel × alert type) exists in the schema in MVP even though only `in_app` is delivered. | M |
| FR-NOT-05 | Email, native push (Capacitor), SMS delivery with attempts/retries. | P |
| FR-NOT-06 | **Low-stock texts (D-202, built behind a switch, off):** Ultra and Premium. The company's switch (off by default) and who gets them: all managers, or one or two chosen people of any role. Each person adds and confirms their own number (a code and consent); a chosen person is asked on Home and has Text alerts in the account menu. A text names the item and what's left, with no link ("Pilotbin: Red tape is low at Bakery Co. (2 rolls left). Reply STOP to stop."), at most one per item per person per company day; STOP stops them. | S |

### 5.11 Settings & audit
| ID | Requirement | Pri |
|---|---|---|
| FR-AUD-01 | Append-only audit log of security- and money-relevant actions (membership changes, role changes, settings changes, imports, exports, unit changes, company deletion requests, billing state changes, operator script actions such as trial extension/suspension, archive/restore). | M |
| FR-AUD-02 | Managers can view the audit log (Activity → Log; Activity → Requests holds the confirm requests, D-109); nobody can edit/delete it via the product. | M |

### 5.12 Trial, subscription, billing
| ID | Requirement | Pri |
|---|---|---|
| FR-SUB-01 | 30-day trial starts at company creation; trial length is platform config, not code. | M |
| FR-SUB-02 | Server computes entitlement for every operation (ARCHITECTURE §7). Client flags are display hints only. | M |
| FR-SUB-03 | Plans and limits are data (`plans/{planId}`), changeable only by the operator through admin scripts. | M |
| FR-SUB-04 | Scheduled job transitions expired trials to `trial_expired` (the resolver also enforces by timestamp so a late job cannot grant access). | M |
| FR-SUB-05 | Manual trial extension by the operator via an admin script (so private-beta customers are not stranded before billing exists). | M |
| FR-SUB-06 | Stripe Checkout, Customer Portal, verified webhooks, grace period handling. | P (required before public launch) |

### 5.13 Export & lifecycle
| ID | Requirement | Pri |
|---|---|---|
| FR-LIFE-01 | Manager can export items, movements, suppliers, categories, locations, requests, orders as CSV/XLSX in any entitlement state except `blocked`. **Built in part (D-173):** items and stock history (movements) as `.xlsx`, in every state, `blocked` included (U-006); CSV and the other lists are not built. | M |
| FR-LIFE-02 | Exports are produced server-side, stored privately, and delivered through short-lived signed URLs; every export is audited. | M |
| FR-LIFE-03 | **Delete all company data and the company account:** manager-initiated, re-authenticated, confirmed by typing the company name, with a final export offered and a short cancellable grace period (default 7 days, configurable) before irreversible deletion of all company data and files. Otherwise data is kept indefinitely. | M |
| FR-LIFE-03a | **Deactivate and reactivate a company** (D-120): any manager deactivates it (a confirm dialog); it becomes read-only for everyone and leaves the company list; any manager reactivates it from "Show deactivated companies". Nothing is deleted; deletion stays FR-LIFE-03. Read-only notices name the cause (deactivated, trial ended, subscription ended). | M |
| FR-LIFE-04 | Account (user) deletion: removes the profile and memberships; if the user is a company's last manager, they must transfer manager role or delete the company first. Audit/movement records keep a **display-name snapshot** and opaque uid so history remains intact. | M |
| FR-LIFE-05 | CSV/XLSX exports neutralize spreadsheet formula injection (cells beginning `=`, `+`, `-`, `@`). | M |

---

## 6. Non-functional requirements

| Area | Requirement |
|---|---|
| **Responsive & accessible** | Mobile-first layouts from 360 px; WCAG 2.2 AA target; keyboard navigable; labelled controls; sufficient contrast; touch targets ≥ 44 px. |
| **Performance** | Item list first paint < 2 s on a mid-range phone over 4G for 1,000 items; stock adjustment round trip p95 < 1.5 s excluding cold starts. (Targets, to be validated.) |
| **Availability** | Rely on managed Firebase SLAs (Hosting serves the web app, D-141); no custom infrastructure in MVP. |
| **Offline** | MVP: online-only with graceful errors. Firestore persistence is **not** relied on for writes (writes go through callables). Offline queueing is post-MVP (U-008). |
| **Security** | See SECURITY.md. Tenant isolation is the top invariant. |
| **Privacy** | Collect minimum personal data (name, email). Canadian (PIPEDA) and Quebec Law 25 implications to be reviewed before public launch (U-005). |
| **Internationalization** | English only in MVP; strings centralized to allow later translation; dates in company timezone; one currency per company for unit costs (D-136: ten currencies, all with two decimals; never converted). |
| **Observability** | Structured logs with `companyId`, `uid`, `requestId`; error reporting; no PII or secrets in logs. |
| **Cost control** | Design queries/indexes to minimise reads; per-company rate limits and plan limits; budgets/alerts on Firebase projects. |

---

## 7. Explicit MVP exclusions

The following are intentionally **not** part of the MVP (some are designed-for, none are built):

- Stripe Checkout/billing, invoices, taxes (data model and entitlement logic are built; payments are not).
- Email, push, and SMS notification delivery; notification preference **UI** beyond a minimal in-app list.
- Capacitor iOS/Android packaging and native features (camera/barcode, push).
- Barcode/QR scanning.
- Offline mode and sync conflict handling.
- Automatic unit conversion; bill-of-materials/recipes; lot/batch/serial tracking; expiry dates.
- Item/purchase **costs**, valuation, accounting integrations, supplier portals, PO PDFs/email to suppliers.
- Location hierarchy (bins/shelves), multi-warehouse transfers.
- AI-assisted import; public API/webhooks for customers; SSO/SAML; custom roles beyond Employee/Manager.
- Any operator/admin UI (operator tasks are internal scripts), and any platform-administrator product role.
- Hard deletion of items, movements, requests.
- `.xls` legacy files, Google Sheets direct import.

---

## 8. Glossary

- **Company / tenant** — one customer workspace; unit of isolation and billing.
- **Member** — a user's membership in a company with a role.
- **Movement** — immutable record of one stock quantity change.
- **Entitlement** — server-computed answer to "may this company perform this class of operation now?".
- **Access mode** — `full`, `read_only`, or `blocked`.
- **Trusted operation** — server-side callable/function that performs writes after authn/authz/entitlement/validation.
