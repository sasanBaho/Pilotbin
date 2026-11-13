# Incident response and breach procedure (draft for the owner to adopt)

Status: **DRAFT, 2026-11-13 (D-187). Not in force until the owner adopts it** (record the date in
DECISIONS.md, and move it to `docs/INCIDENT_RESPONSE.md`). The Privacy policy's security section
promises what this procedure does, so it must be adopted before the legal release
(RELEASE_RUNBOOK §10.4). Nothing here is legal advice; the reporting rules are PIPEDA's breach
regulations as the owner understands them, to confirm with counsel at a trigger
([legal-revisit-with-counsel.md](legal-revisit-with-counsel.md) L9).

**Who:** the Privacy Officer (the founder) runs every step. There is no one else; write down who
you told and when, so a second person could pick it up.

---

## 1. What counts

- **A security incident:** anything that may let someone see, change, copy or delete Pilotbin data
  they shouldn't, or stop Pilotbin working: a leaked secret or key, a rule or callable that lets a
  member reach another company, a compromised Google, GitHub, Resend, Namecheap or email account,
  a lost laptop with an export or a signed-in console, a report from a customer or a researcher, an
  alert ("prod error", the integrity heartbeat), an unexpected IAM change or deploy.
- **A breach of security safeguards** (PIPEDA): the loss of, unauthorized access to, or
  unauthorized disclosure of personal information, from a failure of our safeguards or the lack of
  them. Every breach is an incident; not every incident is a breach.

## 2. Severity

| Level | Meaning | Examples | Start within |
|---|---|---|---|
| **S1** | Personal or company data exposed to someone outside its company, or still exposed | Cross-company read; leaked service credentials; compromised owner account | Immediately |
| **S2** | A real risk of exposure, or data loss, not confirmed | A rule bug found before anyone used it; a secret possibly exposed; data deleted by mistake | Same day |
| **S3** | No personal data at risk | An outage; a failed deploy; a report that turns out wrong | Next working day |

When unsure, treat it as the higher level.

## 3. The steps

### 3.1 Open the record (minute 0)
Copy the template in §6 into a private document (outside the repo: it may name people). Note the
time you learned of it, how, and the first facts. Every later step adds a line with the time.

### 3.2 Contain (S1 and S2: first, before investigating fully)
Use the smallest step that stops it:

- **A company's data at risk:** suspend it,
  `pnpm operator suspend-company --project pilotbin-prod --company <id> --reason "incident <date>" --apply`
  (blocked access, export still possible; logged in `operatorAuditLog`).
- **A user account compromised:** Firebase console → Authentication → the user → **Disable
  account** (stops new sign-ins; ID tokens already issued stay valid up to an hour).
- **A feature misbehaving:** its flag off in `platformConfig/global` (`notifications.enabled:
  false`, `featureFlags.billingCheckout`, `featureFlags.smsAlerts`, `featureFlags.companyCreation`).
- **A function or rule at fault:** roll back that release (RELEASE_RUNBOOK §8.9 for functions and
  rules, §3.2 for the web app).
- **A secret exposed:** rotate it at the provider, then
  `pnpm exec firebase functions:secrets:set <NAME> --project pilotbin-prod`, and redeploy the
  functions that bind it (`NOTIFY_LINK_KEY` breaks sent unsubscribe links; record that).
  `TRIAL_CLAIM_HMAC_KEY` must not be rotated without a plan (it would reset every trial claim).
- **The owner's Google, GitHub or email account:** change the password, sign out other sessions,
  check two-step verification and recovery options, review recent activity and authorised apps.
- **Something else needed?** Do it, and record exactly what.

Don't delete logs or data that show what happened; copy what you need into the record.

### 3.3 Investigate (within 24 hours for S1, 3 days for S2)
Find out, and write down:
- what happened, when it started, when it stopped;
- which projects, companies and people (counts first; names only in the record);
- what kind of information (account emails, names, company data, supplier contacts, photos,
  imported files);
- whether someone actually accessed it, and who, if known.

Where to look: Cloud Logging (`resource.type="cloud_run_revision"`, the functions' logs, request
logs), Cloud Audit Logs (admin activity; data access if enabled), Firebase Authentication's user
list, `operatorAuditLog`, each company's `auditLog`, GitHub's security log, the providers'
dashboards (Resend, Namecheap, Stripe when live).

### 3.4 Decide: real risk of significant harm (RROSH)
For a breach of personal information, weigh:
- **Sensitivity:** an email address alone is lower; a password, government ID, health information,
  or financial information is high (Pilotbin's terms ban the last three, but a customer might
  still have put them in notes or files).
- **Probability of misuse:** was it actually accessed? by whom? for how long? is it still out
  there? was it encrypted? could it be used for fraud, phishing or embarrassment?

Write the reasoning down, whatever the answer. "Significant harm" includes humiliation, damage to
reputation or relationships, loss of employment or business opportunities, financial loss,
identity theft and damage to credit.

### 3.5 Report and notify (only if RROSH; "as soon as feasible")
1. **The Office of the Privacy Commissioner of Canada:** the breach report form on priv.gc.ca
   (it asks for the circumstances, the date or period, the information involved, the number of
   people, the steps taken, the notifications made, and a contact).
2. **The people affected,** directly (email), with: what happened and when; what information;
   what we've done; what they can do (change a password, watch for phishing); how to reach the
   Privacy Officer; and that they can complain to the OPC. Use the template in §6.
3. **The companies whose data it involves** (their managers), even when not individually
   required, since it's their data: what happened, which of their records, what we did.
4. **Others who can reduce the harm** (for example a provider, a bank, the police), if any.
5. **A provincial commissioner** if a provincial law applies (Alberta has its own duty to report);
   check at the time.

If there is **no** RROSH, still tell affected companies when their data was involved, unless there
is a reason not to (write it down).

### 3.6 Fix and recover
The lasting fix, with a test that would have caught it (AI_DEVELOPMENT_GUIDE's rules apply).
Restore data from a backup only by the restore runbook (when it exists; RELEASE_RUNBOOK, D-177
slice 6), re-applying deletions made since.

### 3.7 Review (within 5 working days of closing)
In the record: the cause, what worked, what didn't, and changes to make (code, runbooks, this
procedure). Add a line to DECISIONS.md if a decision changed.

## 4. Records (PIPEDA: every breach, at least 24 months)

Keep the record of **every breach of security safeguards involving personal information**, with
or without RROSH, for at least 24 months after the day we decided it was a breach, with enough
detail to show whether it met the threshold. Keep incident records that weren't breaches too, for
the same period. Store them privately (not in the repo, not in Firestore), backed up.

## 5. Contacts

- **Reports to us:** privacy@pilotbin.com, until a security@ address and
  `/.well-known/security.txt` exist (legal-update-plan.md Part 4, D3).
- **OPC:** priv.gc.ca, "Report a privacy breach at your business".
- **Providers' security contacts:** Google Cloud support, GitHub, Resend, Namecheap, Stripe (when
  live): note each account's support page in the record template when adopting this.

## 6. Templates

**The record:**
```
Incident <date>-<n>   Severity: S1 / S2 / S3   Status: open / contained / closed
Learned of it: <time, how, from whom>
Timeline: <time> <what happened or what we did>
Systems: <projects, services>
Data: <kinds of information>   People: <count>   Companies: <count>
Accessed?: <yes / no / unknown, evidence>
Breach of security safeguards?: <yes / no, why>
RROSH?: <yes / no; sensitivity; probability of misuse; reasoning>
Reported to OPC: <date, reference> / not required because …
People told: <date, how, count>   Companies told: <date, count>
Cause: …   Fix: …   Review: <date, notes>
```

**To the people affected:**
```
Subject: About your information at Pilotbin

On <date>, we found that <what happened, plainly>. It involved your <information>. 
We have <what we did>. We've reported it to the Office of the Privacy Commissioner of Canada.
You can <what they can do>.
Questions: <Privacy Officer>, privacy@pilotbin.com. You can also complain to the Office of the
Privacy Commissioner of Canada (priv.gc.ca).
<Legal operator name>, operating as Pilotbin, <address>
```
