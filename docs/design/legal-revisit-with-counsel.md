# Revisit with counsel (D-186)

Status: **kept up to date; no lawyer engaged yet (owner, 2026-11-13).** The Privacy policy and
Terms are the owner's best-effort text, drafted conservatively (D-187). Nothing here is legal
advice. Each item below records the position the pages take today, so a lawyer can review them
together when a trigger fires.

## When to engage counsel

Whichever comes first:

1. **20 paying customers**, or
2. **the first enterprise customer**, or any customer asking for a DPA, an SLA or a security
   questionnaire, or
3. **the first customer in a regulated field** (health, dental, pharmacy, cannabis, financial, or
   anything that stores regulated information), or
4. **a breach of security safeguards, or a privacy complaint** (to us or to a regulator), or
5. **a decision to market Pilotbin in Quebec** (or a French version), or
6. **before taking live payments**, for the billing terms only, if the owner wants them reviewed
   then (not a requirement under D-186).

When one fires, take this list, the current pages (`apps/site/src/index.html`, the `privacy` and
`terms` views), [legal-update-plan.md](legal-update-plan.md) Part 1 (what's true) and
[legal-release.md](legal-release.md) §3 (the earlier 21 questions).

## The items and the position taken

| # | Topic | Position the pages take today | What to ask |
|---|---|---|---|
| L1 | **Liability cap** (review 3.3) | Indirect losses excluded; total liability for all claims limited to the greater of 12 months' fees and CA$100; nothing limits what the law doesn't allow (fraud, wilful misconduct named) | Is a CA$100 floor enough during a free beta? Carve-outs for privacy or confidentiality breaches? Enterprise caps? Enforceability against a sole proprietor buyer |
| L2 | **Indemnity** (3.2) | A narrow customer indemnity: third-party claims caused by company data put in without the right, or the customer breaking the terms or the law, "to the extent you caused it"; we notify promptly and let them take part | Proportionate? Procedure (notice, control of defence, settlement)? Mutual indemnity for IP? |
| L3 | **Quebec** (2.7, Law 25, Charter of the French Language) | Not marketed in Quebec at launch; pages in English only; no Quebec clause | Does accepting a Quebec sign-up trigger French-first obligations for contracts of adhesion? Law 25 transfer assessment before data leaves Quebec? Should sign-up exclude Quebec? |
| L4 | **Other provinces** (Alberta PIPA, BC PIPA) | "Canada's privacy laws, including PIPEDA"; complaints to the OPC "or your province's privacy commissioner where its law applies" | Which laws apply, given customers' and employees' locations? |
| L5 | **United States customers** | Prices in USD exist; no US-specific text | State privacy laws (e.g. California) at our size? Any consumer-law exposure (B2B only, 18+)? |
| L6 | **Trial-prevention hashes** (2.4) | Keyed hashes of email and account ID, kept 3 years after the last trial, then deleted (once the expiry is built, Part 4 D1), kept after account deletion, used for nothing else | Is 3 years after erasure defensible? Is the keyed hash personal information? |
| L7 | **Names kept in a company's history** after account deletion (2.4, 5.1, deletion Q1) | Kept as the company's record; email removed; anonymisation not built (slice 7) | Who controls employee activity records (company or Pilotbin)? When must we de-identify on request? |
| L8 | **Pilotbin's role** for company data (2.5, review §8) | "We handle a company's data on its behalf"; the company is responsible for having the right to put others' information in | Service provider / processor language needed? Should a DPA be offered by default? |
| L9 | **Breach duties** (2.2) | Investigate, contain; RROSH → report to the OPC and tell individuals and affected companies "as soon as we can"; records 24 months; procedure in [INCIDENT_RESPONSE.md](../INCIDENT_RESPONSE.md) | Timelines, provincial duties, what to tell customer companies (contractual) |
| L10 | **CASL** for the waitlist (§4) | No marketing email until a real mailing address and consent evidence exist (D-186); consent is a button press under the wording, no checkbox | Is a button press with adjacent wording express consent? Contents of the first email? Is "Ontario, Canada" enough identification until then (not used for marketing) |
| L11 | **CASL** for alert emails (legal-release Q1) | Service messages, on by default for managers, one-click stop, sender line with legal name and "Ontario, Canada" | Commercial or not? Is a city/province enough as the address in a service email? |
| L12 | **SMS consent** (legal-release Q20–21) | SMS stays off; consent wording in `SMS_CONSENT_TEXTS` | As written there |
| L13 | **Backups up to 28 days** (2.4, deletion Q3) | **Since 2026-11-14 (D-194):** prod's weekly backup kept 28 days (was 98); the page says deleted data leaves backups "at most 28 days later" and describes prod (dev differs on purpose) | Is 28 days, disclosed, enough? Wording |
| L14 | **"As is" during the beta** (legal-release Q11) | Kept; no SLA | When the beta ends or payments start |
| L15 | **Suspension** (3.5) | Security threat, compromised account, fraud or abuse, legal requirement, serious or repeated breach; notice and a chance to fix "where we reasonably can"; export stays available unless the law or the security problem prevents it | Appeal process? Notice periods? |
| L16 | **IP and feedback** (3.6) | Ours or licensors'; limited, non-exclusive, non-transferable right; feedback usable without paying, never by sharing company data or confidences | Standard enough? |
| L17 | **Confidentiality** (3.7) | We keep company data confidential, share only with listed providers or when the law requires (telling them first where allowed); a light duty on the customer | Mutual and fuller for enterprise; align with a DPA |
| L18 | **Ending the beta / access** | At least 30 days' notice "where we reasonably can", to export | Enough? |
| L19 | **Governing law and forum** (legal-release Q13) | Ontario law and courts | Binding on consumers or Quebec? (We are B2B, 18+.) |
| L20 | **18+ and business use only** | Required in the Terms; privacy: not meant for under 18 | Sole proprietors buying "for a business": consumer protection exposure? |
| L21 | **Sensitive data ban** (2.5) | Patient or health records, payment card numbers, government ID numbers banned; nothing enforces it technically | Enough for dental and other clinics? Add contractual remedies? |
| L22 | **Paid-plan terms** (3.8, legal-release Q9, Q10, Q15) | Not in the pages: "paid plans aren't open yet"; the D-174 billing text is held (legal-update-plan.md Part 4) | Refunds, auto-renewal, price-change notice, taxes, registration |
| L23 | **The operator** (legal-release Q16) | **Settled 2026-11-14 (D-193):** 1000750296 Ontario Incorporated (OCN 1000750296), business name "Pilotbin" registered (transaction 3485435); the pages read "1000750296 Ontario Incorporated, operating as Pilotbin" | Is "operating as Pilotbin" with the numbered corporation enough on invoices and in CASL identification? Should the corporation's name appear anywhere else? |
| L24 | **The email provider behind our addresses** | Named since 2026-11-13: Namecheap (Private Email), "which may store [email] outside Canada" (the owner hasn't verified where its servers are) | Is "may store outside Canada" enough, or must the location be found and stated? |
| L25 | **Access requests: 30 days and extensions** | 30 days, or notice within 30 days of a lawful extension | Wording against PIPEDA s. 8 |
| L26 | **Operator access isn't logged** (Data Access audit logs off in prod, owner-checked 2026-11-13) | The pages make no logging claim: "Only our founder can sign in to Pilotbin's cloud accounts, and we look at a company's data only to run, fix or secure the service, to answer a request…, or when the law requires it" | Is an unlogged single operator acceptable? Turning the logs on is D8 (cost and retention to weigh) |
| L27 | **The contact form's consent line** says "It's stored in Canada" (`contact-2026-11-1`) | True of the message itself (Firestore, Toronto); our replies are kept by our email provider (Namecheap Private Email, location not verified) | Change the line in a new consent version with D5? |

When an item is settled, record the decision in DECISIONS.md, change the pages in a release
commit (a new `TERMS_VERSION`), and strike it here with the date.
