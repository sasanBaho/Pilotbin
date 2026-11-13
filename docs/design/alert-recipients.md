# Extra alert recipients, and order links in alert emails

Status: **Part A: planned, after the prod release (owner, 2026-11-12, D-183); not built.**
**Part B: built (D-182, 2026-11-12).**
Owner's decisions for Part A (D-183): a cap of **5 per company**; reported-low emails to outside
recipients **leave out the reporter's name**; managers **may remove** an outside recipient while
the company is read-only (class `account`). The CASL and privacy questions in §10 stay open for the
lawyer.
**Nothing here is legal advice:** CASL and privacy points are marked **(lawyer)**.
Related: docs/design/notifications.md (D-180: the pipeline this extends) · D-097, D-114 (order
links) · D-177 (deletion tools) · D-120 (deactivation) · SECURITY §10.

- **Part A:** a manager adds people outside the company (a bookkeeper, a buyer, the owner's
  personal inbox) to get the same low-stock emails managers get.
- **Part B:** an **Order** link next to the item in the alert email, when the item has an order
  link.

---

## 1. What exists and what is reused

| Piece (as built, D-180) | What it does today | Reuse for Part A |
|---|---|---|
| `dispatchNotifications` → `fanOutEvent` (`service/fan-out.ts`) | One transaction per event: reads the company, its subscription and up to 20 active managers with their settings. Creates deliveries with deterministic IDs (`email_<uid>_item_<itemId>_<12-hour block>`), create-if-absent, then marks the event done. | **As is**, plus one read: the company's confirmed recipients (at most 5). They get deliveries in the same transaction, with the same 12-hour ID scheme. |
| `sendDelivery` → `prepare` (`service/send.ts`) | Re-checks everything in a transaction before sending: still due, company active, still a manager, settings not off, verified address, not bounced, the dev allowlist, the three daily caps. Claims the delivery, then calls Resend with the delivery ID as the idempotency key. | **Same shape, one new branch** for an external recipient. It reads the recipient's document instead of member, settings and user; the rest (caps, allowlist, claim, retries, `Idempotency-Key`) is unchanged. |
| `notificationDeliveries` | Under the company. Holds the uid and never an address. 30-day TTL, no client access. | **Reused.** A delivery names `recipientId` instead of `recipientUid`, so it still holds no address. |
| `buildAlertEmail` (`email/alert-email.ts`) | HTML and text, escaping, `cleanName` (80 characters, no control or direction characters), the CASL footer. | **Reused**, with a variant footer and no sign-in link (§5). |
| Unsubscribe token (`unsubscribe-token.ts`) | `base64url(v1\|uid\|cid\|stock).HMAC(NOTIFY_LINK_KEY)`. Stateless and never expires. | **Generalised** into one link-token module with typed kinds. The member token stays byte-for-byte the same; tests pin it. New kinds: `recipient-stop` (never expires) and `recipient-confirm` (expires, single nonce). |
| `unsubscribeEmail` callable + `/u/` page | Public, App Check, rate-limited. Every bad token gets the same answer. | **Reused:** the callable accepts the new `recipient-stop` kind and branches on it. The `/u/` page doesn't change. |
| SMS verification (`service/sms-settings.ts`) | A code stored hashed with expiry and tries; texted **after** the transaction; per-person and per-number limits. The per-number counter is keyed by an HMAC of the number (`phoneCounterKey`), so the number is never a counter key. | **The model for confirmation:** a single-use secret (a nonce in the link, not a code), expiry, the send after the transaction, and a per-address limit keyed by an HMAC of the address. Consent is recorded with a version, like `SMS_CONSENT_TEXTS`. |
| `resendWebhook` (`service/resend-events.ts`) | Svix-verified and deduped. Finds the delivery from our tags (`delivery`, `company`). A bounce marks the user `bounced`; a complaint turns the person's emails off in every company. | **Reused, one new branch:** a `recipient` tag routes the event to the recipient's document. A bounce sets `bounced`; a complaint sets `unsubscribed`, with the reason `complained`. The member path stays untouched. |
| `NOTIFY_LINK_KEY` | Signs the unsubscribe tokens and keys the SMS per-number counter. | **Reused** for the new tokens and the per-address counter. No new secret. |
| Rate limits (`entitlement/rate-limits.ts`) | Windowed counters; a missing key fails closed. | Three new keys (§4). |
| `delete-user --email` | Scans every company (no collection-group index, Q14) for invites and site entries, even when no Auth account exists. | **Same pattern:** one more per-company scan for recipient documents with that address. |
| Company purge (`delete-company`, registry phases) | Purges every registered company subcollection. | Register the new subcollections; the purge covers them. |

**Not reusable:** the "Open Tiramisu" button and "Manage notifications" both need sign-in and
membership, which an outside recipient doesn't have. Their emails leave both out (§5).

## 2. Data model

**`companies/{cid}/alertRecipients/{recipientId}`**, with an auto ID (never the address: AI guide
rule 18):

```
{ email,            // as entered, trimmed, ≤ 254, validated like invites
  emailKey,         // siteEmailKey(email): NFKC, trimmed, lower case (uniqueness, deletion scan)
  status: 'pending' | 'confirmed' | 'unsubscribed' | 'bounced',
  statusReason?: 'link' | 'complained' | 'declined',   // why unsubscribed
  addedBy,          // the manager's uid
  confirmNonce?,    // 16 random bytes, base64url; replaced on resend, removed on confirm
  confirmSentAt?, confirmExpiresAt?,
  consent?: { version, at },   // ALERT_RECIPIENT_CONSENT_TEXTS[version] (lawyer)
  createdAt, updatedAt, version }
```

- **At most 5 per company (proposed).** The cap counts every status. A manager can't free a slot
  by letting someone unsubscribe and then re-adding them; removing an entry frees its slot.
- **One per address per company:** the add transaction reads the company's recipients (at most 5)
  and refuses a duplicate `emailKey`.
- **Not a member's address:** the add refuses an address that belongs to an active member of the
  company. A member already gets the alerts and controls them in My notifications.

**`companies/{cid}/alertRecipientBlocks/{hash}`**, where `hash` is
`HMAC(NOTIFY_LINK_KEY, cid|emailKey)`, base64url:
- **Written** when an unsubscribed or bounced recipient is removed. It stores `{ reason, at }` and
  no address.
- **Effect:** the address can't be re-added to that company. So "remove, then re-add" can't keep
  sending confirmation requests to someone who said no.
- **Lifetime:** purged with the company. **(lawyer:** keeping a hash to honour an unsubscribe is
  likely right, but confirm.)
- Rotating `NOTIFY_LINK_KEY` would forget these blocks. It is already a "never rotate casually"
  key, because unsubscribe links depend on it.

**Deliveries:**
- **Schema:** `recipientUid` becomes optional, and `recipientId` is added; exactly one of them is
  set (a refine). Existing documents still parse.
- **ID:** `email_ext_<recipientId>_item_<itemId>_<block>`. It can't collide with a member's
  `email_<uid>_…`.
- **Webhook check:** its `DELIVERY_ID` regex already accepts this ID.

**Confirmation emails** create no delivery document. They are sent from the callable, like the
SMS code.

**Indexes:** none new. Every query is inside one company on a single field (`status`, `emailKey`),
which Firestore indexes automatically.

## 3. Callables

| Callable | Who | Class | Input | Audit (never the address) |
|---|---|---|---|---|
| `addAlertRecipient` | manager (`manage_settings`) | `write` | `{ companyId, email, requestId }` | `notifications.recipient_added` (targetId = recipientId) |
| `resendAlertRecipientConfirmation` | manager | `write` | `{ companyId, recipientId }` | `notifications.recipient_confirmation_resent` |
| `removeAlertRecipient` | manager | `account` (allowed when read-only: stopping emails to outsiders should never be blocked by billing) | `{ companyId, recipientId }` | `notifications.recipient_removed` |
| `confirmAlertRecipient` | **public**, App Check, like `unsubscribeEmail` | `account` | `{ token }` | `notifications.recipient_confirmed` (system actor) |
| `unsubscribeEmail` (extended) | public | `account` | `{ token }`, with the new `recipient-stop` kind | `notifications.recipient_unsubscribed` |

**Add and resend:**
1. **In one transaction:**
   - checks: the company is active; the cap; no duplicate address; not a member's address; no
     block; the dev allowlist (§7);
   - rate limits;
   - writes `pending` with a fresh nonce and the 7-day expiry.
2. **After the commit:** sends the confirmation with `Idempotency-Key: confirm_<rid>_<nonce>`.
   - **If Resend fails:** `RECIPIENT_EMAIL_FAILED`, and the entry stays `pending` with a Resend
     button. This is the same pattern as `SMS_SEND_FAILED`.
3. **Idempotency:** re-adding the same address returns the existing entry, so a retried call adds
   nothing.

**Confirm:**
1. Checks the token: its signature and kind, `expiresAt`, and that the nonce equals the document's
   `confirmNonce`. A resend or a removal makes the old link fail.
2. The entry must be `pending`. Confirming one that is already `confirmed` returns success again.
3. Sets `confirmed` and records `consent`.
4. Every bad token gets the same answer.

**Rate limits** (new keys; missing fails closed):

| Key | Default | Subject |
|---|---|---|
| `recipientConfirmationsPerDayPerCompany` | 10 | company |
| `recipientConfirmationsPerDayPerAddress` | 3 | `a:` + HMAC of `emailKey`, **across all companies**, so one address can't be flooded by many companies |
| `recipientLinksPerHourPerRecipient` | 10 | recipientId (confirm and unsubscribe clicks) |

**New error codes:** `RECIPIENT_LIMIT` (the cap), `RECIPIENT_EXISTS`, `RECIPIENT_IS_MEMBER`,
`RECIPIENT_BLOCKED`, `RECIPIENT_EMAIL_FAILED`, `EMAIL_NOT_ALLOWLISTED` (dev only). Each needs its
`check-detail.mjs` entry.

## 4. Sending alerts to recipients

**Fan-out:** when the company is active and the event is a launch alert type (`item.low_stock`,
`request.created`):
- read `alertRecipients where status == 'confirmed' limit 5` in the event's transaction;
- create one delivery each, using the same 12-hour window rule as members.

**Send (`prepare`):** the recipient's branch re-reads the recipient document. Then:

| Check | Outcome when it fails |
|---|---|
| Recipient is still `confirmed` | `suppressed` (`recipient_inactive`) |
| Company is active | `suppressed` (`company_inactive`), as today |
| The dev allowlist | `suppressed` (`not_allowlisted`) |
| Caps | as below |

**Caps:** the existing `alertEmailsPerDayPerUser` (30) is keyed `r:<recipientId>`. The recipient's
emails also count toward the company's 300 a day and the global cap.

**Resend tags:**
- `delivery`, `company` and `recipient=<rid>`;
- on confirmation emails, `confirm=<rid>` and `company`.

**Webhook:** finds the recipient from either tag.
- **Bounce:** `bounced`, and the delivery is `failed`.
- **Complaint:** `unsubscribed` (`complained`).

## 5. The emails

**Confirmation:**
- **From:** `alerts@`. **Reply-To:** `support@`. **Subject:** "Confirm low-stock emails from Bakery
  Co"
- **Body:**
  > Maya Lee, a manager of Bakery Co, asked Pilotbin to send Bakery Co's low-stock alerts to this
  > address: an email when an item runs low or someone reports it low, at most one per item every 12
  > hours.
  >
  > **[Confirm low-stock emails]** (the link works for 7 days)
  >
  > If you don't confirm, you won't get any. If you didn't expect this, ignore it, or
  > **don't email me about this again**.
- **Footer:** the operator line (`OPERATOR`, the mailing-address placeholder constant), as on
  every alert.
- **"Don't email me about this again"** is a `recipient-stop` link. It sets `unsubscribed`
  (`declined`), and the manager can't resend.
- **Naming the manager** is what CASL's third-party-referral exemption appears to require of a
  first message sent to ask for consent **(lawyer)**.
- **The manager's name and the company name** are `cleanName`d and escaped. The company name is
  free text a stranger will read (a phishing-style name is a risk, §9).

**The alert to a recipient:** the same subject and sentence as the managers' alert, with these
differences:
- **No "Open Tiramisu" button** (it needs sign-in). With Part B, the **Order** link is the email's
  only action, when the item has one.
- **Reported-low alerts** say "Tiramisu was reported low at Bakery Co.", without the reporter's
  name: it's an employee's name going outside the company (owner question, §10).
- **Footer:**
  > You get this because a manager of Bakery Co added this address to its low-stock emails and you
  > confirmed. Unsubscribe from Bakery Co's low-stock emails ·
  > Sent by Pilotbin, operated by …, [PO BOX ADDRESS TO BE CONFIRMED] …
- **No "Manage notifications" link.**
- **Headers:** `List-Unsubscribe` with the `recipient-stop` link.

**Pages** (static, no sign-in, both need a button press: mail scanners such as Outlook Safe Links
open links, so a GET must never confirm or unsubscribe):
- **`/confirm-alerts/?t=`:** "Get low-stock emails from Bakery Co?" with a **Confirm** button.
  - **Done:** "Done. Every email has a link to stop them."
  - **Bad or expired:** "This link doesn't work any more. Ask the person who added you to send a
    new one."
  - The company's name comes back from the callable only for a valid token.
- **`/u/`:** unchanged ("Stop low-stock emails?").

## 6. Settings screen

**Placement:** a section under My notifications, **"Other people who get low-stock emails"**. It
is managers only, since Settings is.

**The list** shows each address with a status pill:

| Status | Pill | Actions |
|---|---|---|
| `pending` | "Waiting for confirmation" | **Resend email**, **Remove** |
| `confirmed` | "Getting emails" | **Remove** |
| `unsubscribed` | "Unsubscribed" | **Remove** (no resend) |
| `bounced` | "Emails bounce" | **Remove** |

**Adding:**
- An email field, an **Add** button, and "2 of 5" beside it.
- Hint: "They'll get an email asking them to confirm. Nothing else is sent until they do, and every
  email lets them unsubscribe."

**States:**
- **Read-only company:** the list shows; Add and Resend are disabled with the existing read-only
  wording; Remove still works.
- **Empty:** "No one else gets these emails."
- **Errors:** map the codes in §3.

**Data:** a `useAlertRecipients` snapshot hook (managers can read, §8) and three callable
clients. Split into a list component and a form component, to stay under the 200-line rule.
Accessibility: labelled field, live region for results, 44 px targets.

## 7. The dev `emailAllowlist`

`pilotbin-dev` sets `platformConfig.notifications.emailAllowlist` (`@pilotbin.com` plus Resend's
test addresses), so dev can never email a real customer. With outside recipients, that guard
matters more: a manager on dev could type any address.

**What changes:**
- **The allowlist is checked at add, resend and every alert send.**
- **At add on dev:** an address outside the list is refused at once with `EMAIL_NOT_ALLOWLISTED`:
  "This test project only emails allowlisted addresses." So nobody waits for a confirmation that
  will never send.
- **Prod has no allowlist.** The operator cloud check should assert that the key is absent on
  `pilotbin-prod`; add the assertion if it isn't there.

**Testing with an outside address:** the owner adds that exact address to the dev allowlist
(entries can be whole addresses, up to 50), tests, then removes it. That's a runbook step, not a
code path. Resend's `delivered@`, `bounced@` and `complained@resend.dev` (covered by an
`@resend.dev` entry) exercise the webhook.

## 8. Firestore rules

```
match /companies/{companyId} {
  // alertRecipients: outsiders' addresses: managers of the company read (Settings lists them);
  // only the callables write. Employees never read them.
  match /alertRecipients/{recipientId} {
    allow get, list: if activeManager(companyId);   // the existing helper
    allow write: if false;
  }
  match /alertRecipientBlocks/{hash} {
    allow read, write: if false;
  }
}
```

- **Rules tests:** a manager reads and lists; an employee, a removed manager, another company's
  manager and a signed-out user are all denied; every client write is denied.
- **Registries:** the rules registry and the schema registry each get both collections; their
  completeness tests fail until they do.

## 9. Deactivation and deletion

| Event | What happens to the stored address |
|---|---|
| A manager removes the entry | The document is deleted. Its deliveries (no address) expire within 30 days. A block hash is kept only if the entry was unsubscribed or bounced. |
| The company is deactivated | Nothing is sent: both the fan-out and the send already check `status === 'active'`. Entries are kept like all company data (D-120); on reactivation, confirmed recipients get emails again. |
| `delete-company` | Both subcollections are registered, so the purge deletes them. |
| `delete-user --email <address>` | New per-company scan, like `invitesTo`: entries with that `emailKey` are deleted and counted in the report. This works for an address with no account (that path already exists). `--verify` checks none remain. Block hashes stay **(lawyer)**. |
| Audit log | Never holds the address. The log is immutable, so an address in it could never be deleted. |
| Resend | Keeps sent-email data for 30 days (already in the privacy questions). |

## 10. Owner and lawyer questions

1. **The cap:** 5 per company, the same on every plan (**decided**, D-183). It could become plan
   data later (D-016).
2. **Reporter's name** in reported-low emails to outsiders: **no** (decided, D-183).
3. **CASL (lawyer):**
   - Is the confirmation request covered by the referral exemption (it names the manager)?
   - Do the alerts after confirmation need anything beyond the recorded express consent,
     identification and unsubscribe?
   - Is keeping the block hash after removal right?
4. **Privacy policy (lawyer):** it must say we store addresses of people outside customer
   companies, at a manager's request. This session doesn't touch the legal pages.
5. **Removing an entry while the company is read-only:** allowed (class `account`; decided,
   D-183).

## 11. Tests

| Suite | What |
|---|---|
| Unit (`pnpm -w test`) | **Tokens:** each kind round-trips; one kind is refused as another; tampering; expiry; a stale nonce; the member token unchanged byte for byte. **Fan-out (pure):** recipients only when confirmed, not when the company is inactive, the 12-hour window, the delivery ID format. **Add:** the cap, duplicates, a member's address, the block, the allowlist at add. **The three rate limits**, failing closed. **Emails:** the confirmation and outsider templates (escaping, hostile company and manager names, no item link, the footer and unsubscribe on every email, `List-Unsubscribe`). **Webhook:** the recipient branches (bounce, complaint, confirmation bounce) don't touch members. **Send:** suppressed when unsubscribed or bounced between fan-out and send. **Screens:** the Settings section (each status, read-only, the counter, errors, a11y); the `/confirm-alerts/` page. |
| Emulators (CI) | **Callable batteries** for the five callables. **Tenant isolation** and the **entitlement contract** list the three company-scoped callables; their completeness checks already require it. **End to end:** add → the fake sender gets the confirmation → confirm with its token → `adjustStock` makes an item low → one dispatcher run → an email to the manager and to the recipient → a second run sends nothing → unsubscribe → the next alert is suppressed. **Rules** (§8). **The purge and delete-user** on the new collections. |
| E2E (CI) | Settings: add an allowlisted address and see "Waiting for confirmation"; the confirm page with a good and a bad token; Remove. |
| By hand on dev | The runbook step (§12). |

Mutation checks: drop the `confirmed` filter; drop the nonce comparison; drop the per-address
limit; drop the allowlist at add. Each should fail a test.

## 12. Runbook step (CLOUD_DEV_RUNBOOK, then RELEASE_RUNBOOK)

1. **Before deploying:** add the three rate-limit keys to `platformConfig.rateLimits` on the
   project. Without them, add and confirm fail closed with `INTERNAL`.
2. **Dev check:**
   1. In Settings, add an allowlisted address: you see "Waiting for confirmation" and get the
      email.
   2. Confirm: the pill turns to "Getting emails".
   3. Drop an item below its level: the manager and the recipient each get one email within 5
      minutes. The recipient's has no Open button, has the unsubscribe link, and passes
      SPF/DKIM/DMARC.
   4. Unsubscribe from it: "Unsubscribed".
   5. Add `bounced@resend.dev`: "Emails bounce".
   6. Add a non-allowlisted address: refused.
3. **Prod:** check that `emailAllowlist` is absent (the cloud check). No new secret, no new public
   HTTP function, so the private/public list doesn't change.

## 13. Estimate, risks, recommendation (Part A)

**About 7 commits, roughly 3–4 days:**

| # | Commit |
|---|---|
| 1 | Shared: the recipient and block schemas, the delivery schema change, rate-limit keys, error codes, the consent text, both registries, the rules and rules tests. |
| 2 | The link-token module, generalised (member token pinned), and the confirmation email template. |
| 3 | `addAlertRecipient`, `resendAlertRecipientConfirmation`, `removeAlertRecipient`, the manifest, the batteries. |
| 4 | `confirmAlertRecipient`, `unsubscribeEmail`'s new kind, and the `/confirm-alerts/` page. |
| 5 | Fan-out and send for recipients, the outsider email, and the webhook branches. |
| 6 | The Settings section, the E2E journey. |
| 7 | `delete-user` scan, the docs (D-183, DATABASE_SCHEMA, SECURITY, notifications.md, deletion-tools.md, the runbooks). |

**Risks:**
- **Abuse and sender reputation.** It's the first feature that emails people who never signed up.
  A misused company could make pilotbin.com look like a spammer while its DMARC is still at
  `p=none` and its reputation is new.
  - **Mitigations:** confirmation first; 5 per company; 3 confirmation emails a day per address
    across all companies; "don't email me again"; the block on re-adding; fixed wording, so the
    manager types nothing that is sent except the company and person names.
- **CASL** (§10): the open questions are for a lawyer, and the legal review isn't done.
- **Privacy:** outsiders' addresses at rest. Every manager of the company can read them, and
  deletion needs the operator tool.
- **Phishing via names:** the company name is free text sent to a stranger. It's escaped and cut
  to 80 characters, but mail apps may still auto-link a URL-looking name.
- **Test load:** three more company-scoped callables in tenant isolation (each gets an emulator
  worker; the 3-part split, D-088, absorbs it).
- **Schedule:** about 2.5 weeks to the end-of-November launch, with the member email pipeline
  itself not yet run in prod.

**Recommendation: after the prod release.**
- It isn't needed to launch.
- It adds a new kind of public surface (emails to strangers, two public link flows), with CASL
  questions open.
- It's safest once the member alerts have run cleanly in prod for a couple of weeks and DMARC has
  moved past `p=none`.

---

## Part B: an Order link in the alert email

**Built (D-182, 2026-11-12)** as below: https only, the domain in the link text, no SMS change.
Resend turned out to have no per-email tracking option (tracking is a domain setting, active only
with a verified tracking subdomain), so the check is the runbook's Resend step 7 plus a test that
pins the request body's keys.

**The field:** `orderLink` on `companies/{cid}/items/{id}` (D-097, amended by D-114).
- **Optional.**
- **Format:** stored only in its normalised form (`orderLinkStoredSchema`): `https://` only, at
  most 500 characters, no whitespace or control characters, no username or password, parsed by the
  WHATWG URL parser.
- **Never stored:** `http://`, `javascript:` and every other scheme. The forms complete `http://`
  to `https://` before sending; the server refuses anything else.
- **Existing helper:** `orderLinkHost(href)` gives the host without `www.` (punycode for an
  internationalised name, so no look-alike letters). The item page's `order-link.tsx` already uses
  it.
- **Not in the low-stock event's payload**, and it shouldn't be: the payload is small scalars, and
  the link may change after the event.

**The design:**
1. **Where it comes from:** `prepare` reads the item in its transaction (one more read per email).
   That gives the current link. An archived or deleted item just has no button.
2. **Re-checked at send:**
   - The link must pass `normalizeOrderLink` **and** equal its normalised form; otherwise it's
     dropped and the email goes without it.
   - You asked for "http and https". Only `https` can ever be stored, so the email shows `https`
     links only. That is stricter than asked; a legacy or imported value that isn't normalised is
     dropped, not repaired.
   - A shared helper, `emailOrderLink(value) → { href, host } | null`, does both checks.
3. **HTML:**
   - Shown next to the item's sentence as a second bordered link-button: **Order from
     amazon.ca**. The domain is part of the link text, so a reader sees where it goes, and a
     screen reader hears it too.
   - `href` and host go through `escapeHtml`; `&` in a query becomes `&amp;`, and quotes can't
     break the attribute.
   - `rel="noreferrer"`.
4. **Plain text:** a line `Order from amazon.ca: https://…`. The link has no whitespace (the
   normalised form can't), so it can't inject a line.
5. **Click tracking:**
   - Resend's tracking is a **domain setting**, already off by the owner's step (CLOUD_DEV_RUNBOOK,
     "open tracking off, click tracking off"). Our API call sets no tracking option.
   - Whether Resend's send API has a per-email override needs checking while building.
   - **Tests:** the outgoing payload has no tracking fields, and the HTML's `href` equals the stored
     link exactly.
   - **Dev check:** the received email's link points at the shop, not a Resend redirect domain.
6. **Which emails:** both item alerts, "low/out of stock" and "reported low" (both are "go order
   this"), to managers and, if Part A is built, to outside recipients. For outsiders it becomes the
   email's only action.
7. **Note:** whoever can edit an item's order link (managers, and employees where the edit switch
   allows) decides a link that lands in managers' inboxes. Showing the domain is the mitigation; the
   server already refuses non-https links and credentials.

**SMS: recommend no.**
- **Length:** today's text is at most about 146 characters (one GSM-7 segment, 160). An order link
  of up to 500 characters makes it 2–5 segments (153 each), so up to about 5× the cost per alert.
  Characters like `~` or `^` count double in GSM-7.
- **Delivery:** links to third-party domains in toll-free texts are a delivery risk with Canadian
  carriers' filtering and Twilio's toll-free verification (declared sample messages).
- **Security:** SECURITY §10 keeps texts to one link and no inventory details; a supplier URL says
  what the company buys and where.
- **The alternative already exists:** the text's item link opens the item page, where the order
  link is one tap away.

**Files to change:**
- `packages/shared/src/schemas/order-link.ts`: `emailOrderLink`, plus its test.
- `functions/src/features/notifications/repo/notification-refs.ts`: `itemRef`.
- `functions/src/features/notifications/service/send.ts`: read the item, pass the link.
- `functions/src/features/notifications/email/alert-email.ts`: the button, the text line.
- `functions/src/features/notifications/email/alert-email.test.ts`.
- `functions/src/features/notifications/service/dispatch.test.ts`.
- `docs/design/notifications.md` §22, and a DECISIONS line.

**Tests:**
- **Template:**
  - with and without a link;
  - a link with `&`, `"` and `'` in its query, escaped in the HTML and verbatim in the text;
  - an IDN host shown in punycode;
  - `http:`, `javascript:`, a non-normalised value and a 501-character value: all dropped;
  - the link text includes the host.
- **Send:**
  - the item read;
  - an item with no link;
  - an item deleted after the event;
  - the link changed after the event (the new one is used).
- **Emulator end-to-end (CI):** the fake sender's HTML and text contain the link.

**Estimate:** **1 commit, about half a day.** Risk is low: one read and one template change, no new
recipients. **It can go before the prod release.**
