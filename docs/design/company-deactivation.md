# Deactivating and reactivating a company: design note (for review)

Status: **approved 2026-10-28 with every recommended answer; recorded as D-120.** Slice A (server) deployed; slice B (web) built.
Delete stays Phase 8 (IMPLEMENTATION_PLAN), and nothing here blocks it.

## 1. The approved behaviour

- Any manager of the company can deactivate it. Employees never see the action.
- While deactivated, the company is **read-only for everyone** and **hidden from the company list**.
- A manager reactivates it from a **"Show deactivated companies"** link on the company list.
- Deletion (permanent after a grace period) is Phase 8: not built here, not blocked.

## 2. Where the status lives, and how the resolver treats it

**Recommendation: on the company document, as its lifecycle status.** `companies/{cid}.status` is
already `'active' | 'deletion_pending'` (Phase 8 uses the second). Add `'deactivated'`, plus who
did it and when:

```ts
status: z.enum(['active', 'deactivated', 'deletion_pending']),
deactivation: z.strictObject({ by: uidSchema, byName: displayNameSchema, at: timestampSchema }).optional(),
```

Why there and not on the subscription:

- **Lifecycle, not billing.** The subscription is about payment, and Stripe webhooks (Phase 11)
  will own `status` there. Deactivation is the company's own choice and must survive a webhook.
  Suspension (D-069) shows the cost of putting it on the subscription: it had to save
  `suspendedFromStatus` to undo itself.
- **Phase 8 needs it anyway.** Deletion's `deletion_pending` already lives on the company status,
  so the resolver must read that status in Phase 8 regardless. Deactivate first, and that
  plumbing is in place for delete: deactivated → deletion_pending → (cancel) → deactivated.
- **Members can already read it.** The company document is readable by every active member, and
  the shell already listens to it for the header. So the UI knows at once, with no extra read.

**The resolver.** `resolveAccessMode` stays a pure function and gains one input,
`companyStatus`, applied before the subscription:

| Company status | Subscription | Access mode |
|---|---|---|
| `active` | as today | as today |
| `deactivated` | `suspended` | `blocked` (suspension wins) |
| `deactivated` | anything else | **`read_only`** |
| `deletion_pending` | any | Phase 8 decides (likely `blocked` except export and account) |

This reuses the read-only machinery whole:
- `write` operations are refused with `ENTITLEMENT_READ_ONLY`;
- `read`, `export` and `account` still run;
- every page's existing read-only state (buttons off, with why) applies unchanged.

**Cost.** `assertEntitlement` reads the company document as well as the subscription, in one
`getAll`, so there is **+1 read per entitlement check**. That is +1 for the wrapper and +1 again
inside a write transaction, so +2 per write callable. `getEntitlement` likewise reads one more
document. Writes are few, so the cost is small. The alternative (the status on the subscription
too) saves those reads but brings back the billing conflict above; see question 1.

**Why the company is read-only, in words.** Today every read-only message says "Your trial has
ended, so …" (10 places in `apps/web/features`). A deactivated company must not say that:
- `getEntitlement` adds `readOnlyReason: 'trial' | 'billing' | 'deactivated'`, derived in the same
  resolver;
- the web gets one `readOnlyText(reason, action)` helper, so each message names the right cause
  ("This company is deactivated, so stock changes are turned off.");
- this is the largest UI change in the slice.

## 3. The company list and the memberships mirror

- **Mirror field.** `users/{uid}/memberships/{cid}` gains `companyStatus: 'active' | 'deactivated'`
  (optional; missing means `active`, so no migration).
- **Fan-out.** Deactivate and reactivate update every active member's mirror in the same
  transaction, exactly as `updateCompany` already does for the company name (at most 50 members on
  the largest plan, far under 500 writes). `acceptInvite` copies it too.
- **The list (`/companies/`).** It already reads the person's memberships with one listener and
  filters on the client: deactivated companies are left out. **No query, index or rule change.**
- **"Show deactivated companies (N)".** Shown under the list **only to someone who manages at
  least one deactivated company**. It reveals them in their own section, each marked
  "Deactivated" with **Reactivate** and **Open**. Employees never see the link (question 3).
- **Landing.** Today a person with one company lands straight in it (D-117: on Home). Deactivated
  companies don't count for that:
  - with only deactivated companies, a manager gets the company list (empty state plus the link);
  - an employee gets "Your company has been deactivated. Ask a manager if you need it back.";
  - `lastCompanyId` pointing at a deactivated company is ignored.
- **An employee opening it by address.** They are still an active member, so `CompanyGate` lets
  them in and the rules let them read. The company is read-only with a banner: "This company is
  deactivated. You can view it; changes are turned off." There is no Reactivate for them. (If
  you'd rather employees can't open it at all, the gate shows only that notice; see question 3.)

## 4. What a manager sees and can do while it is deactivated

- **Banner on every page** (the trial banner's place, D-065): "Harbour Lights was deactivated by
  Morgan Manager on Tue 28 Oct. Changes are turned off for everyone." with **Reactivate**.
- **Everything read-only:** items, stock, catalog, settings, confirm requests, photos. The existing
  off-with-why states apply, with the deactivation wording.
- **Still allowed (class `account` or `read`):** viewing everything and Activity; removing members,
  revoking invites and leaving, as in a blocked company (D-067 decision 1); export when Phase 8
  brings it.
  - **Not allowed:** inviting (a `write`), and accepting an existing invite (refused with a plain
    message; question 6).
- **Settings → "Deactivate company"** (danger zone, managers only) when active; **Reactivate** when
  deactivated.
- **The bell:** its counts still show (they're reads), but nothing can be acted on. I propose hiding
  it while deactivated (question 7).

## 5. Callables

| | `deactivateCompany` | `reactivateCompany` |
|---|---|---|
| Who | managers (`manage_settings`, or a new `manage_company_lifecycle` capability) | the same |
| Class | `account`: allowed in `full` and `read_only` (a trial-expired company can be deactivated) | `account` |
| Refused | `ENTITLEMENT_BLOCKED` when suspended; `COMPANY_DELETION_PENDING` in Phase 8 | the same |
| Input | `{ companyId, confirmName? }` (§6) | `{ companyId }` |
| Idempotent | by state: already deactivated → `{ changed: false }`, nothing written | already active → `{ changed: false }` |
| Recent sign-in (D-064) | recommended **no** (it's reversible); see §6 | no |
| Transaction | company status and `deactivation`, `version + 1`, the `accessMode` hint from the resolver, every active member's mirror, audit, event | the reverse |

- **Audit** (company log, actor the manager):
  - `company.deactivated` and `company.reactivated`;
  - metadata: none beyond the actor (no reason field; question 5).
- **Events:** `companies/{cid}/events/company_deactivated_<ms>` and `…company_reactivated_<ms>`,
  for the Phase 9 dispatcher. Nothing sends today.
- **Other managers.** They find out from the banner, the audit entry in Activity, and the list. No
  email or push until Phase 9 (question 4).
- **Concurrency.** Two managers deactivating at once write once (state check in the transaction).
  Deactivate racing reactivate ends in whichever commits last; both are audited. A write callable
  already mid-transaction re-checks entitlement inside it (D-059), so it can't slip through after
  a deactivation commits.

## 6. Typed company name vs a plain confirm dialog

| | Typed name ("Type Harbour Lights to confirm") | Plain confirm dialog |
|---|---|---|
| Protects against | a mis-tap, and acting on the wrong company (you must read its name) | a mis-tap |
| Fits | irreversible actions (GitHub, Stripe); our Phase 8 delete (typed name + recent sign-in, PRODUCT_SPEC) | reversible actions (our Delete item, D-119) |
| Cost of a mistake here | none lasting: any manager reactivates in two taps, nothing is lost | the same |
| Friction | high on phones (typing exact case and spaces); accessibility: one more field, error states | one tap after reading the consequences |
| Server work | the callable compares a normalised name (NFKC, trim, case-fold) and refuses `NAME_MISMATCH` | none |
| Risk of training users | if a reversible action asks for a typed name, the typed name means less on delete | keeps the typed name meaningful for delete |

**Recommendation: a plain confirm dialog** that names the company and says what happens:

> **Deactivate Harbour Lights?** Everyone loses the ability to make changes, and it leaves the
> company list. Nothing is deleted. Any manager can reactivate it from "Show deactivated
> companies".

Keep the typed name and recent sign-in for Phase 8's delete. If you prefer the typed name, it is
a small addition: the input field, the callable check and two tests.

## 7. Rules, indexes, functions; deploy order

- **Rules: no change.** The company document and the mirrors are already readable by the right
  people, and nobody writes them from a client.
- **Indexes: none.** The list filters on the client; the sweep's query is unchanged.
- **Shared schemas:**
  - `companyDocSchema`: the new status value and `deactivation`;
  - `membershipMirrorDocSchema`: `companyStatus`, optional;
  - the resolver's new input;
  - `getEntitlement`'s `readOnlyReason`.
- **Functions:**
  - new: `deactivateCompany`, `reactivateCompany`, added to the operation manifest;
  - changed: `assertEntitlement`/`reverifyEntitlementInTransaction` (read the company too),
    `getEntitlement`, `acceptInvite` (copy the status, refuse while deactivated), `createCompany`
    (writes `companyStatus: 'active'` into the mirror, optional anyway);
  - `sweepTrials` unchanged (§8).
- **Deploy order:**
  1. **Functions** (all at once, so no old function meets a `deactivated` company).
  2. **Web** (the list filter, the banner, the reason-aware messages, Settings).
  3. **The cloud check** (§9).

  Old web clients never meet the new mirror field before step 2: only the new callables write it,
  and only the new web, or the cloud check after it, calls them.

## 8. Limits, trials, billing, `sweepTrials`

- **Company slot (D-057, `maxCompaniesPerUser`):** a deactivated company **still counts**; only a
  deletion request returns the slot (Phase 8). Otherwise deactivate-and-create would bypass the
  cap (question 8).
- **Trial:** the clock **keeps running**. Deactivating doesn't pause or extend it, so it can't be
  used to bank trial days. Reactivating after the trial ended gives a read-only company (the trial
  banner says why).
- **Billing (Phase 11):** deactivation changes nothing in billing today. When Stripe arrives,
  deactivating a paid company should probably offer "cancel at period end", but that’s Phase 11’s
  call (question 9). Stripe webhooks never touch the company's lifecycle status.
- **Plan limits:** unchanged. Items and members keep counting (nothing is archived or removed).
- **`sweepTrials`:** unchanged. It still flips a deactivated company's trial to `trial_expired`
  (status, audit, event), which keeps the record true. The Phase 9 dispatcher should skip trial
  events for a deactivated company (noted for Phase 9).
- **Operator scripts:** `suspend-company` still works on a deactivated company (blocked wins);
  `unsuspend-company` restores the subscription, and the company stays deactivated.

## 9. Tests and cloud-check lines

- **Shared:** the resolver table above (each status × deactivated; suspension wins); the mirror
  schema with and without the field; `readOnlyReason`.
- **Functions (the standard battery, ARCHITECTURE §12):**
  - roles: an employee, a removed member and an outsider get `PERMISSION_DENIED`;
  - classes: works when read-only, refused when suspended;
  - idempotency by state;
  - audit and event written once;
  - every active member's mirror updated (removed members' not);
  - concurrent deactivate/deactivate and deactivate/reactivate;
  - an in-flight write refused after deactivation;
  - `acceptInvite` refused while deactivated;
  - Phase 8 hook: refused when `deletion_pending`.
- **Emulator:** each write class refused while deactivated (one per feature: items, stock, catalog,
  settings, confirm, photos); reads still allowed; reactivation restores them.
- **Web:**
  - the list hides it;
  - the link shows only for a manager of a deactivated company, with Reactivate there;
  - the landing rules;
  - the banner for both roles;
  - reason-aware read-only messages;
  - Settings' Deactivate with its confirm dialog and focus;
  - the employee who opens it by address.
- **E2E:** a manager deactivates, the employee's list loses it and their address view is
  read-only, another manager reactivates from "Show deactivated companies"; phone and desktop,
  light and dark.
- **Cloud check** (new `cloud-check-lifecycle`, guarded to `pilotbin-dev` and its own test company,
  like the trials check):
  1. Deactivate: `changed`, audit entry, event, both test users' mirrors `deactivated`.
  2. Entitlement read-only for both users, with reason `deactivated`.
  3. A write (`adjustStock`) refused with `ENTITLEMENT_READ_ONLY`; a read allowed.
  4. Deactivate again: `changed: false`.
  5. Reactivate: full again, mirrors `active`, audit entry.
  6. The employee's deactivate refused with `PERMISSION_DENIED`.

## 10. Effort

One slice of moderate size: the resolver and wrapper change (small, but every write path relies on
it), two callables, the mirror fan-out, the list and landing, the reason-aware messages (the largest
part), Settings and the banner. No dependency.

## 11. Questions

1. **Where the status lives:** on the company document, with +1 read per entitlement check
   (recommended)? Or on the subscription, with no extra read but sharing a document with billing?
2. **Confirmation:** a plain confirm dialog (recommended), or a typed company name? And a recent
   sign-in (D-064) for deactivate: no (recommended), or yes?
3. **Employees:**
   - should they be able to open a deactivated company by its address, read-only (recommended, and
     what "read-only for everyone" suggests)? Or see only a notice?
   - should "Show deactivated companies" stay hidden from them (recommended)?
4. **Telling the other managers:** the banner, Activity and the event now, and an in-app or email
   notice in Phase 9 (recommended)? Or something sooner?
5. **A reason:** should deactivation ask for an optional reason, shown in Activity? Recommended no
   (free text in the audit log is avoided elsewhere, D-086).
6. **Pending invites:** keep them and refuse acceptance while deactivated (recommended), or revoke
   them all on deactivation?
7. **The bell** while deactivated: hide it (recommended), or keep showing counts that can't be
   acted on?
8. **Company slot:** a deactivated company keeps counting toward `maxCompaniesPerUser`
   (recommended)?
9. **Billing:** leave to Phase 11, with a note in the confirm dialog once paid plans exist
   (recommended)?
10. **Open confirm requests:** leave them open (recommended: they can't be answered while
    read-only, and they return on reactivation), or cancel them on deactivation?
11. **Wording:** "Deactivate" / "Reactivate", and the list link "Show deactivated companies (N)":
    as written?
