# Design note: Premium covers up to 3 companies (D-200)

Status: **approved and built (owner, 2026-11-16).** What changed while building: the deletion tool doesn't list the included companies in its dry run (they become read-only at the fence); one limit message covers both refusals. Read with
[stripe-billing.md](stripe-billing.md) (D-178), D-057 (trial claims and the company slot), D-106
(who may create a company) and D-169 (the closed beta).

---

## 1. What the owner asked for

- **Premium:** a manager of a Premium company may create **up to 2 more companies**, so **3 in
  all** under one Premium subscription. The extra companies are **included in Premium**: no
  subscription and no trial of their own, full access, Premium's limits each.
- **Starter, Ultra, a trial, or no plan:** **1 company** per person (the company they created).
  Joining others by invitation is unaffected.
- **Who counts:** any **active manager** of a company whose subscription is Premium and active,
  or past due within its grace period.
- **When Premium ends** (cancelled, ended after failed payments, or changed to Ultra or Starter):
  the extra companies stay, with their data, but become **read-only** (export still works) until
  Premium is back or they subscribe on their own. Nothing is deleted.

## 2. The idea: a covered company carries a copy of its sponsor's subscription

Every access decision reads only the company's own `billing/subscription`. That covers callables
(`checkCompanyAccess`), plan limits (`readPlanLimits`), `getEntitlement`, the `accessMode` hint
the rules read, and `sweepTrials`. So a covered company gets a **copy** of the Premium company's
(the **sponsor's**) subscription state, written by the server wherever the sponsor's is written.
Nothing that *checks* access changes; only the writers of billing do.

- **Sponsor** `billing/subscription` gains `covers: string[]` (0–2 company IDs).
- **Covered** `billing/subscription` gains `coveredBy: <sponsor company ID>`, with
  `provider: 'none'`, and copies of the sponsor's:
  - `status`, `planId` (`premium`), `planInterval`, `currency`;
  - `currentPeriodStart`, `currentPeriodEnd`, `cancelAtPeriodEnd`, `canceledAt`;
  - `graceEndsAt`, `lastPaymentFailureAt`.
- **The covered company's `accessMode`** (the company document's hint) is resolved from that copy,
  as for any company.
- **Kept on each company:** its own trial fields, `limitOverrides`, and an operator's
  **suspension**. Suspending the sponsor doesn't suspend the companies it covers; the operator
  suspends each one.

## 3. Creating a company (`createCompany`)

In the same transaction as today, after D-106 and D-169:

1. **Count** the companies this person created (`companiesCreatedCount`). With no other company,
   it's 0 and creation goes on as today (trial and all).
2. **Otherwise, look for a sponsor.** Read the person's active **manager** memberships and their
   companies' subscriptions, at most 20; one reads the mirror with `role == manager`. A sponsor
   is a company whose subscription has:
   - `planId == 'premium'`;
   - status `active`, or `past_due` within its grace;
   - not suspended;
   - fewer than 2 entries in `covers`.

   The oldest such company is chosen.
3. **A sponsor found:**
   - the new company is created **covered**: the copy of §2, no trial, `accessMode: full`;
   - its ID is added to the sponsor's `covers`;
   - the trial claim isn't touched;
   - one audit entry each in the sponsor and the new company ("included in Premium of …").
4. **No sponsor:** `COMPANY_LIMIT_REACHED`, with a reason the app shows:
   - for a non-Premium manager: "Your plan includes one company. Premium includes up to 3.";
   - when every Premium company they manage already covers 2: "Premium includes up to 3
     companies, and yours has 3."
5. **The cap:** `maxCompaniesPerUser` becomes **1** (seed and production config). It now limits
   only companies created *without* a sponsor. People who already made more keep them.

## 4. When the sponsor's subscription changes (`stripeWebhook`)

In the webhook's transaction:
1. Read the sponsor's `covers`, and each covered company's document and subscription (at most 2).
2. Write the sponsor as today.
3. Write each covered company's copy and `accessMode` from the new state:
   - **Still Premium**, active or past due: the copy follows (renewal dates, the grace period,
     cancel-at-period-end).
   - **No longer Premium:** the copy says `canceled`, `planId: 'premium'` kept, ended now. The
     company is read-only with reason `billing`.

     This covers:
     - cancelled or ended: Stripe's `canceled`;
     - unpaid;
     - a plan change to Ultra or Starter, applied by Stripe at the period's end.
   - **Premium again** (resubscribed, or upgraded back): `covers` was kept, so the copies are
     active again.

Covered companies never get their own Stripe events. A covered company whose own subscription
starts (it subscribed itself, §6) is **uncovered**:
- `coveredBy` is removed;
- it leaves the sponsor's `covers`;
- its slot is free again.

## 5. The scheduled downgrade notice (D-196)

On the sponsor's Billing page, while a change away from Premium is scheduled, the notice adds:
"Your other 2 companies become read-only then: X, Y."

## 6. A covered company's Billing page

- **While covered and Premium is active:** "Included in Premium, through **{sponsor name}**." A
  manager of the sponsor sees a link to its Billing page. No plan cards and no Subscribe:
  `createCheckoutSession` refuses a covered company whose copy is active (`ALREADY_COVERED`).
- **When the copy says Premium ended:** the usual plan cards and Subscribe, so it can pay on its
  own (§4's uncovering). Or it waits for Premium to come back.

## 7. Deletion (operator tools, D-177)

- **Deleting a covered company:** it leaves its sponsor's `covers` (a free slot), and the creator's
  `companiesCreatedCount` goes down as today.
- **Deleting a sponsor:** its covered companies stay, with their copy set to `canceled`, which
  makes them read-only. `coveredBy` is kept. The operator tool's dry run lists them.

## 8. Words

- **Pricing page and plan cards:** Premium gains "Up to 3 companies"; Starter and Ultra "1
  company".
- **Terms, "Paid plans":** "Premium includes up to 3 companies, each with Premium's limits. If a
  company's Premium plan ends, the companies it included become read-only until it's back or they
  subscribe themselves." (The legal draft of D-199 gains this sentence, in the same release.)

## 9. Tests

- **Shared:** the copy mapping (each status, Premium and not), and the sponsor choice (order,
  grace, suspended, full).
- **`createCompany`:**
  - first company as today;
  - second without Premium refused;
  - with Premium, covered and full access, with no trial claim used;
  - the third covered;
  - the fourth refused;
  - two creations at once take one slot each, never three (emulator race);
  - an employee-only caller still refused first.
- **Webhook:**
  - renewal and grace copied;
  - cancel, unpaid and downgrade make the covered companies read-only;
  - resubscribe restores them;
  - a covered company subscribing itself is uncovered;
  - a sponsor event with a covered company deleted meanwhile.
- **Rules and emulator:** the covered company's members get the same reads and writes as Premium.
  `covers` and `coveredBy` can't be written by a client.
- **Deletion tools:** both cases of §7.
- **E2E:** a Premium manager creates a second company: full access, its Billing page says
  "Included in Premium". After cancelling, both read-only.

## 10. Rollout

Functions, then the web app. No index change: the mirror query uses the existing membership
mirror. Rules change only by adding `covers` and `coveredBy` to the fields clients can't write,
since the billing subcollection is already server-only.

Config: `maxCompaniesPerUser` → 1 in `pilotbin-prod` and `pilotbin-dev` (one field, by hand).

**Size:** about 2–3 days.

**Order against D-199:** this goes in the same legal release (the Terms sentence) or a later one
that moves `TERMS_VERSION` again. Recommended: build this first, then release D-198, D-199 and
D-200 together, so customers agree to the Terms once.

## 11. Open points (defaults proposed)

1. **A Premium company created by someone else:** its other managers may use its slots too (the
   owner's answer 2). The slots belong to the subscription, not to a person.
2. **Moving a company to another sponsor, or making an existing company covered:** not in this
   version. Only companies created under Premium are covered. An existing trial or paid company
   stays as it is.
3. **Monthly versus yearly:** both count as Premium.
