# Paid subscriptions with Stripe (D-178)

Status: **Approved (owner, 2026-11-10, D-178) with the answers in §25. Slices 1–3 built, test mode only; slices 4–6 not built.** What changed while building is in §25.
Related: ARCHITECTURE §7 (entitlement, the §7.4 Stripe sketch this note replaces) · DATABASE_SCHEMA
§3.7, §3.26 · SECURITY §7, §9 · DECISIONS D-006, D-016, D-017, D-018, D-057, D-059, D-061, D-065,
D-069, D-120, D-177 · IMPLEMENTATION_PLAN Phase 11 · docs/design/deletion-tools.md ·
docs/design/company-deactivation.md (question 9) · RELEASE_RUNBOOK §4.

Launch target: end of November 2026, open sign-up, Canadian business (Ontario), prices in CAD.

---

## 1. What this adds, and what it doesn't

**Adds:**
- A manager subscribes their company on a Stripe-hosted Checkout page.
- A manager changes plan, updates the card, cancels and sees invoices in the Stripe Customer
  Portal.
- A webhook keeps `billing/subscription` in step with Stripe.
- A billing page in the app.

**Never:** card data in our code, servers, logs or Firestore. We hold only Stripe's opaque IDs
(customer, subscription, price) and the state the resolver needs.

**Unchanged:**
- The resolver (`resolveAccessMode`, ARCHITECTURE §7.2): its table already covers `active`,
  `past_due`, `canceled` and `suspended`.
- The operation classes (`billing` is allowed in `full` and `read_only`).
- The trial (D-057) and `sweepTrials`.
- Lapse never deletes data (D-018).

**Not in this design:**
- coupons and promotion codes;
- per-seat pricing;
- multi-currency;
- invoicing by bank transfer;
- usage-based billing;
- our own billing emails (Stripe sends them, §12);
- history-retention limits (the site says "planned"; nothing enforces them, §3).

## 2. What exists today (read from the repo)

| Piece | Where | State |
|---|---|---|
| `billing/subscription` schema | `packages/shared/src/schemas/documents.ts` (`subscriptionDocSchema`) | Has the Stripe fields: `provider: 'none' \| 'stripe'`, `providerCustomerId`, `providerSubscriptionId`, `currentPeriodStart/End`, `cancelAtPeriodEnd`, `canceledAt`, `graceEndsAt`, `lastPaymentFailureAt`, `lastProviderEventId/At`, `suspendedFromStatus`. Nothing writes the Stripe fields yet. |
| Plan schema | same file (`planDocSchema`) | `stripe?: { productId, priceIds: { monthly, yearly } }` exists, unused. |
| Plans seeded | `scripts/seed/config.json` | `trial` (active: 500 items, 10 members); `starter` (inactive placeholder: 2,000 / 10); `business` (inactive placeholder). None matches the site. |
| Config | same | `graceDays: 7`, `webhookToleranceHours: 72`, `trialDays: 30`, `repeatTrialDays: 0`. |
| Resolver | `packages/shared/src/entitlement` | Done (D-059, D-120). A read-only result says `trial`, `billing` or `deactivated`. |
| `getEntitlement` | `functions/src/features/entitlement` | Every member gets mode, reason, status, trial end and the banner flag; managers also get plan limits and member usage. |
| `sweepTrials` | `functions/src/features/trials` | Hourly. Moves `trialing` past `trialEndsAt` to `trial_expired`, with the hint, a `system` audit entry and an event. Never touches the plan or data. |
| Limits | `assertWithinLimit` in items, imports, invites | Over a limit, **adding** is refused (`PLAN_LIMIT_EXCEEDED`); existing items and members keep working. |
| Rules | `firebase/firestore.rules` | `billing/subscription`: managers read, no client writes. |
| Hosting headers | `firebase.json` | `Permissions-Policy … payment=()`. That doesn't matter here: Checkout and the Portal are full-page redirects to stripe.com, not embedded. |
| Site | `apps/site/src/index.html` | Three plans, monthly/yearly toggle. The buttons go to "#waitlist". It says **"Prices in USD"** (lines 1320, 1842, 2667) and "Pricing is confirmed before launch". The terms say "Billing hasn't started" (line 4313). |

## 3. Plans, prices and limits (read from the repo, not retyped from memory)

Source: `apps/site/src/index.html`.
- Home plan cards: lines 1043–1300.
- Pricing page cards: lines 1851–2404.
- Compare table: lines 2683–2760.
- FAQ: lines 2800–2840.
- Ultra's members: `apps/site/site.config.mjs` (`ULTRA_MEMBERS`).
- Trial: `scripts/seed/config.json`, and the FAQ.

| | Starter | Ultra | Premium |
|---|---|---|---|
| Monthly | $29 / month | $49 / month | $79 / month |
| Yearly | $288 / year (shown as $24 / month) | $492 / year ($41 / month) | $792 / year ($66 / month) |
| Unique items | 200 | 500 | 2,000 |
| Team members | 1–3 | "Up to 9" (`ULTRA_MEMBERS`; the comment says the owner confirms 5 or 9) | "10+" |
| Activity history | 3 months (planned) | 1 year (planned) | 2 years (planned) |
| Only on this plan | — | priority email support (planned) | Zoom support, third-party scanners, low-stock SMS (all planned) |

**Trial:**
- 30 days (`trialDays`), up to 500 items and 10 members (`plans/trial`, and the FAQ).
- No card.
- One per person (D-057); a repeat gets `repeatTrialDays` (0).

**Two conflicts with the brief, for the owner (§20 Q1, Q2):**
- The site says **USD**; the brief says **CAD**.
- Premium's "10+" members and Ultra's "5 or 9" are not numbers we can enforce.

**Seeded as plan documents (D-016), once confirmed.** `plans/starter` is reused; `plans/ultra` and
`plans/premium` are new; the `business` placeholder stays inactive.

| planId | `maxItems` | `maxMembers` | other limits |
|---|---|---|---|
| `starter` | 200 | 3 | as `trial` |
| `ultra` | 500 | 9 (Q2) | as `trial` |
| `premium` | 2,000 | 25 (Q2) | as `trial` |

`maxMembers` counts active members plus pending invites (D-061).

**History limits are not enforced at launch.** The site already says "planned" for them, and
nothing in the schema holds them.

## 4. The shape

```
Manager (app)                      Cloud Functions (northamerica-northeast2)         Stripe
─────────────                      ────────────────────────────────────────         ──────
Billing page ── createCheckoutSession ──▶ create/reuse Customer ─────────────────▶ Customer
             ◀── { url } ───────────────  create Checkout Session ───────────────▶ Checkout page
browser ──────────────────────────────────────────────────────────────────────────▶ pays (card, 3DS)
             ◀────────────── redirect to /c/billing/?checkout=done ◀───────────────
                                        stripeWebhook (public, signed) ◀──────────── events
                                          verify ─ dedupe ─ fetch subscription ────▶ (API read)
                                          one transaction: billing/subscription,
                                          billingEvents, audit, accessMode hint
Billing page ◀── live listener on billing/subscription (managers may read it)
Billing page ── createPortalSession ───▶ portal session ─────────────────────────▶ Customer Portal
```

**The rules:**
- The webhook is the **only** writer of Stripe state. The return to `/c/billing/` only shows
  "Payment received, updating…" until the listener sees the change. Stripe's own guidance:
  fulfilment must not depend on the customer reaching the success page.
- **Managers only:**
  - a new capability, `manage_billing`, held only by managers;
  - both callables are class `billing`: allowed in `full` and `read_only`, refused in `blocked`;
  - both require a recent sign-in (`recentSignInMinutes`), which SECURITY §1 already lists as
    "still to come" for billing management.

## 5. Stripe set-up: environments, catalogue, API version

**Environments.**
- `pilotbin-dev` (and staging, which uses dev's functions, D-149) uses a **Stripe sandbox**.
  Stripe's docs now recommend general sandboxes over the legacy test mode for new integrations,
  because test mode shares settings with live.
- `pilotbin-prod` uses **live mode**.
- Keys, webhook secrets and IDs are separate per environment, and nothing is shared.

**One product, six prices.** Stripe's portal can delay a downgrade to the end of the period
only between prices of the **same product** ("You can only downgrade at the end of a billing period
between prices that have the same product", docs.stripe.com/customer-management/configure-portal).
So the catalogue is:
- **one** product, "Pilotbin";
- **six** recurring prices in **CAD**, tax-exclusive. Each has a lookup key for people to read:
  `starter_monthly`, `starter_yearly`, `ultra_monthly`, `ultra_yearly`, `premium_monthly`,
  `premium_yearly`;
- each price's nickname names its plan.

**Created by the owner in the Dashboard, not by a script.**
- Six prices, once per environment: a script would need a Stripe secret key on a laptop. That is
  exactly the kind of long-lived key we avoid (SECURITY §7).
- **IDs into Firestore:**
  - A new audited operator command, `pnpm operator set-plan-stripe --project <id> --file <ids.json>
    [--apply]`, writes the product ID, the price IDs and the display amounts into
    `plans/{starter,ultra,premium}.stripe`. It works like `extend-trial`: IAM credentials, the
    project allowlist, a dry run by default, and `operatorAuditLog`.
  - The JSON holds IDs only, which aren't secret. It is never committed.
- **Price → plan mapping:** the webhook maps a price ID to `{ planId, interval }` from those three
  documents (read in the transaction), so the mapping is data (D-016), not code.

**Display amounts.**
- Each plan document carries `{ amountCents, currency: 'cad' }` per interval, for the billing page.
- Stripe's Checkout page always shows the authoritative price before anyone pays.
- The runbook's dev and prod checks compare the six amounts in Stripe with the plan documents and
  the site.

**API version.**
- The functions pin `apiVersion` explicitly, so an SDK bump can't change behaviour.
- Use the version current when slice 1 is built. Today Stripe's changelog lists `2026-10-28.endive`
  as the latest.
- The webhook endpoint is created with the same version, so event payloads match.
- To verify when building: in recent versions the period dates (`current_period_start/end`) live
  on the subscription **items**.

**Dependency (approval needed, Q8).**
- The official `stripe` npm package, in `functions` only.
- The web app gets no Stripe code at all: it only follows URLs the callables return.

## 6. Data model changes (all server-written, no client writes)

1. **`billing/subscription`**, additive and optional, so existing documents still parse:
   - `planInterval?: 'month' | 'year'`;
   - `providerPriceId?`;
   - `providerStatus?` (Stripe's raw status, for support);
   - `providerSyncedAt?` (the ordering guard, §8.4);
   - `checkoutPending?: { sessionId, by, expiresAt }` (§7.1);
   - `scheduledChange?: { planId, planInterval, at }` (D-196, §10).

   `planId` becomes `starter | ultra | premium` once paid. `trialStartedAt` and `trialEndsAt` stay
   as history.
2. **`billingEvents/{eventId}`** (global, already planned in D-017):
   - `{ type, outcome, companyId?, subscriptionId?, receivedAt, expiresAt }`;
   - `outcome` ∈ `applied | stale | ignored | company_gone | unknown_customer | duplicate_subscription | old_subscription` (the last since D-198);
   - a TTL policy on `expiresAt` (90 days), declared in `firestore.indexes.json` like
     `rateLimits`;
   - no personal data;
   - no client access.
3. **`stripeCustomers/{customerId}`** → `{ companyId, createdAt }`:
   - the server-owned map from a Stripe customer to a company (SECURITY §9: "never trust metadata
     from client-created sessions");
   - written only when we create the customer;
   - no client access.
4. **`plans/{id}.stripe`:**
   - `{ productId, priceIds: { monthly, yearly } }` grows to
     `{ productId, prices: { monthly: { priceId, amountCents }, yearly: { … } }, currency: 'cad' }`;
   - it's still optional, and no plan is written with it yet, so the change is safe now.
5. **`platformConfig/global`:**
   - `billing: { checkoutEnabled: boolean, automaticTax: boolean }` under `featureFlags`, or as
     keys of its own. Missing means off (fail closed), so the code can deploy before the owner
     switches it on;
   - `appOrigin` for return URLs comes from a functions **parameter** per project (`APP_ORIGIN`:
     `https://staging.pilotbin.com` on dev, `https://app.pilotbin.com` on prod), never from the
     client.
6. **Registry, rules and the rules matrix:** the two new collections are deny-all, with negative
   rules tests.
7. **Audit actions:**
   - `billing.subscription_changed` (actor `system`, "Pilotbin"; metadata: from/to status, planId,
     interval, `cancelAtPeriodEnd`; no amounts or IDs);
   - `billing.checkout_started` (actor: the manager; planId and interval).
8. **Events** (for Activity and the later notification pipeline, D-180): `payment_failed`,
   `subscription_ended`.

## 7. The two callables

### 7.1 `createCheckoutSession({ companyId, planId, interval, requestId })`

1. **The wrapper:** auth → strict input → rate limit (`billingSessionsPerHourPerUser`, 10, failing
   closed without it) → `withCompanyContext` (`manage_billing`) → entitlement class `billing` →
   recent sign-in.
2. **Refusals:**
   - `checkoutEnabled` off → `BILLING_UNAVAILABLE`;
   - plan missing, inactive or without Stripe prices → `INTERNAL`, fail closed;
   - the company is already `active`/`past_due` on Stripe → `ALREADY_SUBSCRIBED` (the UI sends them
     to Manage billing);
   - deactivated → `COMPANY_DEACTIVATED` (new code; the `billing` class itself is allowed in
     read-only, so this is the callable's own check): reactivate first (§15);
   - another manager has a session pending that hasn't expired → `CHECKOUT_IN_PROGRESS`, with the
     time it expires.
3. **The customer:**
   - If `providerCustomerId` is absent, create it **outside** any transaction:
     `customers.create({ name: company name, email: caller's verified email,
     metadata: { companyId } })`, with idempotency key `customer-<companyId>`.
   - Then one transaction stores `providerCustomerId` and `stripeCustomers/{id}`, unless one already
     exists: then the existing one wins, and the spare customer is deleted with a best-effort call.
4. **The session:** `checkout.sessions.create` with:
   - `mode: 'subscription'`;
   - `customer`;
   - `line_items: [{ price, quantity: 1 }]`;
   - `client_reference_id: companyId`;
   - `subscription_data: { metadata: { companyId }, trial_end? }` (§9);
   - `automatic_tax: { enabled }`, with `customer_update: { address: 'auto', name: 'auto' }` (needed
     with an existing customer) and `billing_address_collection: 'required'`;
   - `tax_id_collection: { enabled: true }` (businesses enter their GST/HST number);
   - `expires_at`: now + 30 minutes;
   - `success_url`: `<APP_ORIGIN>/c/billing/?company=<cid>&checkout=done`;
   - `cancel_url`: `…&checkout=cancelled`;
   - idempotency key `checkout-<companyId>-<requestId>`.
5. **The record:** one transaction writes `checkoutPending` and `billing.checkout_started`, and
   returns `{ url }`. The page sets `location.href = url`.

**Two managers at once.** `checkoutPending` makes the second one wait, and the 30-minute expiry
frees the slot. If two subscriptions are still created, the webhook keeps the first (§8.5).

### 7.2 `createPortalSession({ companyId })`

Same wrapper, rate limit and recent sign-in.
- Refused with `NO_BILLING_ACCOUNT` while there is no `providerCustomerId`.
- `billingPortal.sessions.create({ customer, return_url: <APP_ORIGIN>/c/billing/?company=<cid> })`
  returns `{ url }`.
- Portal sessions expire after 5 minutes (Stripe), so it is created on the click, never in advance.
- Not audited: it changes nothing. The changes made in the portal come back through the webhook
  and are audited there.

## 8. The webhook: `stripeWebhook`

### 8.1 What it is
- An `onRequest` HTTP function (gen 2, Cloud Run) in `northamerica-northeast2`:
  - `maxInstances: 10`;
  - `timeoutSeconds: 60`;
  - secrets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- It is not a callable: no App Check, no Firebase auth. Stripe can send neither.
- **Its only protection is the signature.**
- **Public by design** (`allUsers` invoker):
  - It is the first public service that isn't a callable.
  - RELEASE_RUNBOOK §4's private-services loop must **not** list it, and the expected output stays
    exactly `PRIVATE: importchunk`, `integritycheck`, `sweeptrials`.
  - The runbook gains one line: `stripewebhook` must show `allUsers`. If it shows as private,
    Stripe's deliveries fail with 403, Stripe retries them for 3 days, and payments go unrecorded.
  - The runbook also notes that `stripewebhook` is public without App Check, on purpose.
- **Request handling:**
  - POST only, everything else 405;
  - bodies over 1 MB refused;
  - no CORS headers;
  - logs carry the event ID, type and outcome only: never the body, emails, names or addresses.

### 8.2 Verification
- `stripe.webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'], secret)`, on the
  **raw** bytes (Firebase's `https.Request` exposes `rawBody` as a Buffer). Parsing the JSON first
  breaks the signature (Stripe docs).
- The SDK's default tolerance is 5 minutes ("Don't use a tolerance value of 0"), so stale replays
  are refused.
- A failure → 400, plus a log line `signature_invalid`.

### 8.3 Which events
The endpoint subscribes to exactly these:
- `checkout.session.completed`;
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`;
- `invoice.paid`;
- `invoice.payment_failed`;
- (D-196) `subscription_schedule.created`, `subscription_schedule.updated`, `subscription_schedule.released`, `subscription_schedule.canceled`, `subscription_schedule.completed`: a change to a schedule that already exists (a second downgrade, or
  undoing one) changes only the schedule, so no `customer.subscription.*` event says so.

`updated` covers renewals, plan changes, cancel-at-period-end, and trial-to-active. Any other type
that arrives → 200 `ignored`.

### 8.4 Processing: re-fetch, then one transaction
Stripe doesn't guarantee order and says not to order by `created` (one-second resolution). So the
event is treated only as a **signal**:
1. **Dedupe:** if `billingEvents/{event.id}` exists → 200 (Stripe retries until it gets a 2xx).
2. **Find the subscription ID** from the event: the session's `subscription`, the subscription
   itself, or the invoice's subscription.
3. **Fetch the current subscription** (`subscriptions.retrieve`, outside the transaction, with no
   side effects inside it) and note `syncedAt = clock.now()`.
4. **Find the company:** `stripeCustomers/{subscription.customer}`.
   - Missing → `unknown_customer`: logged at ERROR with the customer ID only, 200.
   - The company or its billing document missing, or a `deletedCompanies/{cid}` tombstone →
     `company_gone`, 200. Nothing is recreated (D-177).
5. **One transaction:**
   - read the subscription document, the three plan documents and the event document;
   - if the event already exists → stop;
   - if `providerSyncedAt > syncedAt` → `stale`: a later fetch has already been applied, so record
     the event and stop. This is the ordering guard: it uses **our** clock at fetch time, not
     Stripe's event time;
   - otherwise apply the mapping (§8.6) and write everything together:
     - the event (`applied`);
     - the subscription fields and `version + 1`;
     - the company's `accessMode` hint, from the resolver;
     - an audit entry and event when the status, plan or cancel flag changed.
6. **Responses:** 200 when done. Any error (Stripe API, contention, an unknown price) → 500, so
   Stripe retries: for up to 3 days in live mode, 3 times over a few hours in a sandbox. An
   unknown price also logs ERROR.

This amends DATABASE_SCHEMA §3.7, which says to order by `lastProviderEventAt`. Stripe's current
docs say not to order by event time. So `lastProviderEventId/At` stay for debugging only.

**Recovery:**
- Missed events can be resent from the Dashboard for 15 days.
- An audited operator command, `pnpm operator billing-sync --company <id>`, does steps 3–5 for one
  company (slice 6).

### 8.5 Edge cases
- **`suspended` (operator) wins.** The webhook updates every field except `status`, and writes
  Stripe's mapped status into `suspendedFromStatus`. So `unsuspend-company` restores the true
  billing state.
- **Deactivated company:** billing is still written; the lifecycle never changes (D-120).
- **A second subscription** for the same company: `providerSubscriptionId` is already set to a
  different subscription that is still live. The event is recorded as `duplicate_subscription`
  and logged at ERROR, and the stored subscription is kept. The runbook says: refund and cancel the
  newer one in the Dashboard.
- **An older subscription ending** (D-198): `providerSubscriptionId` is another subscription and
  this one is no longer billing. Recorded as `old_subscription`; nothing else is written.
- **An ending on a price that isn't ours** (D-198): it ends on the stored plan rather than failing;
  with no paid plan stored, `ignored`.
- **Subscription without our metadata** (one made in the Dashboard): the customer mapping decides,
  and the metadata is ignored.
- **`checkout.session.completed` before `customer.subscription.created`:** harmless, because both
  re-fetch.

### 8.6 Mapping a fetched Stripe subscription to our fields (pure, shared, table-tested)

| Stripe `status` | Our `status` | Also written |
|---|---|---|
| `active` | `active` | `currentPeriodStart/End` (from the item), `cancelAtPeriodEnd`, `planId` and `planInterval` from the price; `graceEndsAt` and `lastPaymentFailureAt` cleared |
| `trialing` (our carried-over trial, §9) | `active` | `currentPeriodEnd = trial_end`: "paid through" the trial, because a card is on file |
| `past_due` | `past_due` | `lastPaymentFailureAt`, and `graceEndsAt = first failure + graceDays` (set once per failure run, never pushed later) |
| `canceled` | `canceled` | `canceledAt`, and `currentPeriodEnd = ended_at` (so the resolver goes read-only now) |
| `unpaid`, `paused` | `canceled` (read-only) | ERROR log. Neither should happen with the settings in §11 |
| `incomplete`, `incomplete_expired` | **no change** | The first payment hasn't succeeded. The company keeps its trial state |

Every applied write sets `provider: 'stripe'`, `providerCustomerId`, `providerSubscriptionId`,
`providerPriceId`, `providerStatus`, `providerSyncedAt`, and clears `checkoutPending`.

**The resolver needs no change:**
- `active` is full until `currentPeriodEnd` plus the 72 h tolerance;
- `past_due` is full until `graceEndsAt`;
- `canceled` is full until `currentPeriodEnd`;
- `readOnlyReason` is `billing`.

## 9. From trial to paid, and the unpaid end (existing behaviour kept)

- **Trial:** unchanged. `trialing`, no card, then `sweepTrials` sets `trial_expired`, which is
  read-only: data kept, export allowed.
- **Subscribing late:** a manager of a `trial_expired` company can subscribe, since `billing` works
  in read-only. The webhook moves it to `active`, and writes work again at once.
- **Subscribing during the trial (Q4):**
  - Default: keep the remaining trial. Checkout gets `subscription_data.trial_end = trialEndsAt`
    when at least 2 days are left; Stripe's testing guide says Checkout's `trial_end` must be at
    least 2 days out. With less left, the first charge is immediate.
  - The webhook sets `active` with `currentPeriodEnd = trialEndsAt`, so `sweepTrials` (which only
    reads `trialing`) never touches it, and nothing races.
  - The first charge happens at the trial's end.
- **The repeat-trial rule (D-057) is unchanged:** a repeat company starts `trial_expired`, and can
  subscribe straight away.
- **The trial banner** (D-065): its text stays, and it gains a "Choose a plan" link for managers.

## 10. Plan changes and limits

- **In the Portal, among the six prices:**
  - **Upgrades** (more expensive, or monthly → yearly) apply now, with proration invoiced at once
    (`proration_behavior: always_invoice`).
  - **Downgrades** (`decreasing_item_amount`, `shortening_interval`) are **scheduled at period end**,
    so nobody is refunded part of a period.
  - Stripe notes that a subscription with a scheduled change can't be changed again in the portal
    until then. The billing page says "Changes to Starter on 1 Feb".
  - **Built (D-196):** the portal holds the change in a subscription schedule. The webhook reads
    the subscription's `schedule` and, when it has one, the schedule with its prices expanded; the
    next phase's lookup key and start become `scheduledChange`. Released or run, it's removed. If
    the schedule can't be read, the event still applies and the stored notice stays as it was.
    The plan card says "Changes to Starter, billed monthly, on Mon 14 Dec. You keep Premium until
    then."
- **Over the new plan's limit after a downgrade:** nothing is archived or removed, as the site's
  FAQ already promises ("You can keep using every item you already have. To add more, move up to
  the next plan."). In practice:
  - Existing items: stock updates, editing, archiving and export all work.
  - Creating, restoring or duplicating an item, and an import adding new items, are refused with
    `PLAN_LIMIT_EXCEEDED` (that code exists in `items.ts` and `commit.ts`).
  - Over `maxMembers`: every member stays, and new invites are refused.
- **The billing page:**
  - The plan list shows usage against each plan's limit before the manager opens the Portal: "You
    have 340 items. Starter allows 200: existing items keep working, but you can't add more."
  - The Portal itself can't know our limits. That's accepted: the downgrade only takes effect at
    period end, and nothing is lost.

## 11. Failed payments, grace and cancellation

**Stripe settings (Dashboard, both environments):**
- Smart Retries over **2 weeks**, then **cancel the subscription** (Stripe's options: cancel, mark
  unpaid, leave past-due). Cancelling keeps the state simple: a lapsed company resubscribes through
  Checkout.
- Stripe's failed-payment emails, with the link to update the card, are on.

**Our side:**
- `past_due` gives `graceDays` (7, already configured) of full access, with a banner for managers:
  "Your last payment failed. Update your card by 18 Nov to keep making changes." The banner links to
  Manage billing.
- After the 7 days, the company is read-only (reason `billing`) while Stripe keeps retrying.
- A later success brings back `active` and full access at once.
- After the last retry, Stripe cancels → `canceled`, read-only, data kept (D-018).
- **3D Secure on renewals:** Stripe's emails send the customer to a hosted page. Until it's
  completed, the company is `past_due`, the same path.

**Cancellation:**
- Only **at period end**: the Portal's cancel mode is `at_period_end`, and reason collection is on.
- The company stays `active` with `cancelAtPeriodEnd: true`. The billing page says "Ends on
  12 Mar 2027". Managers can renew in the Portal until then.
- At the end, Stripe sends `customer.subscription.deleted` → `canceled` → read-only.
- Immediate cancellation is only for the operator, in the Dashboard: refunds, deletion (§17).

## 12. Invoices, receipts, refunds, Stripe emails

- **Invoices:** Stripe creates them; the Portal lists them with PDFs (`invoice_history` on).
- **Stripe's emails, turned on in the Dashboard (Billing → emails):**
  - receipts for successful payments;
  - failed payments;
  - expiring cards;
  - a renewal reminder before **yearly** renewals.

  We build no billing emails ourselves, and D-180 doesn't need to cover billing.
- **Invoice details:** the business name, the address and the GST/HST number (when registered,
  Q3) appear on Stripe's invoices from the account settings.
- **Refunds:**
  - The owner issues them in the Dashboard. The code takes no action, and the webhook doesn't
    subscribe to refund events.
  - Refunding doesn't end access. To end it, also cancel the subscription immediately in the
    Dashboard, and the webhook does the rest.
  - The policy is the owner's (Q5).

## 13. Taxes (GST/HST)

- **Ontario's HST is 13%.** Canadian customers are taxed by province: GST 5%, or HST 13–15%.
  Stripe's Canada page lists the rates and the C$30,000 small-supplier threshold.
- **Collecting it needs a GST/HST registration number.** Under C$30,000 the business may stay
  unregistered and charge no tax.
- **Stripe Tax (Basic):**
  - calculates and collects only where a registration is entered; it doesn't register or file;
  - cost: Stripe's Canadian pricing page lists 0.5% per transaction where registered (it also lists
    a per-transaction price for API integrations: confirm in the Dashboard).
- **Recommended (Q3, for the accountant to confirm):**
  - Register for GST/HST voluntarily, and switch on Stripe Tax with prices **tax-exclusive**. The
    site already says "Taxes may apply". Business customers can usually claim the HST back as input
    tax credits, and the business recovers HST on its own costs.
  - The code doesn't care either way: `automaticTax` is a config flag, and Checkout passes
    `automatic_tax.enabled` from it.
- **Customers outside Canada:** sign-up is open to anyone, but prices are in CAD. How exports of a
  service are taxed is a question for the accountant, not code.
- **Cost per month on Ultra monthly (C$49), from Stripe's Canadian pricing pages (2026-11-10):**

  | Fee | Amount |
  |---|---|
  | Card: 2.9% + C$0.30 (domestic) | C$1.72 |
  | Billing: 0.7% | C$0.34 |
  | Tax: 0.5% | C$0.25 |
  | **Total** | **≈ C$2.31 (4.7%)** |

  International cards add 0.8%, and currency conversion 2%.

## 14. Secrets and configuration

| Name | Where | Bound to | Notes |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | Secret Manager, per project | `createCheckoutSession`, `createPortalSession`, `stripeWebhook` (and `billing-sync`, which runs as the operator, see below) | A **restricted key** (`rk_…`) with only: Customers write, Checkout Sessions write, Customer portal write, Subscriptions read/write, Prices read (Subscriptions read covers `/v1/subscription_schedules`, D-196). Sandbox key on dev, live key on prod. |
| `STRIPE_WEBHOOK_SECRET` | Secret Manager, per project | `stripeWebhook` only | `whsec_…`, from the endpoint. |
| `APP_ORIGIN` | functions parameter (`.env.<project>`, not secret) | the two callables | return URLs |

- **Emulators:** a fake Stripe client is injected, and they never see a real key. The real client
  refuses to start without a key, so the emulators can't reach Stripe by accident.
- **No keys on laptops:** `billing-sync` runs in the operator CLI, but it needs Stripe. So it reads
  the key from Secret Manager with the operator's IAM identity (`secretmanager.versions.access` on
  that one secret), never from a file. Its first version can be cut (§21), and the Dashboard
  "resend" covers it meanwhile.
- **Setting a secret:** the owner runs `firebase functions:secrets:set` and pastes at its prompt.
  It never goes into chat, files or shell history.

## 15. The app: billing page and Subscribe path

**`/c/billing/` (static route, managers only).**
- **Reached from:**
  - Settings ("Billing");
  - the trial banner and read-only notices ("Choose a plan", managers);
  - the `past_due` banner.
- **Employees** don't see the link. A direct visit shows "Only managers manage billing." The
  callables refuse them anyway.
- **What it shows:**
  - **Current plan and status,** from a listener on `billing/subscription` (managers may read it):
    - Trial: "Trial ends 30 Nov"; ended: "Trial ended".
    - Starter monthly: "Renews 12 Dec".
    - "Payment failed: update your card by 18 Nov".
    - "Ends 12 Mar".
    - "Ended".
  - **Usage:** items and members against the plan's limits (getEntitlement already returns
    managers' limits and usage; items are added).
  - **No paid subscription yet:** three plan cards with a monthly/yearly toggle (prices from the
    plan documents) and **Subscribe**, which calls `createCheckoutSession` and redirects. A recent
    sign-in is asked for first, using the existing re-authentication dialog.
  - **Paid:** one button, **Manage billing**, which calls `createPortalSession` and redirects.
  - **`?checkout=done`:** "Payment received. Updating your plan…" until the listener shows Stripe as
    the provider (a polite live region). After 60 s it says "This is taking longer than usual.
    Refresh in a minute, or contact support@pilotbin.com."
  - **`?checkout=cancelled`:** "No payment was taken."
- **States:**
  - loading, error and read-only, using the existing helpers;
  - `blocked` (suspended) shows the suspended screen, as today;
  - deactivated: "Reactivate the company to subscribe" (Q9).

**Deactivated company:** subscribing is refused (§7.1). Deactivating a paid company shows one more
line in its confirm dialog: "Deactivating doesn't stop billing. To stop payments, cancel in Manage
billing." That answers company-deactivation question 9 (Q9).

**From the pricing page:**
- The plan buttons change from "#waitlist" to `https://app.pilotbin.com/signup/?plan=ultra&billing=yearly`.
- The app keeps `plan` and `billing` in `sessionStorage` (validated against the three IDs), and
  the billing page preselects them.
- The company still starts with its trial: no card at sign-up, as the site promises.
- The button text ("Start free trial") is the owner's to confirm with the site copy.
- Preselection can be cut (§21): the buttons would just go to sign-up.

**Site text that must change before taking money:**
- "Prices in USD" → CAD (Q1);
- "Pricing is confirmed before launch" removed;
- the "(planned)" item and member limits become firm;
- the FAQ "How is Pilotbin priced?" in CAD;
- the terms' "Billing hasn't started" paragraph replaced (§18).

## 16. Security review (against SECURITY and the AI guide)

- **No client write path:** rules deny the two new collections; `billing/subscription` stays
  manager-read, server-write. No callable accepts status, plan IDs from Stripe, or customer IDs.
  The plan comes in only as one of three IDs, validated against active plan documents.
- **Tenancy:**
  - The customer is created by us for the caller's own company and mapped server-side.
  - The webhook trusts only the signature, plus our own map from customer to company.
  - A session's `metadata` is never used to pick a company.
- **Entitlement:**
  - Still resolved from stored state and the clock.
  - The webhook can only move a company between states the resolver already knows.
  - `suspended` always wins (§8.5).
- **Idempotency:** event IDs dedupe events; Stripe idempotency keys cover customers and sessions;
  the ordering guard is our own clock (§8.4).
- **Logging:** IDs, event types and outcomes only. Never names, emails, addresses, amounts tied to
  a person, or raw bodies.
- **Open redirects:** return URLs are built only from `APP_ORIGIN` and the company ID. The page
  redirects only to a URL from our own callable, which checks that it starts with
  `https://checkout.stripe.com/` or `https://billing.stripe.com/`.
- **The public webhook:** rate and abuse are bounded by `maxInstances` and the cheap signature
  check before any read.

## 17. Deletion tools (D-177)

- **`delete-company`:**
  - **Fence:** when `provider == 'stripe'` and the subscription isn't `canceled`, the dry run says
    "has a live Stripe subscription". `--apply` then:
    - cancels it **immediately**, with no proration, through the Stripe API, after the fence and
      before the purge (outside any transaction, idempotent: an already-cancelled subscription is
      fine);
    - records `stripeCancelled` on the tombstone as a checkpoint;
    - continues.
  - The webhook's `company_gone` path makes the later `deleted` event harmless.
- **The Stripe customer is kept, not deleted** (Q6):
  - Its invoices are tax records. CRA generally expects 6 years; that's for the accountant to
    confirm.
  - Deleting a customer in Stripe also cancels its subscriptions immediately, and can't be undone.
  - The tool clears the customer's `metadata.companyId` and the `stripeCustomers` document goes
    with the purge, so nothing in Stripe points back to a deleted company.
- **Key-free alternative:** if the operator CLI can't reach the key, the first release refuses
  `--apply` while the subscription is live: "Cancel it in the Stripe Dashboard first, then re-run".
  That alone is safe (no company deleted while still being charged), and is all slice 4 needs.
- **`delete-user`:**
  - The person may be the billing email on a company that survives.
  - The tool doesn't touch Stripe. Its report adds one line per surviving paid company: "the
    billing email may be this person's: ask a remaining manager to change it in Manage billing."
  - Their name and email on past invoices stay, as tax records (Q6).
- **`deletion-tools.md` §2.1 C5** gains `providerCustomerId` and the `stripeCustomers` map, plus
  `billingEvents` (no personal data, 90-day TTL).

## 18. Legal pages (for the owner and a lawyer: nothing here is legal advice)

The terms and privacy policy must say, in the owner's words:
- **Auto-renewal:**
  - plans renew automatically, monthly or yearly, until cancelled;
  - cancelling takes effect at the end of the period;
  - how to cancel (Manage billing).
- **Prices:**
  - in CAD, plus applicable taxes;
  - how much notice we give before a price change (suggest 30 days).
- **Refunds:** the policy (Q5).
- **Failed payments:** 7 days of full access, then read-only, data kept; Stripe retries for
  2 weeks, then cancels.
- **Plan changes:** upgrades now with a prorated charge; downgrades at the end of the period;
  what's kept above a lower limit.
- **Stripe as payment processor:**
  - card details go straight to Stripe, and we never see or store them;
  - what we send Stripe: the company name, the manager's email, the billing address, the tax ID;
  - Stripe may process data outside Canada;
  - a link to Stripe's privacy policy;
  - Stripe added to the list of service providers (U-005).
- **Who the seller is:** the operator's legal name and address on invoices and in the terms.
- **Consumer law:** Ontario's consumer protection rules may apply when a sole proprietor buys for
  themselves. Pilotbin is sold to businesses, but whether the terms need consumer-specific clauses
  is a lawyer's question.

## 19. Testing

| Suite | Runs | What |
|---|---|---|
| Unit (shared, functions, web): `pnpm -w test` | **locally before every commit**, and CI on push | The mapping table (§8.6), every status × field; grace computed once; trial carry-over (≥ 2 days or not); the ordering guard; price → plan. The webhook handler against an injected **fake Stripe client** and the in-memory store: bad signature, wrong method, oversized body, duplicate event, unknown customer, company gone, suspended company, a duplicate subscription, `incomplete` ignored, Stripe API error → 500. Signatures made with the SDK's test-header helper, with no network. The callables' refusals; the billing page's states (component and a11y tests). |
| Emulator suites | **CI only** (nightly 07:00 UTC, or on demand; D-172) | The callables' standard battery; tenant isolation and the entitlement contract including both new callables; rules tests (the two new collections deny all; billing still manager-read). The webhook in-process against the Firestore emulator with the fake client: the full trial → active → past_due → (grace) → active → canceled sequence; two events at once for one company; an old fetch committing late is `stale`; `sweepTrials` and a webhook racing on a company that subscribes on its last trial day; delete-company's refusal with a live subscription. |
| E2E | **CI only** | A manager's billing page in each state, seeded directly (no Stripe); an employee sees no Billing link; the `checkout=done` message turning into the new plan when the test writes the subscription. |
| Cloud checks on `pilotbin-dev` (sandbox) | **Owner runs**, runbook | Done with the Stripe Dashboard, with no key on the laptop: subscribe with `4242 4242 4242 4242`; 3DS with `4000 0025 0000 3155`; Portal upgrade, downgrade and cancel; a customer on a **test clock** (Dashboard → Billing → test clocks) advanced past renewal with `4000 0000 0000 0341` (attaches, then fails), to see `past_due` → grace → read-only → `canceled`; Dashboard "resend" of an event leaves one `billingEvents` record. |
| Production | **Owner runs once** | One real subscription with the owner's own card to Starter monthly; check the webhook, Portal and invoice; cancel immediately and refund in the Dashboard. |

Mutation checks as usual: ordering guard off, dedupe off, `suspended` overwritten, `incomplete`
applied, grace pushed later on a second failure. Each should fail a test.

## 20. Owner questions (with recommended defaults)

1. **Currency.** The site says USD, and the brief says CAD. **Default:** CAD at the same numbers
   (29/49/79 monthly; 288/492/792 yearly), and the site changed to say so.
2. **Plan limits to seed.** **Default:**
   - Starter: 200 items, 3 members.
   - Ultra: 500 items, **9** members (as the site shows now).
   - Premium: 2,000 items, **25** members ("10+" on the site becomes "Up to 25").
   - Other limits as the trial's.
   - History limits stay "planned" and unenforced.
3. **GST/HST.** **Default:** register voluntarily and switch on Stripe Tax, with tax-exclusive
   prices. Confirm with your accountant, including sales to customers outside Canada. If you don't
   register now, launch with `automaticTax` off: it's one config flag later.
4. **Billing behaviour.** **Defaults:**
   - Subscribing during the trial keeps the remaining trial days (the first charge at the trial's
     end).
   - Upgrades apply now, prorated.
   - Downgrades apply at the end of the period.
   - Cancel only at the end of the period.
   - 7 days of full access after a failed payment.
   - Stripe retries for 2 weeks, then cancels.
5. **Refund policy.** **Default:** no refunds for partial periods, monthly or yearly. Refunds at
   your discretion in the Dashboard (for example, a yearly plan cancelled within 14 days).
6. **Deletion and Stripe records.** **Default:**
   - Deleting a company cancels its subscription immediately, with no refund.
   - The Stripe customer and invoices are kept as tax records (accountant to confirm the period).
   - Until slice 5, delete-company refuses while a subscription is live.
7. **Legal text** (§18): auto-renewal, refunds, Stripe as processor, the seller's name and address.
   **Default:** I draft it in plain language from this note; you and a lawyer approve it before live
   mode is switched on.
8. **New dependency:** the official `stripe` npm package, in `functions` only. **Default:** approve.
9. **Deactivating a paid company.** **Default:** it doesn't cancel billing. The confirm dialog says
   so and points to Manage billing, and subscribing is refused while deactivated.

## 21. Slices (about 8 working days)

| # | Slice | Days | Contents |
|---|---|---|---|
| 1 | Model and catalogue | 1.5 | Shared schemas (§6), the mapping function with its table tests, plan documents (`--add-missing` for `ultra`, `premium`), `set-plan-stripe`, rules and registry, the new error codes, `manage_billing`. |
| 2 | Webhook | 2 | `stripeWebhook` (§8) with the fake client, `billingEvents` TTL, audit and events, the private-services runbook line, the `stripe` dependency. |
| 3 | Checkout, Portal, billing page | 2 | Both callables, `/c/billing/`, banners (`past_due`, ends-on), the trial banner's link, the deactivate dialog line. |
| 4 | Dev enablement and release 1 | 0.5 | The owner's dev steps (§22 A–B), the dev checks (§19), delete-company's refusal with a live subscription, the site's CAD text and pricing buttons, the terms. Then the prod steps (§22 C) and the one real payment. |
| 5 | Deletion with Stripe | 1 | Cancel through the API in delete-company, the tombstone checkpoint, the delete-user report line, the D-177 doc update. |
| 6 | Hardening | 1 | `billing-sync` (operator, key from Secret Manager), a webhook-outage runbook, a reconciliation report (Stripe-active versus Firestore-active, IDs only), pricing-page preselection. |

**Smallest release that can take a real payment: slices 1–4, about 6 days.** That covers:
Checkout, the webhook, the billing page with Manage billing (the Portal is only one callable), the
deletion refusal, the site text and the legal text. Slices 5 and 6 follow in the same week.

**If 8 days isn't enough, cut in this order:**
1. pricing-page preselection (the buttons just go to sign-up);
2. `billing-sync` and the reconciliation report (the Dashboard "resend" covers recovery for 15
   days);
3. delete-company's API cancel (keep the refusal and cancel by hand);
4. the trial carry-over (charge at once and end the trial). This last cut removes the `trialing`
   row, but it costs early subscribers their remaining days, so the owner should agree.

Nothing in §8 is cut: the webhook's checks are what make billing correct.

## 22. Steps for the owner, in order

**A. Stripe, sandbox (for `pilotbin-dev` and staging)**
1. Create the Stripe account (Canada) and turn on two-step authentication.
2. Create a **sandbox** named `pilotbin-dev`.
3. **Product catalogue:** one product, "Pilotbin". Six recurring prices in **CAD**, tax behaviour
   **exclusive**, with lookup keys `starter_monthly` … `premium_yearly` and the amounts of §3 (Q1).
   Note the product ID and the six price IDs.
4. **Settings → Billing → Customer portal:**
   - payment method update on;
   - invoice history on;
   - customer information (email, address, tax ID) on;
   - cancel on, **at end of period**, with reasons;
   - subscription update on, product "Pilotbin", all six prices;
   - proration on for upgrades, "always invoice";
   - downgrades and shorter intervals **scheduled at period end**;
   - links to the terms and privacy pages;
   - business name.
5. **Settings → Billing → Revenue recovery:** Smart Retries over **2 weeks**, then **cancel the
   subscription**. Turn on failed-payment emails and expiring-card emails, plus the receipt and
   yearly-renewal reminder emails.
6. **Tax (if Q3 is yes):** origin address (Ontario), the default tax behaviour exclusive, the
   product's tax code for software as a service for business use, and a test GST/HST registration.
7. **Developers → API keys → Create restricted key** with exactly the permissions in §14. Don't
   copy it anywhere except step 8.

**B. Google Cloud and Firebase, `pilotbin-dev` (after I've built slices 1–3)**

8. `firebase functions:secrets:set STRIPE_SECRET_KEY --project pilotbin-dev`, pasting the
   restricted key at the prompt.
9. `firebase functions:secrets:set STRIPE_WEBHOOK_SECRET --project pilotbin-dev` with the
   placeholder `whsec_placeholder`. The first deploy needs the secret to exist, and the real one
   only exists once the endpoint does.
10. Deploy the functions to `pilotbin-dev` (the command I give you, with `--project pilotbin-dev`).
    Run RELEASE_RUNBOOK §4: the three `PRIVATE:` lines as before, and `stripewebhook` public.
11. **Stripe sandbox → Developers → Webhooks → Add endpoint:**
    - the URL is `stripewebhook`'s Cloud Run URL (printed by the deploy);
    - the API version is the one I pin;
    - the events are the six in §8.3.

    Reveal the signing secret, set it with step 9's command, and deploy `stripeWebhook` again so it
    reads the new version.
12. `pnpm operator set-plan-stripe --project pilotbin-dev --file <ids.json>`: dry run, then
    `--apply`. Also run the seed's `--add-missing` for `ultra`/`premium` and the `billing` config
    flags (I give the exact command).
13. Run the dev checks (§19) on staging.pilotbin.com.

**C. Live (`pilotbin-prod`)** — as built: RELEASE_RUNBOOK §16 (D-199), with one product per plan.

14. **Activate the live account:**
    - legal name and address (the operator);
    - bank account for payouts;
    - statement descriptor `PILOTBIN`;
    - support email support@pilotbin.com;
    - website;
    - the GST/HST number if registered.
15. Repeat steps 3–7 in **live mode**, with new IDs and a new restricted key.
    - **Check Managed Payments is off in the live Stripe account** (a separate setting from the
      sandbox). Checkout also sends `managed_payments[enabled]=false` on every session (D-178
      follow-up), so an account default can't turn it on.
16. Repeat steps 8–12 with `--project pilotbin-prod`.
17. Publish the site and terms changes (§15, §18).
18. Run the one real payment check (§19), then set `checkoutEnabled: true` on prod.

**Google Cloud IAM:**
- Nothing else for the functions: deploying with `defineSecret` grants the runtime service account
  access to those secrets.
- Slice 6's `billing-sync` needs your user to have `secretmanager.versions.access` on
  `STRIPE_SECRET_KEY` only (I'll give the one command when we get there).

## 23. Docs to update when built

- **DECISIONS:** D-178, plus amendments to D-017 (re-fetch ordering) and D-061 (real plans).
- **ARCHITECTURE:** §7.4 replaced by a pointer here; §12's catalogue.
- **DATABASE_SCHEMA:** §3.7 (new fields; ordering), §3.26 (plans, new collections), §7 (queries).
- **SECURITY:** §1 (recent sign-in for billing), §7, §9.
- **ENVIRONMENT_SETUP:** the Stripe row.
- **RELEASE_RUNBOOK:** §4, and a new billing section.
- **CLOUD_DEV_RUNBOOK:** the dev checks.
- **docs/design/deletion-tools.md:** C5, and §17 here.
- **IMPLEMENTATION_PLAN:** Phase 11.

## 24. Sources (read 2026-11-10)

**Stripe:**
- Webhooks (raw body, the 5-minute default tolerance, quick 2xx, retries for 3 days in live mode,
  no ordering guarantee, Dashboard resend for 15 days): docs.stripe.com/webhooks,
  /webhooks/process-undelivered-events, /billing/subscriptions/webhooks.
- Checkout Session parameters (`client_reference_id`, `customer_update`, `automatic_tax`):
  docs.stripe.com/api/checkout/sessions/create.
- Trials: docs.stripe.com/payments/checkout/free-trials; /billing/testing (Checkout `trial_end` at
  least 2 days out).
- Customer Portal (same-product downgrades, `proration_behavior`, `schedule_at_period_end`
  conditions, cancel modes, 5-minute sessions, up to 10 products):
  docs.stripe.com/customer-management/configure-portal, /api/customer_portal/configurations/create,
  /customer-management/integrate-customer-portal.
- Smart Retries and the end-of-retries options: docs.stripe.com/billing/revenue-recovery/smart-retries.
- Deleting a customer cancels its subscriptions immediately: docs.stripe.com/api/customers/delete.
- Sandboxes and test clocks: docs.stripe.com/billing/testing, /keys.
- API versions (latest `2026-10-28.endive` in the changelog): docs.stripe.com/changelog.
- Fees: stripe.com/en-ca/pricing, stripe.com/en-ca/billing/pricing, stripe.com/tax/pricing.
- Canadian tax: docs.stripe.com/tax/supported-countries/canada/collect-tax.

**Firebase:** `https.Request.rawBody` at firebase.google.com/docs/reference/functions/firebase-functions.https.request.

**To verify again when building:** the API version, the location of the period fields on
subscription items, and Stripe Tax's per-transaction price for API integrations.

## 25. The owner's answers, and what changed while building (2026-11-10)

**Answers:**
- **Currency:** USD stays; Canadian customers are shown and charged **the same numbers in
  CAD**. A CAD price is a **deliberately lower effective price**, not a conversion. Each of the
  six prices is USD by default with a CAD currency option; Checkout is told the currency (and
  Adaptive Pricing is off), so nobody is charged a converted amount.
- **Members:** Starter 3, Ultra 7, Premium 15. Items 200 / 500 / 2,000. History limits stay
  "planned".
- **Tax:** one config value, `featureFlags.stripeTax`, off. Turning it on applies to **new**
  Checkouts only: Stripe says existing subscriptions need `automatic_tax[enabled]=true` set on
  each (docs.stripe.com/tax/subscriptions/update), so enabling tax later also needs a one-off
  update of the live subscriptions (an operator step, not code), and Stripe Tax set up in the
  Dashboard.
- **Everything else** in §20 as recommended.

**Changed from §5–§21 while building:**
- **Prices by lookup key, not stored IDs.** The functions find a price by its lookup key
  (`starter_monthly` … `premium_yearly`) and the webhook maps a price back to its plan the same
  way, so there is no `set-plan-stripe` command and no `plans/*.stripe` field; the owner only
  names the prices in the Dashboard. The billing page's amounts come from Stripe
  (`getBillingPlans`, cached 10 minutes), not from Firestore.
- **Automatic currency (owner, 2026-11-11, replaces the billing page's choice):** CAD for a
  Canadian time zone (Settings → Company), USD otherwise; the server decides
  (`effectiveBillingCurrency`), a currency Stripe already fixed always wins.
- **One currency per company.** A Stripe customer has one currency for recurring billing (the
  Customer object's `currency`), so a company that paid before always checks out in its own
  currency; the page then hides the toggle.
- **Promotion codes (owner, 2026-11-12):** Checkout shows Stripe's promotion code box
  (`allow_promotion_codes: true`). Coupons and codes are made in the Stripe Dashboard only; we
  store nothing about them. A discount leaves the price and its lookup key as they are, so the
  webhook maps the plan the same and the billing page shows the list price. With the trial, a
  discount applies to the invoices after it; prefer `forever` or `repeating` coupons (a `once`
  coupon may be spent on the $0 trial invoice: check in test mode with a test clock).
- **Return addresses** are fixed per project in code (`pilotbin-dev` → staging,
  `pilotbin-prod` → app), not an `APP_ORIGIN` parameter.
- **Switches:** Checkout is `featureFlags.billingCheckout` (missing means off), tax
  `featureFlags.stripeTax`.
- **Keys by project (D-199, slice 4):** `pilotbin-prod` takes live keys only (`sk_live_`,
  `rk_live_`), every other project test keys only (`stripeKeyProblem` in `stripe-version.ts`,
  used by the functions and the operator tools alike). Before D-199 every live key was refused.
- **Slice 5 (built):** delete-company cancels at once and keeps the customer, over Stripe's REST
  API with the key from Secret Manager (no SDK in the operator bundle). No tombstone checkpoint:
  both calls are safe to repeat and run before any delete, so a failure stops with nothing deleted.
  `stripeCustomers` stays (§17 said purge it): it maps the kept customer to the tombstone. The
  "refuses while a subscription is live" step (slice 4) was never built and is no longer needed.
  Details: `deletion-tools.md` §11.4.
- **Slice 6 (built, as the owner redefined it):**
  - **A past-due banner** under the header, managers only, while the grace period runs: "A payment
    failed. Update your card by {date} to keep making changes. Manage billing". The status comes
    from getEntitlement; the date from the subscription document, read only while past due (no
    change to getEntitlement's result). After the grace period the trial banner's read-only notice
    says "A payment failed and the grace period is over" for everyone, and its manager link is
    "Update your card".
  - **`billing.payment_failed`**, written by the webhook in its transaction once per failed-payment
    episode, at `billing_payment_failed_{failedAtMs}`, payload `{ companyId, planId, failedAt,
    graceEndsAt }`. Record only: the dispatcher marks it done and sends nothing.
  - **Usage against the limits** on the billing page: items, team members (pending invites hold a
    place, as on Members) and storage, as meters with the numbers in words, live from
    `meta/usage`; the limits come from getEntitlement, re-read when the webhook writes a new plan.
  - **E2E journey 31**, with seeded states and no Stripe.
- **Not built yet:** a subscription-ended event; this note's original slice 6 (`billing-sync`, a
  webhook-outage runbook, the reconciliation report). The pricing page's preselection came with
  slice 3.
- **Unverified in Stripe's docs, checked on dev instead:** which currency the portal uses on a
  plan switch (CLOUD_DEV_RUNBOOK §70 step 16).

