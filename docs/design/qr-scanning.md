# QR labels and phone scanning (D-179)

Status: **Approved with every §13 default (owner, 2026-11-10). Slices 1–3 built (D-179); slice 4, the scanner in the app, not built.** What changed while building is in §15.
Related: D-010, D-042 (static export, IDs in the query) · D-068 (pending invite, `afterSignIn`) ·
D-079, D-087, D-122, D-139 (the item page and its Update button) · D-128, D-135 (receiving, employee
switches) · D-154 (archive) · D-171 (Terms gate) · D-173 (browser download) · SECURITY S-2, S-3 ·
`firebase.json` headers.

Launch target: end of November 2026.

---

## 1. Goal and scope

1. **Every item has a QR code.** It's derived from the item's ID, so nothing is stored, and items
   that exist today have one too. No backfill.
2. **A manager prints labels** (one item, chosen items, or all) as a PDF made in the browser.
3. **Anyone on the team scans a label with the phone's own camera.** That opens the item in the
   app, signed in, on the existing mobile item page. There they use **Update** (D-087): a use, an
   addition or a count. If the item is on order and they may receive, an increase asks whether it's
   the delivery (D-128, D-135).
4. **Later, not built first:** a scanner inside the app (§9).

No server code, no new callable, no rules change and no new collection. The QR resolves with reads
the app can already make.

## 2. What the QR contains

```
https://app.pilotbin.com/i/?id=<itemId>
```

**`itemId`:**
- 20 letters and digits. The item's document ID, from `deriveRequestDocId` (SHA-256 of
  company|uid|scope|requestId) or `deriveImportDocId`.
- Unique in practice, and it reveals nothing: no company, no name, no sequence.
- **Nothing else in the code:** no company ID, no name, no SKU. A photo of a label tells an
  outsider nothing, and opening it gets them the same "not found" as any random ID.

**The origin comes from the build** (the existing `NEXT_PUBLIC_APP_URL`): labels printed on
staging.pilotbin.com point at staging, and labels printed in production point at app.pilotbin.com.

**Size and error correction:**
- The URL is 51 bytes in byte mode (mixed case rules out the denser alphanumeric mode).
- At error-correction level **M** (about 15% recovery) that fits QR **version 4** (33 × 33
  modules), plus a 4-module quiet zone.
- **Why M:**
  - **L** saves nothing here: version 4 still.
  - **Q** needs version 5 (37 × 37), so smaller modules on a 20 mm code.
  - Labels sit indoors on shelves; M is the usual choice for printed URLs.

## 3. Route: query string, not a rewrite

The landing page is a static route, `/i/`, with the ID in the query. That's the same shape as every
company route since D-042 (`/c/items/item/?company=…&item=…`).

**Why not `/i/<id>` with a Hosting rewrite to `/i/index.html`:**
- **Next.js's client router would see a path no page was exported for.** With a static export,
  that risks a not-found render or a hydration mismatch, and we would be fighting the framework
  for 1 byte.
- **Hosting rewrites would be the only routing outside the app.** They'd have to be kept in step in
  `firebase.json`, staging and the E2E server.
- **The query form needs nothing new:** the page reads `useSearchParams()` under a Suspense
  boundary, as `/c/` does.

## 4. What the landing page does

`/i/` sits inside `RequireAuth` (sign-in, verified email, the Terms gate D-171) but **outside** the
`/c/` company gate, because it doesn't know the company yet.

1. **Validate the ID:** exactly 20 characters of `[A-Za-z0-9]`. Anything else → the not-found
   screen, with no reads.
2. **Signed out:**
   - **Before** `RequireAuth` redirects to `/login/`, the page stores
     `pilotbin.pendingItem = { itemId, at }` in this tab's `sessionStorage`. It's the same pattern
     as the pending invite (D-068): validated on read, dropped after **1 hour**, cleared on sign-out.
   - `afterSignIn()` grows one step: a valid pending invite first (unchanged), then a pending item
     → `/i/?id=<itemId>`, then onboarding.
   - This one function is what `/login/`, `/signup/` and `/check-email/` already use, so the
     existing redirect-loop test covers the new branch.
   - **Accepted gap:** a brand-new user who verifies their email in a new tab loses the pending item
     (sessionStorage is per tab). They aren't a member of anything yet, so the item would be "not
     found" anyway.
3. **Signed in:**
   - Read the user's active companies from `users/{uid}/memberships` (the existing
     `useMemberships`).
   - Then `getDoc(companies/{cid}/items/{itemId})` for each one in parallel, up to 20 at a time.
     The rules allow a member to read their company's items, so no callable is needed.
   - The first one that **exists and is `active`** → `router.replace('/c/items/item/?company=<cid>&item=<itemId>&from=scan')`.
     `replace`, so Back doesn't return to `/i/`.
   - Item IDs are unique, so at most one company matches.
4. **Not found:** the same screen for every one of these cases:
   - no such item;
   - an item in a company the user doesn't belong to;
   - an **archived** item;
   - a company they were removed from (the mirror can lag, the rules refuse the read, and a refused
     read counts as not found);
   - a deactivated or deleted company.

   **The screen:**
   - "This label doesn't match an item you can open. It may have been archived, or it belongs to
     another company's account."
   - "Signed in as name@example.com", the user's own email, so a person on the wrong account sees
     it.
   - Two buttons: **Switch account** (sign out, keeping the pending item) and **Go to my
     companies**.
   - No company name, no item name, and nothing that differs between the cases.
   - The page only ever reads **the caller's own** companies, so it can't be used to probe other
     tenants.
   - The rules (S-2, S-3) are the real guard. The page is UX.
5. **A network or load error** shows the existing load-error screen with **Try again**. That's not
   a leak: it says nothing about the item.

**On the item page (`from=scan`):**
- It is the existing mobile item page: the top card with the stock and **Update** in the first
  screen on phones (D-122, D-139), and history below.
- With `from=scan` it only scrolls to the top and puts focus on the item's name.
- It does **not** open the Update sheet by itself (Q4). A dialog that opens on page load takes
  focus away from screen-reader users and catches people who only wanted to look.
- **What each person gets** is what the item page already gives them:
  - **Any member, full access:** Update.
  - **On order:** an increase asks whether it's the delivery, if they may receive. If not, they're
    told to tell a manager.
  - **Read-only or deactivated company:** the existing notice in place of the buttons ("Your trial
    has ended, so stock changes are turned off…").
  - **Suspended company:** the suspended screen.

  No new role rules.

**iOS note:**
- The Camera app opens the link in Safari.
- A home-screen web app has its own storage on iOS, so someone signed in only there is asked to
  sign in once in Safari.
- The runbook's phone check says so.

## 5. Printing labels (managers)

**Where:**
- A new page, `/c/items/labels/` (managers; employees don't see the entry, and a direct visit says
  "Only managers print labels").
- It's reached from the **Items** page ("Print labels" in its menu) and from an item's page ("Print
  label", managers), which opens it with that item already chosen.
- The Items list has no multi-select today. One page with its own checklist is less work than
  adding selection to the list, and it covers one, chosen and all.

**The page:**
1. **Choose items:**
   - "All active items (N)", or a checklist with the list's search and category filter, and
     "Select all shown";
   - archived items are never offered;
   - from an item page, that one item is ticked.
2. **Choose the format** (Q1):
   - **Sheet:** Avery 5160 or compatible (Letter, 3 × 10 = 30 labels of 2⅝ × 1 in). There's a
     **"Start at label"** number (1–30), so a part-used sheet can be finished.
   - **Single:** one 2 × 1 in label per page, for thermal label printers.
3. **"Make PDF"** → progress ("Making labels… 600 of 2,000"), then the browser saves
   `Pilotbin-labels-<date>.pdf`. It's the same download path as the Excel export (D-173): a Blob, no
   upload, nothing stored.
4. **The page tells them:** "Print at **Actual size** (100%), not 'Fit to page'." That's the most
   common reason sheets come out misaligned.

**Each label:**
- the QR, as large as the label's height allows minus the quiet zone: about 22 mm on a 5160;
- beside it, the **item name** (bold, up to 2 lines, with "…" when longer) and the **SKU** (1 line,
  when there is one);
- nothing else: no company name, no quantity (it would go stale), no prices.

**Avery 5160 geometry** (from Avery's published template; confirmed with a test print before
launch):

| Measure | Value |
|---|---|
| Page | 8.5 × 11 in |
| Top margin | 0.5 in |
| Side margins | 0.1875 in |
| Label | 2.625 × 1 in |
| Column pitch | 2.75 in |
| Row pitch | 1 in |

Everything is drawn with a 0.06 in inner margin, so a printer that's slightly off still prints the
whole QR.

**Who and when:**
- Managers, in every access mode except blocked. Printing is a read, like export.
- **Every plan the same** (Q6), the trial included.

### 5.1 How the PDF is made (no network, no server)

- **QR encoding:** `lean-qr` (MIT, no dependencies, about 4 KB compressed, browser and Node). It
  gives the module matrix; we draw it.
  - New dependency, approval needed (Q3).
  - It makes no network calls and has no `eval`, so it's CSP-safe.
- **The PDF:** a small PDF writer of our own (about 250 lines in `apps/web/features/labels/`, unit
  tested), not a library.
  - Labels need only filled rectangles and one font. The 14 standard PDF fonts need no embedding,
    so we use Helvetica and Helvetica-Bold, with Helvetica's character widths (a ~1 KB table) for
    the line breaks and "…".
  - Each QR is drawn as one rectangle per run of dark modules in a row: crisp at any printer
    resolution, and small.
  - Content streams are compressed with the browser's `CompressionStream('deflate')`, so no zlib
    dependency.
- **The catch (Q2):** standard fonts cover **Latin-1 (WinAnsi)**: English, French and most Western
  European names, including é, è, ç, œ. A character outside it prints as "?" on the label. The app
  still shows the full name.
  - The alternative is `jsPDF` plus an embedded Unicode font file (Noto Sans, self-hosted): about
    1 more day, a larger dependency, and a font file of a few hundred KB.
- **2,000 items:**
  - Reading them is one paged query of the active items (pages of 500), about 2,000 reads.
  - QR encoding is about 1 ms each, and the work runs in chunks of 100 that yield to the page, so
    it never freezes and progress is shown.
  - Size estimate: about 7 KB per label before compression, so roughly 4–5 MB for 2,000 labels
    (67 sheets) and about 1 MB for 500.
  - A Web Worker isn't needed at that size; noted as a later improvement if phones struggle.
  - The upper bound is the largest plan, 2,000 items (Premium).
- **Not a print stylesheet:** printing HTML with `@page` would get Unicode for free. But browsers'
  print dialogs (iOS Safari especially) rescale and change margins, and Avery sheets need exact
  positions. A PDF printed at Actual size is reliable.

## 6. Headers and security

**`Permissions-Policy` today** (`firebase.json`, every path):

```
camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
```

- **Phone-camera scanning needs no change.** The camera belongs to the phone's own Camera app,
  which only opens a URL.
- **Photos keep working.** They use a file input, which opens the system camera or picker, so
  `camera=()` doesn't block them.
- **Only the in-app scanner (§9) needs a change:** `camera=(self)`, made in that slice and not
  before.

**CSP today:** `frame-ancestors 'self'; base-uri 'self'; object-src 'none'`. There's no
`script-src` or `img-src`, so nothing here needs a change. Even so, the design stays safe under a
stricter policy later:
- QR previews on screen are inline SVG elements, not `data:` images;
- the PDF downloads from a `blob:` URL, as the export does;
- the scanner's WebAssembly file (§9) is self-hosted, never fetched from a CDN.

**Review against SECURITY and the AI guide:**
- No new write, callable, rule or collection.
- Reads stay under the existing rules; the page probes only the caller's own companies.
- The ID is validated before any read.
- The redirect target is built only from a validated company ID and item ID, so there's no open
  redirect.
- The pending item is validated on read and expires.
- Nothing is logged.
- The label carries no company data.

## 7. Plans

QR codes, printing and scanning are the same on every plan, the trial included (Q6). "Third-party
scanner support" stays a planned Premium feature on the site. It means USB/Bluetooth scanners that
type into a field, a separate design. Nothing on the site changes for this feature, apart from an
optional line in the feature list once it ships (the owner's copy).

## 8. Tests (which run where)

| Suite | Runs | What |
|---|---|---|
| Unit: `pnpm -w test` | **locally before every commit**, and CI on push | `itemLinkUrl` / `parseItemLink` (valid, too short, wrong characters, extra parameters ignored); the resolver as a pure function (memberships plus probe results → destination or not-found: unknown, other company, archived, refused read, two memberships, no memberships); the pending item (validation, the 1-hour expiry, cleared on sign-out; the redirect-loop test extended with it); label layout (5160 positions, page breaks, "Start at label", single-label pages, name truncation with Helvetica widths, the SKU line); the PDF writer (a valid header, xref offsets that point at their objects, page count, the drawn rectangles reproducing the QR matrix exactly, `?` for characters outside WinAnsi); the labels page and the not-found screen (component and a11y). |
| Emulator suites | — | No server or rules change, so no new emulator tests. The rules suites already prove a member can't read another company's items. |
| E2E | **CI only** (nightly, or on demand, D-172) | Signed out → `/i/?id=` → sign in → the item page; an item of another company, an archived item and a random ID → the same not-found screen; an employee lands with Update visible; read-only shows the notice; a manager makes a 3-item sheet PDF (the download starts with `%PDF`, 1 page). |
| By hand | **Owner**, once before launch (runbook) | Print a 5160 sheet and a single label at Actual size; check the alignment; scan with an iPhone (Camera app) and an Android phone (Camera or Lens) from 10–30 cm, signed in and signed out; a label from another company's test account shows not found. |

Mutation checks: an archived item allowed through; the pending item not expiring; a probe of a
company outside the memberships; the quiet zone removed. Each should fail a test.

## 9. Later slice: a scanner in the app (designed, not built first)

**Why at all:** faster scanning of many labels in a row without leaving the app, and one place for
the planned third-party scanners.

**The design:**
- **Entry:** a "Scan" button in the Items page header (phones), opening a full-screen camera view.
  Closing it, or Escape, returns.
- **Detection:**
  - `BarcodeDetector` where it exists: Chrome on Android, `formats: ['qr_code']`.
  - Safari on iOS ships it only disabled behind a flag, and Firefox not at all. There, the
    fallback is the `barcode-detector` package (ZXing compiled to WebAssembly). Its `.wasm` file is
    **self-hosted** next to the app, set through its module-override option, because by default it
    fetches from a CDN. It's loaded only when the scanner opens.
  - New dependency, approved in that slice.
- **The camera:**
  - `getUserMedia({ video: { facingMode: 'environment' } })`, only after a tap, never on page load.
  - **Permission refused:** "Pilotbin can't use the camera. You can still scan with your phone's
    Camera app," with how to allow it again.
  - **No camera:** the button is hidden.
  - The stream stops as soon as a code is read, when the view closes, or when the page is hidden.
- **What it accepts:**
  - only our own URL shape (`<origin>/i/?id=<20 chars>`); anything else says "This isn't a
    Pilotbin label";
  - then the same resolution as §4 without a page load, opening the item.
- **Header:** `Permissions-Policy: camera=(self)` (from `camera=()`), in `firebase.json`, with the
  header test updated.
- **Tests:**
  - unit: the URL check, and the detector chosen by feature detection, with a fake detector;
  - E2E: Chrome's fake camera device (`--use-fake-device-for-media-stream` with a video file of a
    label) in CI only;
  - by hand: iPhone and Android.
- **Size:** about 1.5 days.

## 10. Docs to update when built

- **DECISIONS:** D-179.
- **ARCHITECTURE §10:** the routes.
- **SECURITY:** the headers; the pending item next to the pending invite.
- **TEST_STRATEGY:** the new suites.
- **CLOUD_DEV_RUNBOOK and RELEASE_RUNBOOK:** the phone and print check.
- **DATABASE_SCHEMA §7:** the per-company item `get` probes and the labels query (already-indexed
  `status` + `nameLower`, to be checked against `firestore.indexes.json` when building).

## 11. Slices (about 5 working days)

| # | Slice | Days | Contents |
|---|---|---|---|
| 1 | Scan landing | 1.5 | `/i/`, the resolver, the not-found screen, the pending item and `afterSignIn`, `from=scan` focus, unit tests, the E2E journeys. |
| 2 | Labels | 2 | `lean-qr`, the PDF writer, `/c/items/labels/` (all, chosen, one; 5160 with start position; single label), the entries on Items and the item page, unit and E2E tests. |
| 3 | Check and docs | 0.5 | The owner's print and phone check, the runbook, the decisions and docs. |
| — | Spare | 1 | Printer alignment fixes, phone quirks. |
| 4 | In-app scanner | 1.5 | Later, outside the 5 days (§9). |

**Smallest first release, about 3 days:** slice 1, plus slice 2 with only "All active items" and
"One item" on the 5160 sheet. That's enough to label a stockroom and scan it with any phone's
camera.

**If 5 days isn't enough, cut in this order:**
1. the single-label format (sheets only);
2. "Start at label";
3. the chosen-items checklist (keep one and all);
4. the progress counter (a simple busy state instead).

Nothing in §4's not-found rules or the sign-in return is cut.

## 12. Steps for the owner

- **Nothing in Google Cloud or Firebase.** No new secret, IAM, index or function. The headers change
  only in the scanner slice.
- **Before release:**
  - buy a pack of Avery 5160 (or compatible) labels;
  - do the print and phone check (§8);
  - confirm the label copy on the page.

## 13. Owner questions (with recommended defaults)

1. **Label formats.** **Default:** Avery 5160-compatible sheets (Letter, 30 per sheet) and a single
   2 × 1 in label per page for thermal printers. Say if you use another sheet (for example Avery
   5163, 2 × 4 in, 10 per sheet) or a specific label printer.
2. **Names outside Latin-1 on labels** (for example Chinese or Arabic): they print as "?", and the
   app shows the full name. **Default:** accept for launch. The alternative is jsPDF plus an
   embedded font: about 1 more day and a bigger dependency.
3. **New dependency:** `lean-qr` in the web app. **Default:** approve. The scanner slice will ask
   separately for `barcode-detector`.
4. **After a scan.** **Default:** land on the item page with Update in view, without opening the
   Update sheet by itself.
5. **Archived items.** **Default, as your brief says:** the same "not found" for everyone.
   Note: members can already see archived items in the app, so saying "This item is archived" to a
   member would leak nothing, and might help them. Say if you'd prefer that.
6. **Plans.** **Default:** QR codes, printing and scanning are the same on every plan, the trial
   included.

## 14. Sources (read 2026-11-10)

- **`BarcodeDetector` support:** caniuse.com/mdn-api_barcodedetector (Chrome on Android since 83;
  Safari on iOS disabled by default; Firefox none); MDN, Barcode Detection API.
- **`barcode-detector` (ZXing WebAssembly):** github.com/Sec-ant/barcode-detector (its README for
  self-hosting the `.wasm`; version 3 renamed the override function).
- **`lean-qr`:** github.com/davidje13/lean-qr and npm (MIT, zero dependencies, about 4 KB
  compressed).
- **QR versions and capacities:** ISO/IEC 18004 tables (version 4-M holds 62 bytes in byte mode).
- **Avery 5160 dimensions:** Avery's template, to be confirmed by a test print.
- **To check when building:** `lean-qr`'s current version and its API for the module matrix, and
  `barcode-detector`'s current override API.

## 15. As built (2026-11-10)

What differs from the design above, and why:
- **The code's size:** about **19 mm** square on a 5160 label (the design said about 22 mm). The
  quiet zone is inside the label, so the code itself is the label's height less 4 modules on each
  side and a 2-point edge. A real QR reader (macOS's) decodes a rendered sample.
- **The single label's name** may take **3 lines** (the 5160 keeps 2): the text beside the code
  is only about 1 in wide.
- **"Print label" in an item's ⋯ menu** shows only when the company has full access, because that
  menu does. In a read-only company, Items → Print labels still works.
- **The chosen-items list shows 200 rows at a time;** search and the category filter narrow the
  rest ("Select all shown" ticks what is shown).
- **The print tip is a plain note,** not a live region, so screen readers don't announce it as
  news when the page opens.
- **No QR preview on screen:** nothing needed one, so the inline-SVG point in §6 doesn't arise.
- **A deactivated company's items are not opened by a label** (§4's list), even for its
  employees, who can still open that company from its address.

## 16. Slice 4 as built (2026-11-12)

The in-app scanner of §9, with these differences:
- **Entries:** Scan in the navigation for every member (after Items), not only a button on Items;
  on phones a manager's Catalog moves into More so the bar keeps five (since D-204, into the
  account menu). Items has a Scan button too.
- **No camera:** the page still shows (Scan is in the navigation for everyone); it says there's no
  camera, or that the browser can't scan, and offers **Type the item name instead**.
- **Lookup:** the current company only, not every company of the person (§4's walk is for the
  phone's Camera app): another company's label says "This item was not found in this company."
- **Reader:** `barcode-detector` 3.2.3 with `zxing-wasm` 3.1.6; the reader `.wasm` is copied into
  the build by `apps/web/scripts/copy-scanner-wasm.ts` under a versioned name.
- **E2E:** journey 32 plays a Y4M of a label made in the test through Chrome's fake camera.

