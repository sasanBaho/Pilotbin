# The legal release (D-174)

Status: **built 2026-11-10, not deployed.** For launch at the end of November 2026. The text
goes to a lawyer before live payments; nothing here is legal advice. Related: D-171 (the pages and
agreement), D-173 (export), D-177 (deletion), D-178 (billing), D-179 (QR), D-180 (email alerts).

## 1. The facts applied

- **Operator:** Sasan Baho, sole proprietor, Ontario, Canada, operating as Pilotbin.
- **Privacy contact:** privacy@pilotbin.com.
- **Since D-186 (2026-11-13):** no PO box. The address is `OPERATOR_ADDRESS` = "Ontario, Canada"
  until a real mailing address exists; the legal name is the one placeholder
  (`OPERATOR_LEGAL_NAME`), refused for production by the predeploy checks. The questions below
  move to [legal-revisit-with-counsel.md](legal-revisit-with-counsel.md); the pages were redrafted
  in phase 2 (D-187, [legal-update-plan.md](legal-update-plan.md)). Kept below as written then:
- **Mailing address (superseded):** one placeholder, `OPERATOR_MAILING_ADDRESS` = "[PO BOX ADDRESS TO BE
  CONFIRMED]" in `packages/shared/src/constants/operator.ts`. The site reads it from there
  (`site.config.mjs` reads the shared constants' source, since the site's build runs in plain
  Node), and so do the alert emails. The PO box is a one-line edit; never a home address.
- **The version:** `TERMS_VERSION` 2026-11-09 → **2026-11-10**. The site shows it from the same
  constant, so the "Last updated" line can't drift. Everyone agrees again on their next visit
  (D-171's accept screen, unchanged).

## 2. What changed, page by page

**Privacy policy** (`/privacy`):
- Names the operator and the privacy contact; a closing operator block with the mailing address.
- **New:** low-stock emails (on for managers, the stop link, what an email holds); Excel export
  (made on request, no copy kept); billing data held by Pilotbin (plan, status, Stripe IDs).
- **Service providers:** Stripe (what we send, what the manager gives at checkout, US and
  elsewhere, its policy), Resend (US, 30 days), Twilio (SMS **planned**, not available), and a
  sentence on processing outside Canada.
- **Retention:** backups stated plainly (daily kept 14 days, weekly kept 98 days, point-in-time
  7 days; deleted data leaves them within 98 days; a restore re-applies deletions); logs 30 days;
  alert email records 30 days; billing records and Stripe's invoices as tax records.
- **Import retention corrected:** the problem report goes with the file after 30 days, and the
  rows read from the file **stay with the company's import** (their cleanup was deferred in
  Phase 7, so they are kept for as long as the company exists). The old sentence implied only
  "results" stayed. DATABASE_SCHEMA §10 said the rows went after 30 days; corrected.
- **Deletion on request:** how to ask, the check, the operator tools; what a company deletion and
  an account deletion remove; the last-manager rule; what stays (a record with no personal
  information, trial records, Stripe invoices, logs and backups until they expire).
- Access and correction through privacy@pilotbin.com, an answer within 30 days, and the Privacy
  Commissioner of Canada.

**Terms of service** (`/terms`):
- The parties: Sasan Baho, sole proprietor, operating as Pilotbin; acceptance for a business.
- **Free trial** (its own section) and **Paid plans and billing:** plans and limits, currencies
  (USD, or the same amounts in CAD; one currency per company), subscribing (the rest of the trial
  kept with 2 or more days left), automatic renewal, cancelling at the end of the period,
  upgrades now and downgrades at period end (nothing removed over a lower limit), no refunds for
  partial periods (with a statutory-rights carve-out), failed payments (7 days of access, then
  read-only; Stripe retries about 2 weeks, then cancels), taxes, 30 days' notice of a price
  change, deactivating doesn't stop billing, deleting cancels at once, the seller on invoices.
- Removed: "Billing hasn't started…", "Export to Excel is planned before launch", "which during
  the beta is nothing".
- Export to Excel at any time, read-only included; the contact block with the operator.

**The rest of the site:** "(arrives before launch)" removed from every Excel export mention (16 places: the feature cards, plan lists, comparison tables, FAQs and About). "Pricing is confirmed
before launch" is left for billing slice 4, with the site's pricing work.

**Unchanged on purpose:** the waitlist and contact consent wording (`SITE_CONSENT_TEXTS`), which
is still accurate; the accept screen and `ensureProfile`.

## 3. Questions for a lawyer (with my recommendation)

1. **CASL, low-stock emails on by default for managers.** Are they commercial electronic
   messages, or service messages about a product the company already uses? **Recommend:** keep
   them on by default as service messages, with the identification and the one-click stop
   already in every email.
2. **CASL, the mailing address.** Does a PO box meet the "mailing address" requirement for the
   emails and the pages? **Recommend:** a PO box; set it before any email reaches a customer.
3. **Cross-border processing** (Firebase Authentication, Stripe, Resend in the US; Twilio when
   SMS comes). Is the notice in the policy enough under PIPEDA? **Recommend:** notice is enough
   for PIPEDA; ask about Quebec (Law 25 asks for an assessment before data leaves Quebec).
4. **Quebec customers: French.** The Charter of the French Language requires French for
   contracts of adhesion. **Recommend:** no sign-ups marketed to Quebec until French versions
   exist, or have the pages translated before launch.
5. **Backups kept up to 98 days** after a deletion (the weekly backup). *(Since 2026-11-14,
   D-194: 28 days in prod.)* **Recommend:** shorten
   the weekly backup's retention to 35 days, unless the lawyer is comfortable with 98 disclosed.
6. **Trial records kept 3 years after an account is deleted** (keyed hashes). **Recommend:**
   keep them, as fraud prevention, disclosed as now.
7. **Names in a company's history after a person's account is deleted.** **Recommend:** keep
   them as the company's record; anonymise only if the lawyer says a request requires it.
8. **Invoices kept at Stripe after deletion "as long as tax law requires".** **Recommend:** the
   accountant confirms 6 years (CRA), and the page then says 6 years.
9. **Refunds:** no refunds for partial periods, with "doesn't limit any refund the law entitles
   you to". **Recommend:** keep, and state that Pilotbin is sold to businesses.
10. **Automatic renewal and price changes.** Ontario's consumer protection rules may apply if a
    sole proprietor buys for themselves. **Recommend:** keep 30 days' notice of a price change,
    and send a reminder before a yearly renewal (Stripe's upcoming-renewal email).
11. **"As is" during the beta, now alongside paid plans.** **Recommend:** keep it while the beta
    lasts; replace it with a reasonable-care promise once the beta ends.
12. **The liability cap** (what you paid in the 12 months before the claim). **Recommend:** keep.
13. **Governing law and the courts of Ontario.** **Recommend:** keep (it may not bind consumers
    or Quebec).
14. **Accepting for a business** ("you confirm that you may do so for it"). **Recommend:** keep.
15. **Taxes.** "Prices don't include taxes; added where we're required to charge them." When
    must Pilotbin register for GST/HST (the $30,000 small-supplier threshold), and must consumer
    prices show tax? **Recommend:** the accountant decides registration; Stripe Tax stays off
    until then.
16. **The business name.** Operating as "Pilotbin" rather than his own name may need a business
    name registration in Ontario. **Recommend:** register it before live payments.
17. **Pilotbin's role for a company's data** (a service provider handling the company's records,
    or responsible for them). **Recommend:** add a sentence that the company decides what its
    data holds and Pilotbin processes it for the company, if the lawyer agrees.
18. **The 30-day answer to access requests.** **Recommend:** keep (PIPEDA's limit).
19. **Age.** The pages don't mention minors. **Recommend:** add "for businesses, 18 or over".
20. **CASL, the SMS consent words.** Do the words a manager agrees to before texts start
    (`SMS_CONSENT_TEXTS`, version `sms-2026-11-10`, in `packages/shared/src/schemas/sms.ts`) meet
    CASL's express-consent rules? They read: "Text me Pilotbin low-stock alerts at {phone}. Up to
    10 texts a day. Message and data rates may apply. Reply STOP to stop, HELP for help." The
    server records the version, the exact words with the number, and the time. **Recommend:** keep
    them, adding what the lawyer asks for; a change is a new version, and the old one stays so
    existing records still read.
21. **The STOP list after an account is deleted.** A number that replied STOP stays in
    `smsOptOuts` after the person's account is deleted. **Recommend:** keep it, since that is what
    keeps texts from going to that number again; START removes the block.

## 4. Pending: apply only when SMS goes live in production

Texts (D-180 §12) are built but switched off (`featureFlags.smsAlerts`). **Until texts are on in
production, both pages keep saying SMS is "planned"** (the privacy page's Twilio line stays as it
is). When they go live, apply the text below, bump `TERMS_VERSION`, and fill in the one blank
from what Twilio offers (CLOUD_DEV_RUNBOOK §72 step 6). Ready to paste, in the pages' voice.

**Privacy policy**

Under "What the app collects", add:

> Low-stock texts, if you turn them on (Premium only): your mobile number; the record of your
> agreement to receive texts, with the version and the exact words you agreed to, your number and
> the time; your choice, for each company, of whether to get texts; and a record of each text
> alert (which item it was about, who it was for, and whether it was sent), without your number.

Add a section after "Low-stock emails":

> **Low-stock texts**
>
> On the Premium plan, a manager can also get a text when an item runs low. You add your mobile
> number in the app's Settings and confirm it with a 6-digit code we text to you; we keep the code
> only as a scrambled hash, for 10 minutes. Texts start only after you agree to the words shown
> next to the button. A text gives a link to the item and the company's name, never the item's
> name. To stop, reply STOP, or turn texts off or remove your number in Settings. Reply HELP for
> how to manage them.

Under "Where it's stored, and who processes it", replace the line about text messages with:

> Text messages: low-stock texts are sent through Twilio, from its servers in the United States.
> Twilio receives the phone number and the message, and keeps its message logs for
> [TWILIO MESSAGE-LOG RETENTION, FROM TWILIO'S SETTINGS].

Under "How long the app keeps it", add:

> - Your mobile number and your agreement to texts: until you remove the number, or your account
>   is deleted.
> - Records of text alerts: 30 days.
> - A number that replied STOP: kept, even after the account is deleted, so we never text it
>   again. Replying START removes the block.

**Terms of service**

Under "Paid plans and billing", add:

> **Low-stock texts.** Texts are a Premium feature. Message and data rates from your mobile
> carrier may apply. If a company leaves Premium, its texts stop; each person's setting is kept
> for if it comes back. We don't guarantee that a text arrives: if sending one times out, we don't
> send it again, so you never get it twice.

## 5. Not done here

- Live payments (billing slice 4): wait for this review.
- The site's pricing text ("Pricing is confirmed before launch").
- French versions.
