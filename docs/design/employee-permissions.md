# Employee permission switches: design note

Status: **approved by the owner on 2026-10-31 (D-135), with every recommendation in §16 accepted.
Slice 1 deployed** (server and the shared reader; D-131's first deploy, §16 Q13; items check 26/26).
**Slice 2 deployed. Slice 3 built, not deployed** (the employee screens, web only; runbook §50). D-134 (required custom fields stay manager-only, enforced on the server) is
built in slice 1; there is no separate D-134 slice. No rules, indexes or config change in any slice.
Sources:
- PRODUCT_SPEC §2 (the permission matrix), FR-INV-07, FR-INV-09, FR-PUR-04;
- SECURITY S-1, S-2, S-3 and §3.3;
- ARCHITECTURE §7.3 and §12;
- DATABASE_SCHEMA §3.3 and §3.10;
- D-024, D-026, D-077, D-094, D-097, D-098, D-115, D-119, D-120, D-125, D-131;
- `packages/shared/src/permissions/matrix.ts`, `functions/src/core/operation-manifest.ts`,
  `company-context.ts`, `entitlement.ts` and `callable.ts`;
- the owner's choice of Option B (2026-10-31).

## 1. What the owner asked for

**Option B:** a few switches in Settings. Only managers can see or change them, and each applies to
**every employee of that company**. Managers are never affected by a switch.

| # | Switch | Default | Today's behaviour (`main`) | Verdict |
|---|---|---|---|---|
| 1 | Employees can add items | **On** | every member (`create_items`, D-077) | **Confirmed.** It also covers Duplicate (D-098), which is an add |
| 2 | Employees can edit item details | **Off** | managers only (`updateItem` needs `manage_catalog`) | **Confirmed.** A new power when on; its scope is §3 |
| 3 | Employees can set low-stock levels | **On** | every member, on a new item (D-131) | **Confirmed**, with one link: on an *existing* item it also needs switch 2 (§16 Q4) |
| 4 | Employees can add custom fields | **On** | every member (D-131) | **Confirmed, with a caution:** a new field shows for everyone at once, and employees can use up the 25-active limit, which only managers can free. Keeping On matches today; Off is the cautious choice (§16 Q5) |
| 5 | Employees can receive deliveries | **On** | every member (`receive_items`, D-125, FR-PUR-04) | **Confirmed.** Turning it off has a cost on the Update dialog (§6.3) |

**Every default equals today's behaviour,** so a company with no stored value behaves exactly as it
does now. No migration is needed (§4).

**Never switchable: manager-only in code, whatever is stored.**
- archive, "Archive item" (D-119; "Delete item" until D-154) and restore;
- members, invites and roles;
- company settings and the company profile;
- deactivate and reactivate;
- import and export;
- correcting movements;
- confirm requests (sending and cancelling);
- Mark as ordered, Change arrival date, Cancel order and Don't order;
- suppliers, locations and catalog management (renaming, archiving);
- editing, archiving and restoring custom fields;
- making a custom field required (§16 Q1).

**Always every member, never switchable:**
- Update (stock changes, `adjustStock`);
- Report low stock and Follow up;
- **Withdraw report** on one's own pending report (`cancel_own_request`). It is not an order cancel
  (§16 Q9);
- photos (D-094, §3).

## 2. Names

| | Words |
|---|---|
| Settings section | **What employees can do** |
| Switch 1 | **Add items** — "Add new items and copy existing ones." |
| Switch 2 | **Edit item details** — "Change an item's name, SKU, description, order link, category, supplier, location and custom field values. Not its unit, and never its quantity: everyone uses Update for that." |
| Switch 3 | **Set the minimum** — "Set the low-stock minimum on new items, and on existing items when they can edit details." (D-136; was "Set low-stock levels", with Reorder up to) |
| Switch 4 | **Add custom fields** — "Add a field from the item form. Only managers can make a field required or change existing fields." |
| Switch 5 | **Receive deliveries** — "Record a delivery for an item that's on order." |
| Fixed lines under the switches | "Everyone can always update quantities, report low stock and follow up." / "Only managers can archive items, place or cancel orders, manage people, change settings and import." |

The words "permission", "capability" and "role" never appear on the screen.

## 3. Switch 2's scope: "Edit item details"

`updateItem` is the only callable involved. With the switch on, an employee may change:

| Field | Employee (switch 2 on) | Why |
|---|---|---|
| Name, SKU, description | ✅ | details |
| Order link | ✅ (amends D-097's "managers change or clear it") | a detail; §16 Q3 |
| Category, supplier, location | ✅ pick existing ones. A **new category** from the form is allowed, as on Add item (`create_categories`); new suppliers and locations stay manager-only | as Add item today |
| Custom field values | ✅, including values of required fields | values, not definitions |
| Minimum | only when **switch 3 is on too** | §16 Q4 (Reorder up to left every screen, D-136) |
| Unit, decimals | ❌ | FR-INV-09: a unit change needs a manager's confirmation; quantities aren't converted |
| Quantity | ❌ (never in `updateItem` anyway) | Update, for everyone |
| Archive, restore | ❌ | separate callables, never switchable |
| Photo | unchanged: every member already adds, replaces and removes (D-094), switch or not | §16 Q2 |

**How the server enforces it:**
- **Field by field.** If an employee's `changes` include a field outside their allowance, the
  **whole call is refused** with `PERMISSION_DENIED`, and nothing is written. The form never offers
  those fields, so only a tampered or stale client gets there.
- **The version check is as today:** `expectedVersion` goes to `STALE_VERSION`. An employee's edit
  bumps `version`, `updatedAt` and `updatedBy` like a manager's.
- **Audit:** the existing `item.updated` entry, with the employee as actor and the changed field
  names (D-097: never the order link's value).
  - **Managers** see it in the item's History (Edits) and in Activity.
  - **Employees** still see only stock changes in History. The rules keep `auditLog`
    managers-only, unchanged.
- **Not included:** SKU or name uniqueness, `ITEM_ARCHIVED` and the custom-field checks. They run
  exactly as for managers.

## 4. Where the switches are stored

`companies/{cid}.settings.employees` (DATABASE_SCHEMA §3.3), **optional**:

```
employees?: { addItems?: boolean, editItems?: boolean, setStockLevels?: boolean,
              addCustomFields?: boolean, receiveDeliveries?: boolean }
```

- **Defaults** live in one shared constant: `EMPLOYEE_SWITCH_DEFAULTS = { addItems: true,
  editItems: false, setStockLevels: true, addCustomFields: true, receiveDeliveries: true }`.
  `employeeSwitches(settings)` merges what's stored over them. A missing object or key means the
  default, so **existing companies need no migration**.
- **New companies** get nothing stored. `createCompany` is unchanged; the defaults apply.
- **Who writes:** only `updateCompanySettings` (managers, `manage_settings`, class `write`,
  versioned with `expectedVersion`, audited). Its `changes` gain an optional `employees` object.
  A save stores **all five keys**, so the stored value never depends on the defaults again.
- **No client writes,** as today: the rules deny every client write to the company document.
- **The read side is unchanged:** every active member can already read the company document
  (`allow read: if activeMember(cid)`), so employees can see the switches that apply to them.

**Deploy-order hazard (important):** the company document's schemas are **strict** (unknown keys
refused).
- **Where:**
  - on the server, `assertEntitlement`, which every non-`account` callable runs;
  - on the web, Settings and the item form's data (`use-company-settings`, `use-item-form-data`,
    `settings-client`).
- **The failure:** if any running version doesn't know `settings.employees`, the first company
  where a manager saves a switch fails closed for that version. On the server that's `INTERNAL`
  on every write; on the web, Settings and Add item fail.
- **The fix: reader before writer.** Slice 1 ships the optional field in both web and functions,
  with no way to write it. Both are deployed before slice 2 adds the writer (§15).

## 5. How each callable checks role and switch

### 5.1 One resolver

`packages/shared/src/permissions` gets
`resolveCapability(role, capability, switches) → boolean`, the **single** answer to "may this member
do this here".

- **The matrix** becomes three kinds of entry:
  - `['employee', 'manager']` (always);
  - `['manager']` (manager-only);
  - `{ manager: true, employee: 'addItems' | … }` (an employee only when that switch is on).
- **Five capabilities become switchable:**
  - `create_items` (switch 1);
  - a new `edit_item_details` (switch 2);
  - `configure_stock_levels` (switch 3);
  - `create_custom_fields` (switch 4);
  - `receive_items` (switch 5).
- **No one can forget the switches.** `hasCapability(role, capability)` stays, but its type accepts
  **only non-switchable capabilities**, so calling it on a switchable one is a compile error. Every
  switchable check must go through `resolveCapability` with the switches.
- **The never-switchable list** (§1) is a frozen constant. A test fails if any of its capabilities
  is ever given a switch, or is given to employees (§13).

### 5.2 Where the server checks it

Today the pipeline is: member read (`withCompanyContext`: role → capability), then the entitlement
step (company document + subscription, for every class except `account`), then the handler.

- **The change:** the capability decision for a switchable capability moves to **after** the
  company document is read.
  - `withCompanyContext` still decides role, status and uid from the member document alone.
  - For a switchable capability it accepts the employee **provisionally**.
  - The entitlement step, which already reads and parses the company document, then applies
    `resolveCapability` with that document's switches.
  - **Order:** permission is decided before entitlement, as today, so an employee whose switch is
    off gets `PERMISSION_DENIED` even in a read-only company.
- **One helper for transactions:** `reverifyAccessInTransaction(tx, context, class)` replaces the
  pair `reverifyInTransaction` + `reverifyEntitlementInTransaction`. It does the same three reads,
  with the switch applied. Plain `reverifyInTransaction` throws `INTERNAL` when the context's
  capability is switchable, so a service can't re-check the role and skip the switch.
- **Checks that need the switches within a call** use the switches from the transaction's own read:
  - `createItem`: levels → switch 3;
  - `updateItem`: levels → switches 2 and 3;
  - `createCustomField`: `required: true` from an employee → `PERMISSION_DENIED`, whatever the
    switch says.
- **Guard:** a manifest test makes sure no switchable capability is used by an `account`-class
  operation. Those skip the company read; none does today.

| Callable | Capability | Switch for employees |
|---|---|---|
| `createItem` | `create_items`; levels: `configure_stock_levels` | 1; levels 3 |
| `updateItem` | `edit_item_details` (new; managers via the matrix) | 2; levels 2 + 3 |
| `createReferenceEntry` (category) | `create_categories` | always, as today (§16 Q6) |
| `createCustomField` | `create_custom_fields`; `required` manager-only | 4 |
| `receiveItem` | `receive_items` | 5 |
| everything in §1's never list | as today | none |

### 5.3 Denials

- **One code:** a switch that's off gives `PERMISSION_DENIED`, the same bytes as any role denial.
  The reason, `switch_off:<key>`, goes to the server log only. No new error code, and nothing
  reveals another company or a member list.
  - `STOCK_LEVELS_MANAGERS_ONLY` stays for levels refused by switch 3. That keeps today's message
    path; it says nothing beyond what the employee can read on the company document anyway.
- **What a stale client sees:** the web listens live to the company document (§7). When a
  `PERMISSION_DENIED` comes back and the live switch is now off, the screen says **"A manager has
  just turned this off for employees."** Otherwise it says the existing permission message. The
  open sheet closes without saving, and nothing is half-written: the transaction re-checked the
  switch.
- **A flip during a save:**
  - The callable's transaction reads the company document, and the switch save writes it, so the
    two conflict and run one after the other.
  - A save that commits after the switch went off is refused. One that committed before stands
    (it was allowed when it happened).

## 6. Interactions

### 6.1 Read-only, deactivated and blocked companies

- **Switches don't change entitlement.** In read-only or deactivated companies, every write is off
  for everyone, with the existing reason (`readOnlyText`). In blocked companies, everything is.
- **Switching itself is `write` class,** so it can't happen in a read-only company. That's
  consistent: nothing could use it anyway.
- **With both reasons, the screen names read-only first,** because it applies to everyone. The
  server answers `PERMISSION_DENIED` first (§5.2), and both are refusals.

### 6.2 The membership document stays the only source of role

- Switches never name a person and never change `members/{uid}`.
- A manager is never limited by a switch.
- A demoted manager becomes an employee and gets the switches.
- Tokens and payloads still carry no role (the tenant-isolation suite keeps proving that).

### 6.3 Receiving off, and the Update dialog

- **Today:** on an item on order, an increase asks "Is this the order arriving?". Yes goes through
  `receiveItem`, so the order closes and nothing is counted twice.
- **With switch 5 off, an employee** gets no question: the increase is a plain stock change.
- **The risk:** a manager later receives the same delivery, and the stock counts twice.
- **Recommended (§16 Q7):** the dialog shows, in its place, "This item is on order. If this is the
  delivery, tell a manager so they can receive it and close the order." Update still works. We
  don't block it, because stock must always be updatable.

### 6.4 Restock and the bell

- Switch 5 off hides **Receive delivery** for employees: on the On order tab and on the item
  page's Restock card. One line says "A manager records deliveries in this company."
- Reports, follow-ups and Withdraw are unaffected.
- The bell has no employee lines, so it doesn't change.

## 7. Read cost

| Where | Today | With switches | Extra |
|---|---|---|---|
| The callable pipeline (`withCompanyContext` + entitlement) | member 1, company 1, subscription 1 (company and subscription skipped for `account` class) | the same three; the switches come from the company document already read | **0** |
| Inside a write transaction | `reverifyInTransaction` (member) + `reverifyEntitlementInTransaction` (company, subscription) | the same three in one helper | **0** |
| `updateCompanySettings` | as today | as today | **0** |
| Web, screens with actions (Items, item page, dashboard, Restock) | a live listener on the company document already exists (`use-company-name`) | it also reads `settings.employees` | **0** |
| Add item / Edit item | the company document read once (`use-item-form-data`) | the same | **0** |
| Settings | the company document (`use-company-settings`) | the same | **0** |

So **no extra reads anywhere.** Turning a switch writes one company document, and every open screen's
listener gets one update read (one read per open client per change).

## 8. Screens

### 8.1 Settings → "What employees can do" (managers only)

- **Placement:** a new section on Settings, which only managers open. It has five switches with
  their one-line descriptions (§2), the two fixed lines, and Save. It's a versioned section like
  "Stock" and "Follow-ups", and `STALE_VERSION` gives the existing "Someone changed these settings;
  here are the latest" flow.
- **Switch 3** is shown off-but-kept, with "Applies when employees can add or edit items," while
  switches 1 and 2 are both off. Its stored value is untouched.
- **Read-only company:** the section is shown off, with the existing reason.
- **Employees** don't see Settings (§16 Q8).

### 8.2 What an employee sees when a switch is off

These switches are a **standing company policy**, not a temporary state. So an action that's off is
**hidden**, as manager-only actions are today, not shown disabled. Disabled-with-a-reason stays the
pattern for read-only companies. Where hiding would leave a gap, one plain line explains it.

| Switch off | Hidden | Explaining line |
|---|---|---|
| 1 Add items | Items header's **Add item** and the phone's floating +; the row menu's **Duplicate**; the dashboard's Add item | Items with no items yet: "Ask a manager to add items." |
| 2 Edit details | the item page's **Edit** (an employee with switch 2 on gets Edit, nothing else of the managers' set) | none |
| 3 Minimum | Minimum on Add item (and on Edit) | none |
| 4 Custom fields | **Add custom field** on the item form ("Add field" for existing optional fields stays) | none |
| 5 Receive | **Receive delivery** on On order and on the Restock card; "Is this the order arriving?" | "A manager records deliveries in this company."; the Update dialog's note (§6.3) |

**Live:** the company-document listener updates the screen when a manager saves.
- An action that's turned off disappears.
- An open sheet for it stays open until Save, which then gets the message from §5.3.
- An action that's turned on appears without a reload.

**While the switches load (D-138):**
- **An employee gets no switchable action** until the company's switches have loaded, or at all if
  the company document can't be read: Add item, Duplicate, Edit, Minimum, Add custom field, Receive
  delivery, the arriving question, and the cost row once it exists.
- **No "off" line either,** such as "Ask a manager to add items." or "A manager records
  deliveries…". Add item and Edit show their loading line until it is known. So nothing appears and
  then disappears.
- **Managers are never limited** by a switch, so their screens don't wait.

### 8.3 Copy for each state

| State | Text |
|---|---|
| A switch saved | the existing "Settings saved." |
| An employee's save after it was turned off | "A manager has just turned this off for employees." |
| A tampered or other refusal | the existing permission message |
| Read-only, any action | the existing `readOnlyText` ("This company is deactivated, so …") |

## 9. Audit and Activity

- **Audit:** the existing `company.settings_updated` entry. Its metadata gains one flat key per
  changed switch, `employees_<key>: 'on' | 'off'` (an underscore, not a dot: audit metadata keys allow only letters, digits and `_`) (well within 20 keys), and "Updated the company
  settings" stays the summary.
- **Activity (managers):** one sentence per changed switch:
  - "Morgan let employees edit item details" / "Morgan stopped employees editing item details";
  - "… let employees add items" / "… stopped employees adding items"; and likewise for setting
    low-stock levels, adding custom fields and receiving deliveries.
- An employee's own actions keep their existing entries (`item.created`, `item.updated`,
  `custom_field.created`, deliveries) with the employee as actor.

## 10. Rules

**Unchanged:**
- **Writes:** every business write still goes through callables, and the rules already deny every
  client write to the company document.
- **Reads:** employees already read it.
- **Audit:** `auditLog` stays managers-only.

**The proof:**
- each slice's diff touches **nothing under `firebase/`** (shown with `git diff --stat main --
  firebase/` in each report);
- the rules suites run unchanged and pass;
- a new rules test asserts that an employee can read `settings.employees` and can't write the
  company document (both already true).

## 11. What D-131 becomes

D-131's loosening (stock levels and custom fields for every member) **is replaced by switches 3 and
4 with the same defaults (On).** Nothing changes for any company until a manager turns one off.

**To update:**
- **`matrix.ts` and its test:** five switchable capabilities, plus `edit_item_details`.
- **PRODUCT_SPEC §2:** the employee column says "✅ when the manager allows it (on by default)" or
  "(off by default)", and a row for each switch. **FR-INV-07** (custom fields by employees: switch
  4, required managers-only); **FR-PUR-04** (receiving: switch 5); **FR-INV-09** unchanged.
- **ARCHITECTURE §12:**
  - the `createItem`/`updateItem` and custom-field rows, which are still stale from D-131 ("no
    stock levels", "manager");
  - §7.3 or §3 gains the resolver.
- **SECURITY §3.3:** "Employee permissions are company switches on top of the role; the role
  still comes only from the membership; a never-switchable list".
- **DATABASE_SCHEMA §3.3:** `settings.employees`.
- **The tests in §13.**
- **`cloud-check-items.ts:426`:** still expects `STOCK_LEVELS_MANAGERS_ONLY` for an employee, which
  is stale since D-131. It becomes:
  - levels stored with switch 3 at its default;
  - refused after a manager turns it off;
  - plus lines for switches 1, 2 and 5.
- **CLOUD_DEV_RUNBOOK lines 734 and 800** (stale since D-131).

## 12. Error codes

None new. These are reused:
- `PERMISSION_DENIED` (a switch off; an employee's out-of-scope field; an employee's
  `required: true`);
- `STOCK_LEVELS_MANAGERS_ONLY` (levels with switch 3 off; the web's message becomes "A manager has
  turned off setting low-stock levels for employees.");
- `STALE_VERSION`, `ENTITLEMENT_READ_ONLY` and `ENTITLEMENT_BLOCKED`.

## 13. Tests

**Shared (unit):**
- `resolveCapability`: every switchable capability, both roles, on and off, a missing object, and
  a missing key (= the default);
- the defaults pinned;
- `hasCapability` refusing switchable capabilities at the type level (a `@ts-expect-error` test);
- the never-switchable list frozen, with no switch on any of its capabilities;
- the matrix test extended.

**Functions (unit):**
- the pipeline's provisional decision, then the switch after the company read;
- `reverifyAccessInTransaction`;
- plain `reverifyInTransaction` throwing for a switchable capability;
- `updateItem`'s field allowance;
- `createCustomField` `required` for employees.

**The battery, per switch (emulator):** for each of `createItem` (and its levels), `updateItem`,
`createCustomField`, `receiveItem`:

| Case | Expected |
|---|---|
| employee, switch on | succeeds as today |
| employee, switch off | `PERMISSION_DENIED`, nothing written, byte-identical to a role denial |
| manager, switch off | succeeds |
| employee of company B, A's switch on | `PERMISSION_DENIED` (tenancy) |
| read-only / deactivated / blocked, switch on | `ENTITLEMENT_READ_ONLY` / `_READ_ONLY` / `_BLOCKED`; switch off: `PERMISSION_DENIED` |
| the switch turned off between the pipeline and the transaction | refused in the transaction |
| employee `updateItem` with `unit`, or levels with switch 3 off | `PERMISSION_DENIED` / `STOCK_LEVELS_MANAGERS_ONLY`, nothing written |
| employee `createCustomField` with `required: true`, switch 4 on | `PERMISSION_DENIED` |

**`updateCompanySettings`:**
- manager saves the switches;
- employee refused;
- stale version;
- read-only refused;
- the audit metadata.

**Tenant isolation:**
- `managerOnly` becomes `access: 'all' | 'manager' | { switch }`;
- the coverage guard ties it to the matrix;
- each switchable operation is run as an employee with its switch on and off;
- the "byte-identical denial" test includes a switch-off denial.

**Entitlement contract:** unchanged classes; the new capability covered.

**Rules:** unchanged suites, plus the read/write test in §10.

**Web (component):**
- every hidden or shown state in §8.2, on and off;
- the live flip (an action disappears; an open sheet's Save gets the message);
- the Settings section, with switch 3's note;
- Activity's sentences.

**E2E journey 23,** at 390 and 1280 px, light and dark:
- a manager and an employee in two browser contexts;
- defaults: the employee adds an item with levels, adds a custom field and receives a delivery;
  there is no Edit;
- the manager turns Edit on, and the employee's Edit appears without a reload; the employee edits
  the name and supplier; the manager sees "Updated" in History and the Activity sentence;
- the manager turns Add items and Receive off: Add item, Duplicate and Receive disappear; the
  Update dialog shows the on-order note;
- an employee's open Edit sheet, saved after Edit is turned off, gets the message;
- in a deactivated company, the section and the actions are off, with the reason.

**Mutation checks** (each must be caught; any that survive get reported):
1. A switch ignored in one callable (each of the four, separately).
2. A default flipped (each of the five).
3. An employee can save the switches (`updateCompanySettings` capability loosened).
4. A never-switchable capability given a switch, or given to employees.
5. `required: true` allowed for an employee.
6. `unit` allowed in an employee's `updateItem`; levels allowed with switch 3 off on an edit.
7. The transaction re-check uses plain `reverifyInTransaction` (the switch skipped mid-flip).
8. A manager limited by a switch.
9. A switch-off denial with its own code or message (a leak).
10. A missing `settings.employees` read as "all off" instead of the defaults.
11. The web showing an action whose switch is off; the Update dialog asking the arriving question
    with switch 5 off.

## 14. What stays the same

- The membership document is the only source of role.
- The rules, the indexes and every manager power stay as they are.
- Entitlement classes don't change.
- The never-switchable list stays manager-only.
- Update, Report low stock, Follow up and Withdraw stay for every member.
- Photos stay every member's (D-094).
- Nothing changes for any company until a manager changes a switch.

## 15. Slice plan

| Slice | What | Days |
|---|---|---|
| 1 | **Server and the shared reader:** the optional `settings.employees` in the schemas, with nothing writing it; the defaults and `resolveCapability`; the matrix kinds and the typed `hasCapability`; the pipeline change and `reverifyAccessInTransaction` in every write service; the switches in `createItem`, `updateItem` (the employee path), `createCustomField` (`required` managers-only) and `receiveItem`; the battery, tenant-isolation and contract updates; `cloud-check-items` fixed. **Owner deploy: functions and web, both,** before slice 2 (§4's hazard). | 3 |
| 2 | **The writer:** `updateCompanySettings` gains `employees`, with audit metadata; the Settings section; Activity's sentences. Tests. **Owner deploy:** functions, then web. | 2 |
| 3 | **Employee screens:** the hide/show rules from the live listener (Items header, floating +, Duplicate, dashboard, item page Edit, the item form's levels and Add custom field, Receive delivery, the Restock card, the Update dialog's note); the employee Edit form (§3's fields only); the stale-save message. Component tests. Web only. | 3 |
| 4 | **E2E journey 23,** screenshots, the runbook section and the cloud-check lines, by-hand phone checks; PRODUCT_SPEC, ARCHITECTURE, SECURITY and DATABASE_SCHEMA. | 1.5 |

**Total: about 9.5 working days.**

**Owner steps:**
- deploys only, in the order above;
- **no rules, indexes or config;**
- no bucket or IAM change;
- after slice 4's deploy, the updated `cloud-check-items` and the runbook's by-hand checks.

## 16. The owner's answers (2026-10-31, D-135)

**All 14 recommendations are accepted as written:**
- **Q5:** switch 4 stays On.
- **Q13:** D-131 is assumed not deployed, so slice 1 is its first deploy.
- **Q1:** D-134 is recorded, and its server fix (employees can't send `required: true`) is part of
  slice 1. There is no separate D-134 slice.
- **No config changes at all:** in particular, no rate-limit key for `createCustomField`.

1. **D-134 isn't in DECISIONS.md** (main and origin/main both end at D-133). The prompt cites it for
   "required fields stay manager-only". **Recommended:** record that rule as **D-134** now, since
   it's a server fix needed whatever happens to this note: today an employee can send
   `required: true` and the server accepts it. This note becomes **D-135**. If another session
   already holds D-134 for something else, both move up by one.
2. **Photos and switch 2.** **Recommended:** leave photos every member's (D-094), not under the edit
   switch. A photo helps everyone find the item, and today's behaviour doesn't change.
3. **Order link under switch 2.** **Recommended:** yes, it's a detail (amends D-097). Its value
   stays out of audit and Activity as today.
4. **Levels on an existing item.** **Recommended:** an employee needs **both** switch 2 and switch 3.
   Switch 3 alone keeps D-131's meaning (new items only).
5. **Switch 4's default.** **Recommended:** **On**, matching today (D-131), with required fields
   manager-only (Q1). Choose Off if you'd rather fields stay a manager's choice by default. The
   25-active cap can be used up by employees, and only managers can archive fields.
6. **Categories.** Employees create categories today from the item form (`create_categories`,
   D-077). **Recommended:** keep that as it is, not switchable. It's only reachable from the add
   and edit forms, which the switches already gate.
7. **Receive off and the Update dialog.** **Recommended:** don't block the increase; show the note
   from §6.3 so the employee tells a manager. Blocking stock changes would break "everyone can
   always update quantities".
8. **Should employees see the switches?** **Recommended:** no. Settings stays managers-only, and
   the explaining lines in §8.2 cover what employees need. This can be revisited later if
   employees ask "why can't I…".
9. **Withdraw report.** The prompt lists "orders and cancels" as manager-only. A reporter's own
   **Withdraw report** (pending reports) is every member's today (D-125). **Recommended:** it stays
   every member's and isn't switchable. "Cancel order" (ordered) stays managers only.
10. **Hidden or disabled.** **Recommended:** hidden, with the explaining lines in §8.2, as
    manager-only actions are today. Disabled-with-reason stays for read-only companies, which are
    temporary.
11. **Duplicate follows switch 1.** **Recommended:** yes. A copy is an add, and it goes through
    `createItem`.
12. **Per-employee switches.** **Recommended:** not now (Option B). The resolver takes the
    switches as one input, so a later per-member override could be added without changing any
    callable.
13. **Is D-131 deployed to `pilotbin-dev`?** There's no runbook section for it, so I can't tell.
    **Recommended:** if it isn't, deploy slice 1 instead of D-131 alone. The behaviour is the
    same, and `cloud-check-items` is fixed in slice 1.
14. **Two refusals at once** (a switch off *and* the company read-only). **Recommended:** the
    server answers `PERMISSION_DENIED` (permission is decided first, as today), and the screen
    shows the read-only reason, since that applies to everyone.
