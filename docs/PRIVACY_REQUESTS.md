# Privacy requests

Status: **in force, 2026-11-14 (D-192).** For one person to follow, start to finish. The Privacy
policy promises what this does: we check it's you, answer within 30 days (or say why we need
longer), and say what we keep and why. Nothing here is legal advice
([design/legal-revisit-with-counsel.md](design/legal-revisit-with-counsel.md) L25). A security
problem is [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md), not this.

**Who answers:** the Privacy Officer (the founder), from privacy@pilotbin.com. Nobody else.

---

## 1. A request arrives

- **Where:** privacy@pilotbin.com (Namecheap Private Email). A request sent to support@ or hello@ is
  the same request: forward it to privacy@ and handle it here. The clock starts the day it reached
  any of them.
- **What counts:** anyone asking to see, correct or delete their personal information, or to stop
  our emails, or complaining about how we handled it. They don't need to use any special words.
- **Open the log entry now** (§4), even before you've checked who it is.
- **Reply within 2 business days:** "We've received your request (ref PR-…). We'll answer by
  <due date>." If you need to check it's them, ask in the same reply (§2).

## 2. Check it's them

- **An account** (see, correct or delete it): the request must come from **the email address of the
  Pilotbin account**. Find it: Firebase console → `pilotbin-prod` → Authentication → search the
  email. If it came from another address, reply: "Please send this from the email address you use
  to sign in to Pilotbin." Don't act until they do.
- **A company** (delete it, or its data): from the email of **one of its active managers**. The
  deletion tool checks this (`--requester`, RELEASE_RUNBOOK §15.2).
- **A waitlist entry or a contact message:** from that same email address.
- **Never** ask for a password, an ID document or a photo. If the address can't be confirmed, say
  so in the reply and record it; that is an answer.
- An employee asking about **a company's records** of them (its history, its member list): their
  own account and profile are ours to answer; the company's records are the company's. Tell them
  we've asked the company's managers, and ask the managers (from privacy@) within the same 30 days.

## 3. The clock

- **30 calendar days** from the day the request arrived (not from when they verified).
- **Extending:** only if answering in 30 days would unreasonably interfere with running Pilotbin,
  or you need to consult someone (for example the company's managers) and can't in time. Up to
  **30 more days**. You must tell them **before the first 30 days end**: the new date, why, and
  that they can complain to the Office of the Privacy Commissioner of Canada (priv.gc.ca). Record
  it.
- Late is a failure even if the answer is right: put the due date in your calendar the day it
  arrives.

## 4. The log

Kept **privately**, outside the repo and outside Firestore (a spreadsheet in your own storage),
backed up, for **at least 24 months** after a request is closed. One row per request:

| Field | What goes in it |
|---|---|
| Ref | `PR-YYYY-NNN` |
| Received | Date and time, and the address it came to |
| From | The sender's email address |
| Type | access, correction, deletion, stop emails, complaint, other |
| About | uid and/or company ID (no copies of the data itself) |
| Verified | How (reply from the account's email, manager check) and when; or "could not" |
| Due | Received + 30 days |
| Extension | No; or the new date, the reason, and when they were told |
| Steps | What you ran or changed, with dates (commands, console edits) |
| Answered | Date, and a one-line summary of the answer |
| Kept, and why | Anything not deleted or not given, and the reason |
| Closed | Date |

A deletion's row is also the record RELEASE_RUNBOOK §15.3 needs after a backup restore: keep the
company ID or uid and the date in it.

## 5. Doing it (today, by hand)

### See their data (access)

Collect into one file for them; leave out other people's personal information.

1. **Account:** Firebase console → Authentication → the user: email, sign-in method, created, last
   sign-in.
2. **Profile:** Firestore → `users/<uid>`: every field (name, email, verified, terms version, when
   and how agreed, email status). Its subcollections: `memberships`, `notificationSettings`,
   `private` (only if they set up texts).
3. **Each company they're in** (from `memberships`): `companies/<cid>/members/<uid>` (name, email,
   role, status).
4. **What they did in each company** (the company's records): query `auditLog` where `actorUid` ==
   uid, and `stockMovements` where `performedBy` == uid. Give a summary (counts by kind, the date
   range) and the entries themselves if they ask; agree it with the company's managers first (§2).
5. **Website forms:** Firestore → `siteWaitlist` where `email` == their address, and
   `siteContactMessages` and `siteBookingRequests` (D-203) where `email` == their address.
6. **Trial records:** say that keyed hashes of their email and account ID exist, kept 3 years after
   their last trial, and can't be read back into either.
7. **Email:** our messages with them in the privacy@, support@ and hello@ mailboxes.
8. **Logs:** say that our server logs hold their account ID for 30 days; give them only if asked.

Reply from privacy@ with the file attached, to the verified address only.

### Correct it

- **Their name:** there's no in-app way yet. Edit `displayName` in `users/<uid>` and in
  `companies/<cid>/members/<uid>` for each company. Past entries in a company's history keep the
  name they had then (the company's record of who did what, counsel list L7); say so.
- **Their email address:** change it in Authentication (the user → edit email). The profile's copy
  updates the next time they sign in.
- **A company's data** (an item, a supplier contact): the company's managers correct it in the
  app; point them there.

### Delete it

- **An account or a company:** RELEASE_RUNBOOK §15.2 (dry run, `--apply`, `--verify`; for an
  account, `--verify` again an hour later).
- **Only a waitlist entry or contact messages:**
  ```bash
  pnpm site-forms --project pilotbin-prod --delete <email>           # shows what it would remove
  pnpm site-forms --project pilotbin-prod --delete <email> --apply   # removes it (type "delete")
  ```
- **Stop our emails:** low-stock emails: they turn them off in Settings, or set
  `users/<uid>/notificationSettings/<cid>` `email.stockAlerts` to `off` for each company. Waitlist
  emails: delete the entry (above).
- **Tell them** what was deleted, and what stays and why: the free-trial records (3 years), each
  company's history entries with their former name, logs (30 days), backups (up to 28 days),
  deleted files (7 days).

### A complaint

Answer what you can, the same way. Always end with: "If you're not satisfied, you can complain to
the Office of the Privacy Commissioner of Canada (priv.gc.ca)." A complaint is a counsel trigger
(design/legal-revisit-with-counsel.md): note it there.

## 6. Close it

Reply sent, the log row complete (Answered, Kept and why, Closed). Done.
