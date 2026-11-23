# Email and SMS notifications (D-180)

Status: **Approved with the §17 defaults (owner, 2026-11-10, D-180). E1–E4 built; E5 and S1–S4 not built.** What changed while building is in §22. Texts as built: §23; the company's switch, chosen people and the item's name (D-202): §24.
**Nothing here is legal advice:** every CASL and privacy point is marked **(lawyer)** for the
owner.
Related: ARCHITECTURE §8 (the planned pipeline) · DATABASE_SCHEMA §3.19–§3.23 · SECURITY §7, §10 ·
D-069 (`EVENT_MAX_AGE_HOURS`), D-083 (`item.low_stock`), D-111, D-120 (deactivation), D-125
(restock events), D-153 (`import.completed`), D-171 (privacy policy), D-177 (deletion tools),
D-179 (the `/i/?id=` item link) · docs/design/stripe-billing.md §12 (billing emails are Stripe's).

**Decided by the owner:**
- email through **Resend**, from **pilotbin.com**;
- SMS designed now, built **last**, and it may ship after launch;
- launch at the end of November 2026, with open sign-up.

**Operator, for the footer:** the operator's legal name and address, from the shared constants
(`OPERATOR_LEGAL_NAME`, `OPERATOR_ADDRESS`, D-186); privacy@pilotbin.com. Never a home address.

---

## 1. What exists today (read from the repo)

**Events are already written, in the transaction that causes them.** They live in
`companies/{cid}/events/{id}` (`eventDocSchema`, `packages/shared/src/schemas/jobs.ts`), and nothing
reads them yet:

| Event | Where it's written |
|---|---|
| `item.low_stock` | `adjustStock` (`stock.ts`), `correctMovement` (`correction.ts`) and a delivery (`orders.ts`) |
| `request.created`, `request.follow_up`, `request.rejected`, `request.cancelled` | `restock.ts` |
| `request.ordered`, `request.eta_changed`, `request.received` | `orders.ts` |
| `trial.expired` | `sweepTrials` |
| `company.deactivated`, `company.reactivated` | deactivation |
| `import.completed` | imports |

**How the events behave:**
- **`item.low_stock` fires only on the move from not-low to low** (D-083): `lowStock` is
  `quantity <= minQuantity`. So the event stream already gives **one alert per low spell**.
  - The item becomes not-low again only when stock goes back above the level.
  - An item without a low-stock level never alerts.
  - There is no out-of-stock event: the payload's quantity says it.
- **Imports** write one `import.completed` (with up to 20 low or out items), never per-item events.
- **Every event is `processing: 'pending'`,** with a deterministic ID and a `dedupeKey`.
- **`EVENT_MAX_AGE_HOURS = 24`:** the dispatcher must skip anything older, so the backlog written
  before it existed never sends.

**Already reserved:**
- `settings.lowStock.digest` (default `false`) and `settings.notificationDefaults` (alert type →
  channels; default `{}`) on the company;
- `notificationDeliveries`, `notificationPreferences`, `users/{uid}/devices` in the schema docs.

**Not present:** no provider, no dispatcher, no preferences screen, no email template.

**The site** (`apps/site/src/index.html`) says:
- "Email alerts are on the roadmap; SMS alerts are planned for Premium" (lines 446, 854, 1527);
- "In-app and email notifications (on the roadmap)" (plan cards and compare table);
- "Low-stock SMS notifications (planned)" (Premium);
- "email alerts and the cost dashboard are on the roadmap" (line 1316).

The waitlist consent (`SITE_CONSENT_TEXTS`) covers early-access emails only, not alerts.

## 2. What sends at launch (the smallest useful set)

| Event | Email says | To |
|---|---|---|
| `item.low_stock` | "Tiramisu is low: 3 box left (low at 5)", or "**out of stock**" when the quantity is 0 or less | active **managers** |
| `request.created` (someone pressed Report low) | "Maya reported Tiramisu low" | active **managers**, except the reporter if they're a manager |

These two answer the question the product exists for: what do I need to order. Everything else
stays in the app at launch.
- **`request.ordered` and `request.received`, to the person who reported:** useful, but employees
  can already see "Ordered" on the item. It's the first addition after launch.
- **A separate out-of-stock alert for an item that was already low:** not at launch (Q1). It needs
  a new event at the move to 0.
- **`import.completed` summary:** later.
- **Billing emails:** Stripe sends them (stripe-billing.md §12).

**Employees get no email at launch** (Q1). They don't order, and fewer recipients means fewer
consent questions.

## 3. Immediate, with de-duplication and caps (digest later)

**At launch, immediate.**
- Sent within about **5 minutes** of the change (§5).
- **One email per item per recipient in 12 hours,** whichever of the two events came first. The
  delivery's ID carries the 12-hour window (`email_<uid>_item_<itemId>_<floor(ms / 12 h)>`) and is
  created only if absent. So an item that bounces around its level, or that is both reported and
  goes low, sends one email.
- On top of the event stream's own rule (one per low spell), that makes "one alert per item until
  restocked" hold in practice.

**Caps** (in `platformConfig.notifications`; a missing key fails closed: nothing sends, and the log
says why):

| Cap | Default | What happens over it |
|---|---|---|
| `maxEmailsPerUserPerDay` | 30 | Further alerts that day are `suppressed`; the app's Home low-stock list still shows everything. |
| `maxEmailsPerCompanyPerDay` | 300 | same |
| `maxEmailsPerDayGlobal` | 1,500 | Protects the Resend plan (Pro: 50,000 a month). Over it, an ERROR log line for the operator alert. |

Counted with the existing rate-limit counters (D-062: windowed documents with a TTL), keyed
`u:<uid>`, `c:<cid>`, `g:all`.

**Daily digest (designed, slice E5, cuttable):**
- **Choice:** each person picks "Immediately" or "Daily summary".
- **Collection:** a summary delivery is collected instead of sent.
- **Sending:** an hourly job sends each person's summary at 08:00 in the company's time zone. It
  lists the items low or reported since the last one, and only items **still** low (it re-reads
  them).
- **`settings.lowStock.digest`** becomes the company's default for new managers.

## 4. Who gets what: settings

**Per person, per company:** `users/{uid}/notificationSettings/{companyId}`
→ `{ email: { stockAlerts: 'immediate' | 'digest' | 'off' }, sms?: { … } (§12), updatedAt, version }`.
- Readable by the person only.
- Written only by a new callable, `updateNotificationSettings({ companyId, changes, expectedVersion })`:
  - class `account` (it's personal, and allowed in every access mode);
  - any active member, but only managers may set `stockAlerts` at launch;
  - audited as `notifications.settings_updated`, with fields and values (no address).
- **A missing document means the default.**

**Default for managers: `immediate`** (Q2). Every email carries a one-click unsubscribe (§8), so it
is easy to stop. Whether "on by default" is right under CASL is for the lawyer (§14).

**On screen** (Settings → "My notifications", per company):
- "Low-stock emails: Immediately / Off" (and "Daily summary" with E5);
- the address they go to: the person's verified sign-in email, read-only, with "Change it in your
  account";
- managers only at launch, since Settings is a manager page (employees' navigation is Home and
  Items). Employee alerts, later, will need a place employees can reach; the account menu is the
  likely one.

**`settings.notificationDefaults`** (company-wide, managers) stays unused at launch. The
per-person default is enough for two alert types, and it avoids a second screen. When employee
alerts arrive, it becomes the company's default per role.

**The address:** Firebase Auth's email for the uid, only if `emailVerified`. It's read with the
Admin SDK at send time and cached for the run. It's never copied into deliveries or logs. An
unverified or missing email → `suppressed` (`no_verified_email`).

## 5. Where it runs: a scheduled dispatcher

`dispatchNotifications`:
- a scheduled function, **every 5 minutes**, in `northamerica-northeast2`;
- `maxInstances: 1`, 300-second timeout, retries off;
- the same shape as `sweepTrials` and `integrityCheck`, so the same runbook checks apply (private,
  no `allUsers`).

**Each run:**
1. **Fan out.**
   - Collection-group query on `events` with `processing == 'pending'` and
     `createdAt >= now − 24 h`, ordered by `createdAt`, 200 per page. That needs a new composite
     index. Older events are never read, which honours `EVENT_MAX_AGE_HOURS`, and leaves the old
     backlog untouched.
   - For each event, **one transaction:**
     - re-read it (skip it if it's no longer pending);
     - read the company: deactivated, suspended or `deletion_pending` → no deliveries (the
       company-deactivation note asks for this);
     - read the managers (`members` with `role == manager`, `status == active`, at most 20) and
       their settings;
     - **create** the deliveries, with deterministic IDs, create-if-absent (an existing one is
       the dedupe);
     - mark the event `done` with `processedAt`.
   - A type that doesn't notify is just marked `done`.
2. **Send.**
   - Collection-group query on `notificationDeliveries`: `status in (pending, retrying)` and
     `nextAttemptAt <= now` (the index DATABASE_SCHEMA §5 already plans).
   - For each: check the caps; build the email; call Resend with **`Idempotency-Key: <deliveryId>`**
     (Resend keeps keys 24 h, so a timeout followed by a retry never sends twice).
   - Then write `sent` with `providerMessageId`, or the error.
   - At most 5 sends at a time, well under Resend's 10 requests a second per team.

**Why not the alternatives:**
- **Not inside the existing flows:** transactions must have no side effects (AI guide §11), and
  sending after the commit inside a callable adds latency to a stock save and is lost if the
  instance dies.
- **Not a Firestore trigger per event:**
  - Triggers are at-least-once anyway, so the same idempotency is needed.
  - An import or a burst fans out to many invocations, where a schedule batches them and keeps the
    caps simple.
  - A trigger adds an Eventarc path in our Toronto region that nothing else uses yet.
  - Up to 5 minutes is fine for stock alerts.
  - If the owner later wants seconds, a trigger can call the same fan-out function; the
    deliveries and their IDs don't change.

**Cost:**
- 8,640 runs a month, each a few reads when idle;
- Cloud Scheduler gives 3 free jobs per billing account and then about US$0.10 per job a month.
  This is the third (`sweepTrials`, `integrityCheck`), and the digest would be the fourth.

**Deliveries:** `companies/{cid}/notificationDeliveries/{id}`, under the company so the D-177 purge
removes them.

```
{ eventId, recipientUid, channel: 'email' | 'sms', kind: 'immediate' | 'digest',
  status: 'pending' | 'retrying' | 'sent' | 'failed' | 'suppressed',
  attempts, nextAttemptAt, lastAttemptAt?, errorCode?, providerMessageId?, createdAt, expiresAt }
```
- `expiresAt` is 30 days later, with a TTL policy.
- **No email address, no phone number, no item name:** the email is built at send time from the
  event.
- No client access.

## 6. Failures and retries

| Resend answers | What we do |
|---|---|
| 200 | `sent` |
| 429, 5xx, timeout, network | `retrying`: `nextAttemptAt` +1 m, +5 m, +30 m, +2 h, +6 h; after the 5th try `failed` |
| 4xx validation (bad address) | `failed` at once, `errorCode` from a closed list |
| Recipient suppressed by Resend | `suppressed` |
| Any API-key or domain error (401/403) | stop the run, ERROR log for the operator alert, nothing marked failed |

- A delivery past 12 hours old is `failed` (`too_late`): an alert that's half a day late is noise.
- One bad delivery never stops the others.
- **Logs:** one line per run with counts, and per failure the IDs and the code only: never an
  address, phone number, item name, subject or body (SECURITY, AI guide §4.6).
- **Operator alert:** a log-based alert on the ERROR lines, the same way as `integrityCheck`'s
  (CLOUD_DEV_RUNBOOK).

## 7. The email

- **From:** `Pilotbin <alerts@pilotbin.com>`. **Reply-To:** `support@pilotbin.com`.
- **Subject:** "Low stock: Tiramisu (3 box left) · Bakery Co", "Out of stock: Tiramisu · Bakery Co"
  or "Maya reported Tiramisu low · Bakery Co".
- **Body,** plain and small, one column, at most 560 px:
  - One sentence: what happened, the quantity, the low-stock level, the company.
  - One link-button: **Open Tiramisu** →
    `https://app.pilotbin.com/c/items/item/?company=<cid>&item=<itemId>` (sign-in on the way, as
    any app link).
  - A footer (§8).
- **Plain text part** with the same words (multipart), so text-only clients and screen readers get
  it all.
- **Accessible:**
  - `lang="en"`;
  - real text, at least 16 px;
  - one heading;
  - link text that says where it goes;
  - no meaning carried by colour alone;
  - no images, so no alt text to get wrong and nothing to load.
- **Safe in dark mode:**
  - no background colours at all, so the client's own scheme applies;
  - text and links inherit, plus `<meta name="color-scheme" content="light dark">`;
  - the button is an underlined, bordered link with no fill, so Gmail's and Outlook's inversion
    can't make it unreadable.
- **Private:**
  - Resend's open and click tracking **off** (no pixel, no rewritten links);
  - no remote assets.
- **Built by our own small template functions** in `functions/src/features/notifications/email/`.
  No React Email or template dependency. Every value (company name, item name, a person's name)
  is **HTML-escaped**, and names are cut to 80 characters. Tests cover hostile names (`<script>`,
  quotes, a right-to-left override).
- **Copy:** in English at launch. French is a later question (Quebec, Law 96: lawyer).

## 8. Footer, unsubscribe and preferences (on every email)

```
You get this because you're a manager of Bakery Co on Pilotbin.
Unsubscribe from low-stock emails · Manage notifications
Sent by Pilotbin, operated by <legal name>, Ontario, Canada. privacy@pilotbin.com
privacy@pilotbin.com
```

**Unsubscribe:**
- **The link:** `https://app.pilotbin.com/u/?t=<token>`.
- **The token:** `base64url(uid | companyId | 'stockAlerts' | keyVersion | HMAC-SHA256(NOTIFY_LINK_KEY, …))`.
  - Stateless and unguessable.
  - It carries the uid (opaque), never the email.
  - It never expires: CASL requires the mechanism to work for at least 60 days, and processing
    within 10 business days (CRTC FAQ). Ours is immediate.
- **The page `/u/`:** static, and needs **no sign-in**. It shows "Stop low-stock emails from Bakery
  Co?" and one button. That calls a public callable, `unsubscribeEmail({ token })` (`auth:
  'public'`, App Check enforced like the site's forms, rate-limited by address like
  `siteFormsPerHourPerIp`). The callable sets `stockAlerts: 'off'` and audits it.
  - The page never says whose account it is.
  - A bad token gets the same "This link doesn't work. Manage notifications in Pilotbin."
- **The header:** `List-Unsubscribe: <https://app.pilotbin.com/u/?t=…>`, so mail apps show their
  own unsubscribe.
  - RFC 8058 one-click POST (`List-Unsubscribe-Post`) needs a public POST endpoint without App
    Check. Gmail and Yahoo require it of bulk senders (over 5,000 a day to Gmail), which we won't
    be at launch. It's noted for later.
- **"Manage notifications":** Settings → My notifications, signed in.

**The mailing address (Q3):**
- CASL's identification needs a mailing address plus one contact method **(lawyer)**.
- **Decided (D-186):** no PO box; the footer gives "Ontario, Canada" (`OPERATOR_ADDRESS`) until a
  real mailing address exists. Never a home address.

## 9. Sender domain (owner steps, exact order)

**DNS for pilotbin.com is at Namecheap.** Per RELEASE_RUNBOOK §7, MX, SPF, DKIM and DMARC records
already exist for hello@ and support@, and must not be touched.

**In Resend:**
1. Sign up, and turn on two-step authentication.
2. Domains → **Add domain** `pilotbin.com`, region **us-east-1** (North Virginia).
   - Resend has no Canadian region: the closest is us-east-1. The privacy policy must say so
     **(lawyer)**.
   - Keep the default return-path subdomain `send`.
3. Resend shows the records:
   - **MX** and **TXT (SPF)** on `send.pilotbin.com`;
   - **TXT (DKIM)** on `resend._domainkey.pilotbin.com`;
   - or, for domains added after August 2026, possibly **CNAME** records instead.

   **Copy exactly what it shows.** Ours sit on `send` and `resend._domainkey`, so they **don't
   touch** the existing root SPF (`@`) or the existing DKIM.

**At Namecheap** (Domain List → pilotbin.com → Manage → **Advanced DNS** → Host Records):

4. Add each record with **Host** = the part before `.pilotbin.com` (`send`, `resend._domainkey`).
   Namecheap appends the domain itself; don't type it. Values are pasted as Resend gives them.
   - The MX goes under **Mail Settings → Custom MX** only if Namecheap insists. Adding it must not
     replace the root's MX records: it is on host `send`, not `@`.
5. **DMARC:** one already exists (`_dmarc`).
   - **Don't add a second.** Read its value.
   - If it's `p=none` with a report address, keep it for the first 2–4 weeks, read the reports,
     then move to `p=quarantine` (Resend suggests `p=reject` eventually).
   - Resend's DKIM signs as `pilotbin.com`, so DMARC passes by DKIM alignment.

**Back in Resend:**

6. **Verify** (DNS can take up to 72 hours; "Restart verification" after that).
7. Turn **open tracking off** and **click tracking off** for the domain.
8. API Keys → **Create**, permission **Sending access**, domain `pilotbin.com`, one per environment
   (`pilotbin-dev`, `pilotbin-prod`).
9. Webhooks → **Add endpoint**: the URL of `resendWebhook` (after I deploy it), events
   `email.bounced`, `email.complained` (and `email.suppressed` if offered). Copy the signing
   secret for step 10.

**Google Cloud**, per project, at the CLI prompt and never in chat:

10. `firebase functions:secrets:set RESEND_API_KEY --project pilotbin-dev`; the same for
    `RESEND_WEBHOOK_SECRET` (placeholder first, real value after step 9, then redeploy, as for
    Stripe); and `NOTIFY_LINK_KEY` (a random 32+ character value: `openssl rand -base64 48`).
    Repeat with `--project pilotbin-prod`.
11. **Check:** send a test to a Gmail and an Outlook address on `pilotbin-dev` (the allowlist,
    §15). The headers show `spf=pass`, `dkim=pass` and `dmarc=pass`, and the message is in the
    inbox.

## 10. Bounces and complaints

**`resendWebhook`:**
- **The function:** a public HTTP function, POST only, at most 256 KB.
- **Signature (Svix):**
  - headers `svix-id`, `svix-timestamp` and `svix-signature`, checked against the **raw** body;
  - HMAC-SHA256 of `id.timestamp.body` with the base64 secret after `whsec_`;
  - timestamps older than 5 minutes refused;
  - our own code with fixed test vectors, so **no new dependency**.
- **Dedupe:** by `svix-id` (`notificationWebhookEvents/{id}`, 30-day TTL).
- **Finding the person:** every email is sent with Resend **tags** `delivery=<deliveryId>` and
  `company=<cid>`, never the email. The webhook finds the delivery from those. If tags turn out not
  to be in the payload, a lookup by `providerMessageId` (a collection-group index) does the same.
- **Bounce** (permanent): the delivery → `failed` (`bounced`); on `users/{uid}`,
  `emailStatus: 'bounced'`. Settings shows "Emails to you are bouncing. Check your address."
- **Complaint** (marked as spam): `stockAlerts: 'off'` **in every company** for that person, and
  `emailStatus: 'complained'`.
- **Never sending again:** Resend keeps its own suppression list (bounces and complaints), so a
  suppressed address isn't sent to again. We don't keep a second list of addresses, so there are
  no emails at rest.
- **The private-services check:** `resendWebhook` is public by design, like `stripeWebhook`. The
  runbook expects it to show `allUsers`; the `PRIVATE:` lines are unchanged plus
  `dispatchnotifications`.

## 11. Secrets and dependencies

| Name | Bound to |
|---|---|
| `RESEND_API_KEY` (sending access, one domain) | `dispatchNotifications` |
| `RESEND_WEBHOOK_SECRET` | `resendWebhook` |
| `NOTIFY_LINK_KEY` | `dispatchNotifications` (makes tokens), `unsubscribeEmail` (checks them) |
| SMS later: `TWILIO_AUTH_TOKEN` (or an API key and secret) | the SMS adapter, `twilioInbound` |

- All in Secret Manager, one per project.
- The emulators get a fake client and a public test key that the code refuses outside the emulator
  (the `TRIAL_CLAIM_HMAC_KEY` pattern, D-057).
- **No new npm dependency.** Resend and Twilio are both plain HTTPS APIs, called with Node 22's
  `fetch` through a small adapter interface (`EmailSender`, `SmsSender`) that the tests fake.

## 12. SMS (designed now, built last, Premium only)

**Provider: Twilio, with a verified toll-free number** (Q5).
- Canadian carriers don't allow application-to-person SMS from ordinary long codes. Twilio's
  guidance for Canada: only **short codes** or **toll-free** numbers.
- Short codes take 12–16 weeks and a CWTA application.
- **Toll-free numbers must pass Twilio's free toll-free verification** before they can send to
  Canada or the US. Unverified numbers are blocked (error 30032). Start it as soon as the use case
  is written, since approval takes time.
- **Price** (Twilio's Canada page; re-check before building): about US$0.0083 per segment, plus a
  carrier fee of about US$0.0064–0.0087, so **about US$0.016 per alert**, plus the number's
  monthly rental.
- **Alternatives:** Telnyx and Amazon End User Messaging have the same Canadian rules. Twilio has
  the clearest Canada documentation and handles STOP on toll-free numbers itself.

**The phone and consent:** in `users/{uid}/private/sms` (person reads only; written by callables):

```
{ phone (E.164, Canadian +1 only at first), verifiedAt,
  consent: { version, text, at, companyIds[] }, optedOutAt?, updatedAt }
```

1. **Add a number:** `startSmsVerification({ phone })` sends a 6-digit code by SMS.
   - The code is stored hashed, for 10 minutes, with 5 tries.
   - Rate-limited to 3 an hour per person and 10 a day per number.
2. **Confirm:** `confirmSmsVerification({ code, consentVersion })`.
   - Next to the button, the exact words, which the server stores (as the site forms do): "Text me
     low-stock alerts for Bakery Co at +1 416 … . Up to 10 texts a day. Message and data rates may
     apply. Reply STOP to stop, HELP for help." **(lawyer)**
   - This is express consent, recorded with version, text and time. No pre-ticked box.
3. **Per company:** `sms.stockAlerts: 'on' | 'off'` in the same notification settings, possible
   only with a verified number and consent.

**Premium only:**
- `plans/premium.features.smsAlerts: true` (D-016: plan features are data).
- Checked when someone turns it on **and** at every send. A company that leaves Premium stops
  sending SMS, with its settings kept.

**One pipeline:**
- SMS is just another delivery channel in §5. The fan-out creates an `sms` delivery next to the
  email one when the person has SMS on, with the same 12-hour item window and its own caps
  (`maxSmsPerUserPerDay` 10, `maxSmsPerCompanyPerMonth` 300 ≈ US$5).
- The sender is an `SmsSender` beside `EmailSender`.
- **No redesign:** the slice adds a channel, a sender, settings and the inbound webhook.

**The text** (SECURITY §10: a link rather than inventory details):
```
Pilotbin: an item at Bakery Co is low on stock. Open: https://app.pilotbin.com/i/?id=<itemId> Reply STOP to stop.
```
- It reuses D-179's item link, which needs sign-in and membership.
- Whether to show the item name is Q6.

**STOP, START and HELP:**
- On toll-free numbers, STOP is handled by the carrier and Twilio, and can't be turned off. We
  still need to know about it:
  - `twilioInbound`, a public HTTP function: `X-Twilio-Signature` is checked (HMAC-SHA1 over the
    URL and sorted parameters, our own code, tested). It records STOP, STOPALL, UNSUBSCRIBE, CANCEL
    or END as `optedOutAt`, START as a re-opt-in (with a fresh consent record), and replies to
    HELP: "Pilotbin low-stock alerts. Manage them at app.pilotbin.com. Reply STOP to stop.
    support@pilotbin.com".
  - Twilio error **21610** on a send (the recipient opted out) also sets `optedOutAt`.
- Settings shows "You replied STOP. Texts are off. To turn them back on, reply START."

**Cost guard:** the per-company monthly cap, plus a global daily cap, plus a Twilio account
spending limit (owner step).

## 13. Deletion tools (D-177)

- **`delete-user`:**
  - `users/{uid}` and its subcollections already go (notification settings, the SMS phone and
    consent).
  - The tool's report adds `notificationSettings` and `sms` to its counts.
  - Deliveries hold only the uid and expire in 30 days. Under a surviving company, the tool also
    deletes that person's deliveries (a query by `recipientUid`, at most a few hundred).
- **`delete-company`:** deliveries and webhook records go with the purge.
  - `notificationWebhookEvents` is global, but holds no personal data and expires in 30 days.
  - Add both to deletion-tools.md §2.
- **Outside our reach:**
  - Resend keeps sent-email data for 30 days on every plan.
  - Twilio keeps message logs: set its retention to the shortest offered (owner step), and the
    privacy policy says both **(lawyer)**.
- **Consent records after deletion:** they're deleted with the account (we no longer text that
  number). Whether CASL proof of consent should be kept longer is for the lawyer.

## 14. Legal and privacy questions (for the owner and a lawyer: not answered here)

- **Are these alerts "commercial electronic messages" under CASL?** They report the state of a
  service the recipient's company uses. CRTC guidance says some messages are exempt from consent
  but still need identification and an unsubscribe. The design includes both anyway. **(lawyer)**
- **Default on for managers** (Q2), relying on that. **(lawyer)**
- **SMS consent wording, and how long to keep consent records.** **(lawyer)**
- **The mailing address in every footer** (Q3). **(owner, lawyer)**
- **Privacy policy:**
  - Resend (US) processes recipients' email addresses and alert content;
  - Twilio (US) processes phone numbers and texts;
  - how long each keeps them;
  - the unsubscribe route.

  The site's waitlist consent doesn't cover any of this, and isn't reused. **(lawyer)**
- **French versions for Quebec customers.** **(lawyer)**

## 15. Testing (which runs where)

| Suite | Runs | What |
|---|---|---|
| Unit: `pnpm -w test` | **locally before every commit**, and CI on push | The fan-out as a pure function (event + company + members + settings → deliveries: deactivated, suspended, a removed manager, the reporter skipped, settings off, no verified email, the 12-hour window); the caps; the retry table; the template (escaping, hostile names, the plain-text part, the footer and both links on every email, no tracking or remote URLs); the unsubscribe token (round trip, tampering, wrong key version); Svix and Twilio signatures with fixed vectors; the dispatcher against a **fake `EmailSender`** and the in-memory store (idempotency key = delivery ID; a timeout then a retry sends once); the settings screen and `/u/` page (component and a11y). |
| Emulator suites | **CI only** (nightly, or on demand, D-172) | End to end in-process: `adjustStock` → event → one dispatcher run → deliveries → the fake sender; a second run sends nothing; two runs at once send once; `reportLowStock` and the low move for the same item → one email; events older than 24 h untouched; the callables' battery (`updateNotificationSettings`, `unsubscribeEmail`), tenant isolation, the entitlement contract; rules (settings readable only by their person, deliveries and webhook records deny all). |
| E2E | **CI only** | Settings → My notifications on and off; the unsubscribe page with a good and a bad token (same wording when bad, no account shown). |
| By hand on `pilotbin-dev` | **Owner** (runbook) | With `platformConfig.notifications.emailAllowlist` set: dev sends only to `@pilotbin.com` addresses and Resend's test addresses, so dev can never email a real customer. Drop an item below its level: one email within 5 minutes, SPF/DKIM/DMARC pass, it reads well in Gmail light and dark, and in Outlook. Unsubscribe from the email. Resend's test bounce and complaint addresses reach the webhook and set the status. |

Prod has no allowlist (the key is absent there). The code refuses to start in the emulator without
the fake.

Mutation checks: the window removed, caps off, the deactivated skip removed, escaping removed, the
unsubscribe link missing from one template, the idempotency key dropped. Each should fail a test.

## 16. What the site must say (when email is live and SMS isn't)

| Where | Now | Then |
|---|---|---|
| Low-stock feature text (lines 446, 854, 1527) | "Email alerts are on the roadmap; SMS alerts are planned for Premium." | "Managers get an email when an item runs low or someone reports it. SMS alerts are planned for Premium." |
| Plan cards and compare table | "In-app and email notifications (on the roadmap)" ✓✓✓ | "Low-stock email alerts" ✓✓✓, and a separate row "In-app notifications (on the roadmap)" if the owner keeps it |
| Premium | "Low-stock SMS notifications (planned)" | unchanged until SMS ships |
| Pricing intro (line 1316) and its twin (line 1826) | "…email alerts and the cost dashboard are on the roadmap" | "…the cost dashboard is on the roadmap" |
| FAQ "How do low-stock alerts work?" | report and follow up | add: "Managers also get an email when an item reaches its low-stock level or someone reports it low. Each manager can turn these off." |
| FAQ "What does Premium add?" | "low-stock alerts by SMS text message" (planned) | unchanged |
| Privacy page | — | Resend and the unsubscribe route (§14) |

The site's tests (`apps/site/test/page.test.ts`) check the wording, so they change with it.

## 17. Owner questions (with recommended defaults)

1. **Launch set.** **Default:**
   - email only;
   - the two alerts in §2 (low or out of stock, and "reported low"), to active managers;
   - immediate;
   - one email per item per 12 hours;
   - no employee emails;
   - no separate out-of-stock alert for an item already low;
   - the digest later (E5).
2. **On by default for managers,** with unsubscribe in every email. **Default:** yes, subject to the
   lawyer's view on CASL.
3. **Footer address.** **Default:** use the address you gave, **with its postal code**. Or give a PO
   box or virtual mailbox if you'd rather not print a home address in every email. The site's
   contact page shows the same.
4. **Resend plan.** **Default:** Pro (US$20 a month, 50,000 emails, no daily cap). The Free plan's
   100 a day could run out at launch.
5. **SMS provider.** **Default:** Twilio with a verified toll-free number. Start the verification
   now, before the build.
6. **What an SMS says.** **Default:** no item name ("an item at Bakery Co is low", plus the link),
   following SECURITY §10. Say if the name should be in it.

## 18. Slices

**Email, about 4 days:**

| # | Slice | Days | Contents |
|---|---|---|---|
| E1 | Pipeline | 1.5 | Shared schemas (deliveries, settings, caps config, the index), the fan-out, the dispatcher, `EmailSender` (Resend over fetch, idempotency key, tags), retries, caps, logging. |
| E2 | Email and unsubscribe | 1 | The template (HTML and text), the footer, tokens, `/u/` and `unsubscribeEmail`, `List-Unsubscribe`. |
| E3 | Settings | 0.5 | `updateNotificationSettings`, Settings → My notifications, the dev allowlist. |
| E4 | Webhook and release | 1 | `resendWebhook` (Svix, bounce and complaint), the runbook, the site text (§16), the docs, the owner's DNS steps and dev check. |

**Smallest first release: E1–E3 plus E4's site text and runbook, about 3.5 days.** The bounce and
complaint webhook can follow within days, since Resend's own suppression already stops repeated
sends to bad addresses.

**If 4 days isn't enough, cut in this order:**
1. the webhook (as above);
2. the per-company and global caps (keep the per-person one);
3. Settings → My notifications (unsubscribe in the email still works; the screen follows);
4. the "reported low" alert (keep low stock only).

Never cut: the unsubscribe link and footer, escaping, the dedupe window, the idempotency key.

**Later:** E5, the daily digest (1 day); `request.ordered` and `request.received` to the reporter
(0.5 day).

**SMS, about 4 days, last:**

| # | Slice | Days | Contents |
|---|---|---|---|
| S1 | Phone and consent | 1.5 | Verification codes, the consent record, the settings UI, Premium gating. |
| S2 | Sender | 1 | `SmsSender` (Twilio over fetch), the channel in the fan-out, the SMS caps, the error-21610 opt-out. |
| S3 | Inbound | 1 | `twilioInbound` (signature, STOP/START/HELP), the settings states. |
| S4 | Release | 0.5 | The Twilio account, the verified toll-free number, the spending limit, the runbook, the site's Premium text. |

**If short, cut:** START handling in our webhook (re-enable from Settings only), and number
changes (remove and re-add instead).

## 19. Steps for the owner, in order

1. Answer §17.
2. **Resend:** account, plan (Q4), domain and DNS at Namecheap (§9 steps 1–9).
3. **Secrets** per project (§9 step 10).
4. After I deploy to `pilotbin-dev`: the webhook endpoint and secret, then the runbook's
   private/public check, then the dev email check (§15).
5. Prod: the same secrets, deploy, the check with your own address, then turn on
   `platformConfig.notifications.enabled`.
6. **For SMS, early:** Twilio account; buy a Canadian toll-free number; submit **toll-free
   verification** (use case: "low-stock alerts to business users who opt in"; the consent wording
   from §12; a screenshot of the opt-in); set an account spending limit; set the shortest message
   log retention.

## 20. Docs to update when built

- **DECISIONS:** D-180, closing U-011's email part.
- **ARCHITECTURE §8:** a schedule, not a trigger, and the channels.
- **DATABASE_SCHEMA:**
  - §3.19 (`processing` now used);
  - §3.20–§3.22 (settings per person per company, not `notificationPreferences/{uid}`; deliveries
    under the company);
  - §5 indexes;
  - §7 queries.
- **SECURITY:** §7 secrets, §10, the new public functions.
- **TEST_STRATEGY.**
- **CLOUD_DEV_RUNBOOK and RELEASE_RUNBOOK:** DNS, the checks, the private/public list.
- **deletion-tools.md §2.**
- **The site and the privacy page.**

## 21. Sources (read 2026-11-10)

**Resend:**
- adding a domain (regions; `send` subdomain; SPF TXT and MX; DKIM at `resend._domainkey`; CNAME
  records for domains added after August 2026; up to 72 hours): resend.com/docs/add-a-domain;
- webhook verification (Svix headers, raw body): resend.com/docs/webhooks/verify-webhooks-requests;
- idempotency keys (24 h) and rate limits (10 requests a second per team; batch of 100):
  resend.com/docs/api-reference/rate-limit, /introduction, /emails/send-batch-emails;
- pricing (Free: 3,000 a month, 100 a day; Pro: US$20, 50,000 a month), and 30-day data retention:
  resend.com/pricing, /docs/knowledge-base/account-quotas-and-limits;
- the suppression list (origins: bounce, complaint, manual): resend.com/docs/cli.

**Twilio:**
- Canada SMS guidelines (strict A2P filtering): twilio.com/en-us/guidelines/ca/sms;
- best practices at scale (in Canada, only short codes and toll-free for A2P);
- toll-free verification (required for Canada and the US; error 30032);
- opt-out keywords on toll-free numbers;
- Canada SMS pricing: twilio.com/en-us/sms/pricing/ca.

**CRTC:** the CASL FAQ (unsubscribe valid for 60 days, processed within 10 business days;
identification and unsubscribe needed even where consent isn't), crtc.gc.ca/eng/com500/faq500.htm
and /info.htm.

**To check again when building:**
- whether Resend's webhook payload includes tags;
- Resend's test addresses for bounce and complaint;
- Twilio's current Canadian prices and verification times.

## 22. As built (2026-11-10)

- **The footer's sender line** comes from `packages/shared/src/constants/operator.ts`: the
  operator's legal name (`OPERATOR_LEGAL_NAME`, a marked placeholder until confirmed; the
  functions' predeploy step refuses it for production) and the address (`OPERATOR_ADDRESS`,
  "Ontario, Canada": no PO box, D-186), then privacy@pilotbin.com.
- **The daily caps are rate limits** (`rateLimits.alertEmailsPerDayPerUser`, `…PerCompany`,
  `…Global`, and `unsubscribesPerHourPerUser`), like every other limit, not keys of
  `platformConfig.notifications`, which holds only `enabled` and the dev `emailAllowlist`. Nothing
  sends unless all three caps are set. A malformed `notifications` value is dropped (nothing sent),
  never fatal to the rest of the config.
- **The address** comes from `users/{uid}` (`email` when `emailVerified`, both written by the
  server from the verified token), not from Firebase Auth at send time: no extra IAM role.
- **Settings → My notifications** uses `manage_settings` (Settings is managers only); its anchor is
  `#settings-notifications`, where the email's Manage notifications link lands.
- **The unsubscribe page** doesn't name the company (it would need a signed-in read): "Stop
  low-stock emails?" and one button.
- **A complaint** turns the person's emails off in every company they belong to (from their
  membership mirrors).
- **The 12-hour window** is aligned to the clock (UTC, in 12-hour blocks), so two alerts either side
  of a block's edge can still send two emails a few minutes apart. Accepted: rare, and never more
  than one per block.
- **The Order link (D-182, 2026-11-12):** when the item has an order link, the email shows
  "Order from <domain>" beside Open (https only, read from the item when sent; texts unchanged).
- **Not built:** RFC 8058 one-click (`List-Unsubscribe-Post`), the digest (E5), employee alerts,
  reporter alerts, SMS.


## 23. SMS as built (S1–S4, 2026-11-10)

Built behind `featureFlags.smsAlerts` (**off**), with the owner's approvals: Twilio with a
toll-free number, link-only texts, Premium only, explicit consent with its version and time,
STOP and HELP, the §12 caps. Every test fakes Twilio; no key is used or needed to build.

**What differs from §12:**
- **`users/{uid}/private/sms` is server-only**, not readable by the person. It also holds the
  pending code's hash, and a readable 6-digit hash can be cracked offline, so anyone could
  "verify" a number they don't own. Settings reads everything through `getSmsStatus`.
- **Consent is per person, once,** when the code is confirmed: the version, the exact words with
  the number, and the time (`SMS_CONSENT_TEXTS`, **lawyer**). Texts are then on or off per company
  (`sms.stockAlerts`). Confirming turns them on for the company it was done from.
- **STOP is recorded per number, not per account:** `smsOptOuts/{phone}` (`opted_out` or
  `opted_in`, the keyword, the time), checked at every send and when a number is added. So
  `twilioInbound` needs no phone-to-account lookup (no new collection-group index, no delete-user
  change). The record stays after an account is deleted: keeping the number is what keeps texts
  from it (**lawyer**). START records a fresh opt-in there (the design asked for a fresh consent
  record; this is it, by number).
- **Twilio's credentials are read from Secret Manager at run time** (`core/runtime-secrets.ts`),
  not bound with `defineSecret`: binding makes every deploy of the email dispatcher fail until
  they exist. The functions' service account needs `secretAccessor` on them (CLOUD_DEV_RUNBOOK
  §72 step 10).
- **No retry after a timeout:** Twilio's Messages API has no idempotency key, so a text whose
  answer was lost is `provider_unknown`, never retried. Only 429 and 5xx retry.
- **The sending number and the webhook's address** are `platformConfig.sms`
  (`fromNumber`, `inboundUrl`); Twilio signs the exact URL it calls, so the function checks
  against the configured one.
- **HELP:** answered by our function, unless Twilio's Advanced Opt-Out already did
  (`OptOutType=HELP`): set Twilio's HELP text to ours (§72 step 3).
- **The per-number code limit** is counted under a keyed hash of the number (`p:` subjects),
  never the number.
- **The 30-day company cap** is a fixed 30-day window, not a calendar month.
- **The text** keeps the company's name in plain ASCII, at most 30 characters, so it stays one
  segment.

**New:** six error codes (`SMS_UNAVAILABLE`, `SMS_NOT_ON_PLAN`, `SMS_OPTED_OUT`,
`SMS_CODE_INVALID`, `SMS_NO_PHONE`, `SMS_SEND_FAILED`), five rate-limit keys, five functions (four
callables, `twilioInbound`), two collections (both server-only), `channel: 'sms'` deliveries.
**Not built:** texts for employees; a dev allowlist for numbers (only numbers verified by code on
dev can get texts); the site's "texts are live" wording (since 2026-11-22 the site says "come with Ultra and Premium", no "planned").

## 24. The company's texts, chosen people, the item's name (D-202, 2026-11-22)

Built behind the same `featureFlags.smsAlerts` (off). **Replaces §12's link-only text** and the
"managers only" of §23.

**The text** (`alertSmsText`, packages/shared `notifications/alerts.ts`): the item's name and what's
left, no link.
- `Pilotbin: Red tape is low at Bakery Co. (2 rolls left). Reply STOP to stop.`
- `Pilotbin: Red tape is out of stock at Bakery Co. Reply STOP to stop.`
- `Pilotbin: Red tape was reported low at Bakery Co. (2 rolls left). Reply STOP to stop.` (never
  who reported it; "(none left)" at 0 or below)
- Names as typed (NFC), whitespace to one space, control and direction characters removed; the
  item's cut at 40 characters, the company's at 30, the unit's at 20, with "...". A name that
  looks like a link (a scheme, "www.", or a word, a dot and 2–24 letters) is "An item" ("your
  company"): no member can put a link in a text. A plain name is one GSM-7 segment; accents or
  another alphabet make it UCS-2, 2–3 segments (a few cents).
- The item is read when the text is sent (its name, quantity and unit now); archived or deleted:
  `item_gone`, failed, not texted.

**How often:** one text per item per person per day in the company's time zone
(`smsDeliveryId`: `sms_<uid>_item_<itemId>_<YYYY-MM-DD>`). Emails keep the 12-hour window.

**The company's choice** (`companies/{cid}.settings.smsAlerts`, server-written; missing = off):
`{ enabled, mode: 'managers' | 'chosen', recipients: uid[] (≤ 2), updatedAt, updatedBy }`.
- **All managers:** the active managers who turned texts on themselves (as in §23).
- **Chosen people:** only the 1–2 chosen active members (any role) who turned texts on; other
  managers get emails, not texts. The fan-out reads the chosen members besides the managers.
- `planSmsRecipients` and `smsRecipientRefusal` decide; the send re-checks (`sms_company_off`,
  `not_recipient`).
- **Callables:** `getSmsAlertSettings` (the switch, the plan, the choice, every active member with a
  status: `on`, `no_phone` "hasn't set up texts yet", `off` "turned texts off" (STOP, No thanks,
  Off, number removed); never a number) and `updateSmsAlertSettings` (the whole choice; chosen uids
  re-read as active members of the company, MEMBER_NOT_FOUND otherwise; an expansion needs `write`,
  the switch and the plan; turning off and taking someone off never do). Class `account`,
  `manage_settings`. Audited `notifications.sms_company_updated` (the chosen names in the summary).
- **Removal:** `writeRemoval` takes a removed member off `recipients`.

**The chosen person:** consent stays theirs (they add and confirm their own number).
- Home: "Get low-stock texts?" with **Add my number** (to `/c/text-alerts/`) and **No thanks**
  (stores `sms.stockAlerts: 'off'`, so it never asks again). Shown only while chosen and with no
  `sms` choice stored: one self-read document, read only when chosen.
- The account menu: **Text alerts** while chosen.
- The personal callables are `view_own_notifications` (any member). An employee: a code or
  turning texts on only while chosen (`SMS_NOT_CHOSEN`); status, Off and removing the number
  always. The email choice stays managers' (`PERMISSION_DENIED`).

**Plans:** Ultra and Premium (`features.smsAlerts`); the trial and Starter have none.

**Owner's step (each project):** `plans/ultra` gets `features.smsAlerts: true` with the seed
command; CLOUD_DEV_RUNBOOK §72 for the rest. The toll-free verification's sample message should be
the first text above.
