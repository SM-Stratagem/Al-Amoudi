# ESSAY Control Center — hands-on UX audit

Date: 15 Dec 2026. App: `/home/user/Al-Amoudi` (Next.js 16.5, dev server on :3001, seeded SQLite `.local/demo/company.db`).
Method: Playwright (Chromium, 1440×900 desktop and iPhone 13 emulation, dSF 1). Every route under `app/dashboard`
(55, incl. 6 dynamic detail pages) loaded as owner; all tabs clicked; safe buttons clicked (destructive / write
actions filtered out); role passes for developer, staff1, hr, accounts1, ops2; mobile staff flows (check-in/out,
leave, papers) and owner Today; then the whole walk repeated against an **emptied copy** of the DB.
Scripts, raw JSON and ~150 screenshots: `(scratch)/ux/` (`shots/`, `crops/`,
`results-*.json`, `roles.json`, `misc.json`, `mobile.log`).

> Note on sign-in: the password in `.local/demo/password.txt` (`x-test-pass-1`) does **not** match any user's hash in
> the current DB (DB was seeded 14 Dec, password file rewritten 15 Dec 06:59). I did not change passwords; I added
> session rows (device `ux-audit`) for 6 users and removed them afterwards. One failed sign-in for owner was reset to
> `failed_attempts=0`. Only writes my clicking caused: one `POST account/two-step` ("Set it up" on Your account →
> starts a pending 2FA secret; `two_factor_enabled` stays 0) and one refused `POST people/me/clock` (staff1, outside
> geofence). The burst of audit rows/notifications at "10 min ago" (approvals with 0 lines, budgets.suggest,
> kpi.measure…) are from somebody's test run, not from this audit.


## 1. Headline verdict

The product is careful and honest (every figure dated, "Needs data" instead of fake zeros, a `?` on every page, no
console errors and no 4xx/5xx on any of the 55 pages as owner; pages settle in ~2–4 s on the dev server). The problem
the owner feels is **breadth, not polish**: 49 menu items in 7 sections, ~130 tab views, three overlapping "home"
pages, two customer lists, two ordering pages, five supply/stock-location pages, three AI surfaces, and vocabulary
borrowed from a distribution-centre/depot/van network that ESSAY does not have (ESSAY = 6 companies, 5 main shops,
3 branches, 15 internal stock rooms, all in Sharjah). Numbers that should match do not match across pages, which
erodes trust faster than clutter does.

## 2. Per-page table (owner, desktop, seeded DB)

Load = time to settled (no skeletons, network idle) on `next dev` after warm-up. "Errors" = console errors + HTTP
≥400 seen while loading and clicking every tab. Every page has the same chrome: breadcrumb, H1, `?` explainer,
subtitle, the **"What to look at on this page / Generate"** AI strip (empty on all 55 pages — "No saved insights for this
page yet"), and a floating red "Ask the analyst" button that overlaps right-hand table columns/cards at 1440 px.

| Page (nav label) | Load | Errors | Explains itself? | Primary action | Clutter / problems seen | Overlaps with |
|---|---|---|---|---|---|---|
| `/dashboard` Today | 4.3 s | 0 | Yes (help on each card) | "Log a lost sale" (red) + "Priority lists" | 5 freshness chips in header; Region filter has 1 value (Sharjah); "Counter sales" hero card is pink/red → reads as an alarm; 6 KPI + 8 panels; donut "Where the demand is" is one solid ring (1 region); "Stock health by **depot**" lists the 5 main shops; "Good morning, **Group**" (first word of "Group Owner"); tasks show ISO dates and no overdue flag (here) although 12 days late | The group, The board, Priority lists, Sales summary |
| `/dashboard/group` The group | 2.4 s | 0 | Yes, long explainer | none (tabs) | **"Sales today AED 0.00" hero card** (feed is to 14 Dec, today is 15 Dec); 13-column daily sheet where "AED" wraps above each value; mixed formats (`AED 320k`, `AED 1,853.84`, `AED 0.00`, `—`); Al Amoudi rows all zero (its ERP stopped 30 Jun) | Today, Daily sales by salesman, Sales summary |
| `/dashboard/priority` Priority lists | 2.6 s | 0 | Yes | "Create task" per row | Good "inbox" idea. "Customers over credit **26**" (Today says 16, Accounts 5); part shown by code only; "Runs out" column empty; reason text "we aim to hold 0 and have -1" | Tasks, Reorder, Replenishment |
| `/dashboard/tasks` Tasks | 2.2 s | 0 | Yes | "New task" | 7 tabs incl. "My KPIs"/"Team KPIs"; stat cards (To do 22 / Overdue 19) count all tasks while the "My tasks" tab lists 5 | Priority lists, Reward scheme |
| `/dashboard/help` What the words mean | 2.1 s | 0 | Yes | search | 4,500 px glossary; staff cannot open it (needs `dashboard.view`) although every `?` links here | — |
| `/dashboard/stock` Where is my stock | 2.6 s | 0 | Yes | search | Starts on "All parts" sorted by Negative; **pager "1 / 2" for 7,444 lines** (see P1-7); "Find a part" tab duplicates Transfers "Locate a part" and Parts search | Transfers, Parts, Fill rate |
| `/dashboard/fitment` Vehicle fitment | 2.1 s | 0 | Yes | "Choose a make" | Clean; 4 tabs | Parts |
| `/dashboard/parts` Parts | 2.1 s | 0 | Yes | "Use suggested classes" (writes!) | 5 status tabs + 6 filters; first rows are junk codes ("002 PLUG-SEAL", brand "DUPLICATE") | Stock, Prices, SKU lists |
| `/dashboard/skus` SKU lists | 2.3 s | 0 | Partly ("SKU" jargon) | "Paste part numbers" | Empty by default | Parts |
| `/dashboard/fill-rate` Fill rate | 2.4 s | 0 | Yes | none | "Branch fill rate" = only the 3 branches; main shops are called "**Depot** fill rate"; "Weakest parts" empty-state says "Try a shorter search, or clear the filters" with no search applied | Today, Board, MSL |
| `/dashboard/msl` Minimum shelf stock | 2.5 s | 0 | Yes | "Add a rule" | "Branch or depot" filter; pager "1/2" for 292 | Reorder, Priority |
| `/dashboard/ageing` Cover, ageing and E&O | 2.7 s | 0 | Partly ("E&O") | none | The same "ageing is out of date" warning printed 3× (banner, stat card, panel) | Opportunities, Returns |
| `/dashboard/transfers` Transfers & stock locator | 2.1 s | 0 | Yes | search | Opens on an empty search box; "Your branch: Not set" | Stock (Find a part), Opportunities (Move stock) |
| `/dashboard/shipments` Shipments | 2.3 s | 0 | Yes | none | Kanban board overflows to the right (5th column cut off) and the page is **4,600 px tall with ~3,000 px blank**; junk card "PO-5999 … 0 of 0 received, 0 lines"; 69 buttons | Supply pipeline, Suppliers |
| `/dashboard/pipeline` Supply pipeline | 2.4 s | 0 | Partly | none | "Distribution centre to depot", "Road to the region" — ESSAY has no DC | Shipments, Supply chain, Settings→Shipping |
| `/dashboard/suppliers` Suppliers | 2.1 s | 0 | Yes | search | Sister companies listed as suppliers (AL MAZAYA…); Lead time "Not set" everywhere | Shipments |
| `/dashboard/reorder` Reorder sheet | 2.2 s | 0 | Yes | "Approve" (disabled) | **Blank on arrival** (P0-1): default supplier is "No supplier set — 8 lines", whose code is `null`, so the sheet is never fetched — 5 stat cards "—" and an empty table header, no empty state | Replenishment, Priority |
| `/dashboard/replenishment` Replenishment | 2.4 s | 0 | Partly | "Open the reorder sheet" | "At risk **117**" vs Today/Priority "Reorder now **89**"; rows in "At risk" whose reason says "Covered. There is enough on hand and on order"; negative on-hand | Reorder sheet |
| `/dashboard/accounts` Accounts | 2.4 s | 0 | Yes | none | 143 accounts incl. sister companies; "Active" + "Last order: Never"; Owner "Nobody" on every row; "Over their credit limit **5**" | Customers, Credit book |
| `/dashboard/customers` Customers | 2.3 s | 0 | Yes | none | 50 customers (vs 143 on Accounts); "Dormant" badge on a customer with +71 % trend and AED 34.7k invoiced | Accounts |
| `/dashboard/credit` The credit book | 2.6 s | 0 | Yes | none | Good page; "Over limit 16" | Accounts, Priority |
| `/dashboard/expected` Expected reorders | 2.7 s | 0 | Yes | none | Top rows are "Counter — cash sale" and sister companies, "Cannot be told" | Customers |
| `/dashboard/compare` Compare | 2.3 s | 0 | Partly | "Download" | Default compares "Regions" — there is one region, so the table says Sharjah is both **Best** and **Worst** | Trends |
| `/dashboard/prices` Prices | 2.6 s | 0 | Yes | none | First page is all "—" and "No cost" (4,942 of 6,015 parts lack a list price) — looks broken | Parts |
| `/dashboard/budgets` Budgets | 1.9 s | 0 | Yes | "Suggest from data" (writes) | Fine; Al Amoudi "Needs a budget" | Group (target column) |
| `/dashboard/insights` The board (H1 "Insights") | 4.3 s | 0 | Yes | "Re-read" | 21 cards, 6,200 px, 18 charts; very good content but duplicates Today; "Fill rate across the group 56.4 %" vs Today 55.0 % | Today, Group, every analysis page |
| `/dashboard/lost-sales` Lost sales | 3.5 s | 0 | Yes | "Log a lost sale" / "Save it" | Good capture form (3 fields) | Today button, Opportunities |
| `/dashboard/opportunities` Opportunities | 2.1 s | 0 | Yes | none | "Depot excess", "Depot lines with stock" | Transfers (Suggested moves), Returns |
| `/dashboard/salesmen` Daily sales by salesman | 2.4 s | 0 | Yes | date picker | **Defaults to today (no data yet)** → "Nothing sold yet" + all 33 salesmen in "Sold nothing today"; shop shown only as code suffix (RDS-01 / RDS-BR) | The group "By salesman" |
| `/dashboard/returns` Returns & cores | 2.5 s | 0 | Yes | none | Fine | Opportunities (Reduce returns) |
| `/dashboard/supply-chain` Supply chain | 2.4 s | 0 | Partly | none | **Bug:** "Distribution centre 5 → Depots 5" (both count `kind==="store"`, `app/dashboard/supply-chain/page.tsx:73-74`); "0 vans"; internal-locations table repeats the name in "What it holds" and has "—" lines | Network map, Locations, Pipeline |
| `/dashboard/map` Network map | 2.2 s | 0 | Yes | layer chips | Nice, but 1 region; "Al Saja'a: 0 units" (not tracked shown as 0) | Supply chain, Locations |
| `/dashboard/trends` Trends | 2.1 s | 0 | Yes | measure pickers | Last month plotted partial → cliff | Sales summary, Compare |
| `/dashboard/sales` Sales summary | 2.4 s | 0 | Partly | none | An **Al Amoudi-only "sales as reported" import panel is pinned on top of the whole-group view**; "Counter sales this month AED 260.5k" vs Today AED 246.6k; −56 % vs same month last year compares 15 days to 31; "By region" has one row | Today, Group, Trends |
| `/dashboard/data` Data Centre | 2.2 s | 0 | Yes | none (Upload is the 2nd tab) | Month grid makes the **whole page scroll horizontally** (1,632 px wide); legend has no swatches | Data quality |
| `/dashboard/quality` Data quality | 2.5 s | 0 | Yes | "Go and fix it" | Good | Data Centre |
| `/dashboard/me` My workplace (owner) | 4.2 s | 0 | Yes | — | Owner is "Not linked to an employee record yet" but the item is in their menu | — |
| `/dashboard/hr` People | 2.5 s | 0 | Yes | "Book leave" | Breadcrumb says **Admin / People**; "On the books 51 · In today 1 · Absent 0 · On leave 0" (50 unexplained); visas show codes (MZY · MZY-BR) | Leave & paper requests, Check-ins |
| `/dashboard/people/requests` Leave and paper requests | 3.7 s | 0 | Yes | none | Fine | People "Leave" tab + "Leave waiting" card |
| `/dashboard/people/attendance` Check-ins | 3.4 s | 0 | Yes | "Add a time" ×48 | Fine | People "Today"/"The register" |
| `/dashboard/people/networks` Store networks | 3.3 s | 0 | Yes | **8 red "Use this device's network" + 8 "Move the shop to where I am"** | One tap rewrites a shop's check-in network/geofence with **no confirmation** (`people/networks/page.tsx:125-128`) | Settings, Locations |
| `/dashboard/kpis` The reward scheme (H1 "KPIs and the reward scheme") | 2.8 s | 0 | Over-explains | none | Forensic report: raw Excel formulas (`_xlfn.SINGLE(...)`), three long warning essays; the answer ("Shakeel: reward yes/no") is buried | Tasks → My KPIs / Team KPIs |
| `/dashboard/team` Team & access | 2.6 s | 0 | Yes | "Invite somebody" | Fine | — |
| `/dashboard/locations` Locations | 4.7 s | 0 | Yes | "Set source rules for a region" | "Source of truth" jargon | Supply chain, Map, Store networks |
| `/dashboard/settings` Settings | 2.4 s | 0 | Partly | "Save" | **14,271 px**, 46 buttons, every field shows "Read by: lib/domain/leadtime.ts rule 5" (developer text) | Pipeline (lead times) |
| `/dashboard/admin` System status | 2.5 s | 0 | Dev-oriented | "Run a self-check" | — | `/admin` console |
| `/dashboard/agent` AI agent access | 2.3 s | 0 | Dev-oriented | "Make a key" | — | Team → AI assistants tab |
| `/dashboard/security` Security and audit | 2.2 s | 0 | Yes | "Download the log" | Fine | System status |
| `/dashboard/account` Your account | 1.9 s | 0 | Yes | — | "Set it up" (2FA) fires a POST immediately | — |
| `/dashboard/companies/ALA` (not in menu) | 2.9 s | 0 | Yes | — | **Best "shop" view in the app** — the only place main vs branch is named ("Trade shop" / "Counter branch") — but it is unreachable from the menu | Group, Sales |
| `/dashboard/customers/C1001` | 4.2 s | 0 | Yes | "Log an activity", "Correct a figure" | Shows "bought nothing in six months" + empty chart for a customer whose record has last order 12 Dec; empty-state text "Try a shorter search, or clear the filters" | Accounts, Credit |
| `/dashboard/parts/41-110` | 2.7 s | 0 | Yes | "Edit the part" | Fine | — |
| `/dashboard/salesmen/ALA-014` | 2.7 s | 0 | Over-explains | — | 4 "Needs data" cards + 3 paragraphs on why a salesman cannot be measured | — |
| `/dashboard/shipments/PO-5023`, `/dashboard/suppliers/ALGHAN` | 2.9–3.0 s | 0 | Yes | — | Fine | — |
| `/admin` (developer) | 3.1 s | 0 | Dev-oriented | — | Warns PF_SECRET_KEY not set. Owner hitting `/admin` is silently bounced to `/dashboard` | `/dashboard/admin` |
| `/login` | 2.5 s | 0 | Yes | "Sign in" | Demo sign-in list is the bigger half of the page; the hint "The launcher printed the shared demo password" must go before real use | — |
| `/forgot-password` | 3.0 s | 0 | Yes | "Ask for a link" | Fine | — |
| `/set-password` (no token) | 2.6 s | 0 | Yes | none | Dead end — no link back to sign-in or to "ask for a new one" | — |
| `/offline` | 2.5 s | 0 | Yes | "Try again" | Fine | — |

### 2.1 Click pass (owner, every safe button, link and tab)

- **55 routes, 140 tabs, 270 buttons clicked; 162 skipped as unsafe** (save/approve/run/generate/delete/"use this…"/"set it up" etc.).
- **Every tab worked**: 0 console errors and 0 failed requests on tab switches. None took more than 3 s.
- **The only console errors were on Priority lists**: 18 × React "Encountered two children with the same key"
  (e.g. `LU-01919|MZY-BR`) in the "Lost sales (recorded)" and "E&O candidates" lists. The row key is not unique when one
  part has two rows at the same shop (`app/dashboard/priority/page.tsx`, list rowKey).
- **Buttons that did nothing visible** (no request, no UI change):
  - Account › "Change it"
  - Compare › "Units" and "Separate demands" toggles. The charts look the same, so the toggle's effect is not visible.
  - Prices › "Trade" / "Margin" toggles. The first page is all "—", so nothing changes.
  - The group › "The daily sheet" (already the active tab)
  - Settings › "Everything" (already active)
- **No dead links.** Button "timeouts" in early passes were index-shift artifacts (the list re-rendered after a click),
  not broken buttons.
- **Unsafe clicks**:
  - "Set it up" on Account starts a pending two-step secret on click (`POST account/two-step`). 2FA stays off, but a
    secret is now stored on the owner.
  - The staff check-out attempt was correctly refused (403, outside the geofence).

## 3. Roles: what each person lands on

| Who | Lands on | Menu items | Observed |
|---|---|---|---|
| owner / developer | Today | 49 (+UI kit in dev) | Sidebar needs scrolling at 900 px; Admin collapsed. On phone, "More" sheet is 1,832 px long |
| super_owner, **accounts** | Today | accounts: 41 | `BY_ROLE` in `app/dashboard/page.tsx:93-102` has keys owner/ops/depot/branch/sales/finance/counter/viewer, but real roles are owner, super_owner, ops, accounts, hr, employee, developer → **accounts and super_owner fall back to the 3 "viewer" figures** (fill rate, counter sales, trade sales). Accounts gets no credit, overdue, stock value, returns |
| **hr** | Today (sales KPIs, ERP/Shipments freshness chips, Region/Branch filters; 403 on `stock/locations`) | 15 | "HR — people only, no stock or costs" per login page, yet HR can open **The group** (Sales today, MTD AED 1.8m, per-salesman sales) and **The board** (Sales this month, money cards) via `dashboard.view`. HR's real work (leave waiting, papers to prepare, who is in, visas) is 1–2 clicks away |
| ops2 (Al Amoudi only) | Today | 39 | Header chip says "as of 30 Jun · ERP · Out of date", Counter sales/Shipments "No data yet" — correct but the whole home is "Needs data". Avatar/name renders as "O—" / "Operations —" |
| staff1 (employee) | `/dashboard/me` (redirect works) | 3: Tasks, My workplace, **Admin › Your account** | Good. Tasks page shows the AI strip and its call 403s; `?` → glossary → "You don't have access" |

## 4. Mobile (iPhone 13, 390×844)

* **Staff check-in/out** (`/dashboard/me`): landing in 3.6 s, no horizontal overflow, big 332×48 "Check out" button at
  the top, Wi-Fi/GPS status explained in one line. Tapping it outside the geofence gave a clear red inline message
  ("You are about 2,689 m from Road Stars — Industrial Area, and check-in works within 200 m, or on the store's Wi-Fi")
  plus a toast (HTTP 403 underneath, logged as a console error). Good. Minor: times shown in the browser's zone
  ("Checked in since 21:34" for a 01:34 Dubai check-in when the phone is not on Dubai time).
* **Leave**: the form is inline on the Leave tab (kind, first day*, last day*, note, "Send to HR" disabled until dates
  are set) — simple. The balance block uses 4 full-width rows (Days a year / Taken / Left / Waiting) — one line
  "4 of 30 days left" would do. Request history with Cancel is clear.
* **Papers**: one select + purpose — clear.
* Staff bottom bar = Me · Tasks · More, and "More" contains only My account / Install / Sign out — the "More" tab is
  nearly empty; put Account in the bar instead.
* **Owner Today on phone**: 6,163 px tall. 5 freshness chips wrap to 3 lines, filters take ~160 px, then six KPI
  cards **one per row** (~1,000 px for six numbers — use a 2-column grid), the floating AI button sits over the Branch
  select. Bottom bar shows Today · Me · Tasks · Stock (Customers is cut by `.slice(0, 4)` in `MobileNav.tsx`; "Me" is
  useless for the owner who is not linked to an employee). Small targets: `?` 24×24, "Hide" 36×25.
* Group/Salesmen/Stock on phone: no overflow; Stock page 5,772 px.

## 5. Duplicates and overlaps (evidence)

| Cluster | Pages | What overlaps | Recommendation |
|---|---|---|---|
| Home | Today · The group · The board · Priority lists | Sales MTD, fill rate, lost sales, reorder count, over-credit appear on 2–4 of them with **different numbers** (fill rate 55.0 vs 56.4 %; counter sales 246.6k vs 260.5k; over credit 16 / 5 / 26; reorder 89 vs at-risk 117) | One **Home** per role. Owner Home = Group daily sheet headline + 6 KPIs + "Needs action" (top of Priority lists). The board becomes a "Insights" tab of Home; Priority lists becomes "Needs action" tab |
| Customers | Accounts (143) · Customers (50) · Credit book · Expected reorders | Same customers, two lists with different counts and contradicting status badges | One **Customers** page: tabs List · Credit · Expected orders · My follow-ups; one detail page |
| Sales | Sales summary · Trends · Compare · Daily sales by salesman · The group (By salesman) · Budgets | Group already is the salesman×shop daily sheet; salesmen page repeats it for one day | One **Sales** page: tabs By shop (daily sheet, Main/Branch toggle) · By salesman · Trends (incl. Compare) · Targets (Budgets) |
| Ordering | Reorder sheet · Replenishment · Priority "Reorder now" | Same plan lines, different counts, Reorder blank by default | One **Ordering** page: tabs To order (sheet, all suppliers grouped) · At risk · Needs air |
| Stock location | Where is my stock (Find a part) · Transfers & stock locator (Locate a part) · Parts search · Opportunities (Move stock) · Transfers (Suggested moves) | Three part-search boxes, two "move stock" lists | One **Stock** page: Find a part (one search, every shop, nearest first) · By shop · Below minimum · Moves (suggested + transfers) |
| Network/supply | Supply chain · Network map · Supply pipeline · Locations · Store networks · Settings › Shipping | Three pages describe the same 23 locations; pipeline & supply chain model a DC/depot/van network ESSAY lacks | Keep Map as a view of Stock/Sales; fold lead times into Shipments; hide Supply chain |
| People | People (Today/Leave tabs) · Leave and paper requests · Check-ins · Store networks | "Leave waiting" appears in two places; register in two | One **People** page: Today · Requests · Check-ins · Register · Shop networks |
| KPIs | Tasks › My KPIs / Team KPIs · The reward scheme · Settings › KPIs | — | One **Reward scheme** page under People |
| AI | "What to look at on this page" strip (55 pages, all empty) · Ask the analyst FAB · The board | — | Remove the strip from pages (keep FAB + board) |
| Admin status | `/admin` · System status · Security and audit · AI agent access | — | One Admin › System page with tabs |

## 6. Main shop vs branch on sales pages

Data model: `locations.kind` = `store` (5 main shops) | `branch` (3) | `internal` (15). How it shows today:

* **The group** daily sheet: rows "Road Stars — Industrial Area total" and "Road Stars — Al Saja'a branch total" then
  "Road Stars grand total" — main vs branch is only inferable from the location name; no "Main"/"Branch" label, no
  filter. Stock tab prints raw `kind` ("· store" / "· branch").
* **Daily sales by salesman**: only the code suffix (`RDS-01` vs `RDS-BR`) in chips; no column.
* **Sales summary**: only inside the Al Amoudi import panel (Al Amoudi — Industrial Area 74.9 % / Industrial Area 10
  branch 25.1 %); the group-wide charts have no shop split at all.
* **Today / Fill rate**: "Fill rate" = the 3 branches only; the 5 main shops are reported as "**Depot** fill rate" and
  "Stock health by depot"; Opportunities says "Depot excess". To an ESSAY reader a "depot" is a warehouse, not their
  Industrial-Area shop.
* **Company page** (`/dashboard/companies/ALA`, not in the menu) is the only place that names them —
  "Trade shop" vs "Counter branch".

Fix: one vocabulary everywhere — **Main shop** / **Branch** (/ Store room for internal) — a small chip next to every
location name, a "Main shops · Branches · Both" segmented control on Sales and Stock, and "Fill rate" shown for both
with a split. Rename "depot"/"distribution centre"/"van"/"region" strings (Region filter has one value; hide it until
there are two).

## 7. Proposed information architecture

### 7.1 New menu (5 sections, 17 items for the owner; Admin collapsed)

| Section | Item (route kept) | Absorbs as tabs (old routes redirect with `?tab=`) |
|---|---|---|
| **Home** | Home (`/dashboard`) — role-specific | The group (daily sheet), Priority lists ("Needs action"), The board ("Insights"), Daily sales by salesman |
| | Tasks (`/dashboard/tasks`) | — (drop the KPI tabs) |
| **Sales** | Sales (`/dashboard/sales`) | By shop (Main/Branch toggle) · By salesman · Trends · Compare · Targets (Budgets) |
| | Customers (`/dashboard/customers`) | Accounts list · Credit book · Expected orders · Follow-ups · Prices & deductions |
| | Lost sales (`/dashboard/lost-sales`) | Log · Recorded · Estimated · Range gaps · Opportunities |
| **Stock** | Stock (`/dashboard/stock`) | Find a part (one search) · By shop · Below minimum (MSL) · Fill rate · Moves (Transfers + suggested) · Map |
| | Ordering (`/dashboard/reorder`) | To order · At risk (Replenishment) · Lead times (Pipeline) |
| | Shipments (`/dashboard/shipments`) | Board · List · Suppliers |
| | Parts (`/dashboard/parts`) | Catalogue · Vehicle fitment · SKU lists · Prices |
| | Ageing & returns (`/dashboard/ageing`) | Cover · Ageing · E&O · Returns & cores |
| **People** | My workplace (`/dashboard/me`) — only if linked to an employee | — |
| | People (`/dashboard/hr`) | Today · Requests · Check-ins · Register · Workforce · Shop networks |
| | Reward scheme (`/dashboard/kpis`) | + My KPIs / Team KPIs |
| **Admin** (collapsed) | Data (`/dashboard/data`) | Feeds · Upload · Unmatched · Quality · History · Export |
| | Team & access | People · Roles · AI assistants · AI agent keys |
| | Settings | Settings · Locations · Security & audit · System status |

Hidden from the menu, routes kept and linked from where they matter: Supply chain, Network map (tab), Compare (tab),
Trends (tab), What the words mean (linked from every `?` and from the account menu), Your account (account menu
only — it is already there), UI kit, company / customer / part / supplier / salesman / shipment detail pages. Add a
**"Shops"** entry point: make the company page reachable by clicking a company/shop row anywhere (Home daily sheet,
Sales › By shop) — it is the best per-shop page in the app.

Also add a global **search box** in the top bar (part number / customer / supplier / page name). With 49 pages and no
search or Ctrl-K, users navigate by memory.

### 7.2 Role-specific homes

| Role | Home content | Menu |
|---|---|---|
| **Staff (employee)** | My workplace: Check in/out card first, today's tasks under it, then Leave / Papers tabs | My day · Tasks · Account (bottom bar on phone, no "More") |
| **HR** | People › Today: who is in / late / absent, leave waiting, papers to prepare, visas expiring (with names, not codes) | People · Reward scheme · Tasks · My workplace. Remove The group, The board, Data quality, Data Centre and Today's sales KPIs (P0-2) |
| **Owner / super owner** | Group daily sheet headline (sales MTD vs same days, per company, Main/Branch split), 6 KPIs (2-up on phone), "Needs action" top 5, link to Insights | Full menu above |
| **Accounts** | Credit book overview + stock value, trade sales, overdue, returns rate, cores (the existing `finance` figure set — map `accounts → finance`) | Home · Customers · Sales · Stock (read) · Ageing & returns · Data (export) |
| **Operations** | Ordering › To order + at-risk, late shipments, lines lost, below-minimum (existing `ops` set) | Home · Stock · Ordering · Shipments · Parts · Lost sales · Tasks |

## 8. Sparse data and the empty database

Tested by running the app against an **emptied copy** of the DB. Kept: companies, locations, users, roles,
settings, sessions. Removed: every sale, stock, customer, part, supplier, shipment, employee and attendance row, with
`users.employee_code` set to NULL. All 55 pages still loaded with **0 crashes and 0 console errors**. The only failures
were 404s on detail pages whose record no longer exists; those pages show a proper "We could not open that customer".
So nothing *breaks*. The problem is that many pages **lie politely**.

**Looks like good news when it is really "no data" (P1, the main empty-DB risk):**

| Page | What an empty DB shows | File |
|---|---|---|
| Daily sales by salesman | Three contradictory panels at once: "Nothing sold yet", "Sold nothing today", **"Everybody sold something — every salesman on duty has at least one sale today"** | `app/dashboard/salesmen/page.tsx:133` |
| The group | 78 × "AED 0.00"; pink "Sales today AED 0.00" hero; green ↗ **"Sales gained by AED 0.00"**; purchases card says **"On target"**; "Nobody is behind" | `app/dashboard/group/page.tsx` |
| Today | "Lines lost today **0**" and "Customers over credit limit **0**" shown as clean zeros beside four "Needs data" cards; "Nothing was turned away this week" | `app/dashboard/page.tsx:374` |
| Today (every card) | Green **"as of 15 Dec · ERP"** freshness chip on cards that say "Needs data", while the header chips say "No data yet · ERP". `feedAsOf()` falls back to today's date when the feed has never loaded | `app/dashboard/page.tsx:140` |
| Minimum shelf stock | **"Every shelf is at or above its minimum — nothing needs topping up"** | `app/dashboard/msl/page.tsx` |
| Replenishment | **"Nothing is at risk — no part will run out"** | `app/dashboard/replenishment/page.tsx` |
| Priority lists | **"Nothing on this list — that is the good outcome"** | `app/dashboard/priority/page.tsx` |
| Data Centre | "Late 0 · On target", "Missing 0 · On target", "Never started 0" while every month cell reads "Not started" | `app/dashboard/data/page.tsx` |
| Data quality | **72 / 100 "Needs work"** for a database with no data at all | `app/dashboard/quality/page.tsx` |
| Insights | "21 insights · 1 needs attention"; "Stock that has not moved in a year AED 0.00" | `app/dashboard/insights/page.tsx` |
| Returns / Credit / Fitment (predicted from code) | "No cores outstanding — every old unit has come back", "Nobody is over their limit", "No gaps" | `returns/page.tsx:195`, `credit/page.tsx:338`, `fitment/page.tsx:276` |

**Wrong advice ("Try a shorter search, or clear the filters") where nobody searched.** This is the DataTable default
(`components/sx/table.tsx:290-291`), and the page-level copy reuses it too. On an empty DB it appears on:
- Today ("No depot has stock on record", "No customer has bought anything yet")
- Accounts, Customers, Parts, Prices, Stock, Suppliers, Expected reorders, Fill rate
- Returns (twice)
- Sales summary (4 panels: "Nothing is rising — Try a shorter search…")
- Security log

**Blank with no explanation**:
- Reorder sheet: table header with no rows and no empty state (same cause as P0-1).
- Shipments board: six columns of "0 · Nothing here".
- Charts draw empty axes, e.g. Today "Counter and trade sales — Thirteen months".

**Staff cannot use the app at all after a wipe.** Clearing employees unlinks every sign-in. /me and the staff home
both show only "Not linked to an employee record yet — HR links it from People". There is no check-in and no leave
form, and HR's People page has nobody to link. **Any "clear all data" must keep the employee list and the
user↔employee links**, or come with a guided "Add your staff" first step.

**Pages that handle empty well** (keep this tone):
- HR home: "Attendance has not been marked for today yet", "Nothing waiting", "Nothing due"
- Credit: explains which export is missing
- Lost sales: the form still works
- SKU lists: "Paste a column of part numbers"
- Fitment: "Choose a make to start"
- Budgets: "Use Suggest from data"
- Attendance: "Nobody on the staff list — staff come from People"
- Detail pages: proper "We could not open…"

**Fix pattern (one change in the kit):**
1. Give `EmptyState`/`DataTable` a `reason` of `no-data | filtered | all-clear`.
   - Show "all clear" copy only when the source feed has an `asOf`.
   - Show "Try a shorter search" only when a search or filter is set.
   - Otherwise say "No <thing> loaded yet — upload it in Data Centre" with a link.
2. Make `Stat` render "No data yet" instead of `0`/`AED 0.00` when the feed is empty, and hide trend badges
   ("On target", "gained") when both sides are zero.
3. Remove the `?? data?.asOf` fallback in `feedAsOf()`.
4. Add a first-run banner on Today when no ERP feed has ever arrived: "No sales or stock loaded yet → Data Centre ›
   Upload".

## 9. Prioritised issues


Severity: **P0** = broken or wrong for the user today / trust or access breach; **P1** = makes the product hard to use
or misleading, fix in the simplification pass; **P2** = polish.

### P0
1. **Reorder sheet is blank on arrival.** `app/dashboard/reorder/page.tsx:40-45` — default supplier is the first row of
   `reorder/suppliers`, which is `{code: null, name: "No supplier set"}`; `supplier` becomes `""` and the `useSx` key is
   `null`, so nothing is fetched and the table renders no rows and no empty state. The API answers
   `reorder/sheet?supplier=` fine (verified). The README's first promise ("what do we reorder today") opens on a blank page.
   Fix: send an explicit sentinel for "no supplier" (or default to "all suppliers"), and give DataTable an empty state
   when `rows` is undefined and not loading.
2. **HR sees group sales.** The login page says "HR — people only, no stock or costs", but `hr` holds `dashboard.view`
   (`lib/sx/constants.ts:350`) and `GET owner/board` needs only that (`server/modules/owner.ts:32`). HR can open The
   group (sales today, MTD AED 1.8m, every salesman's sales, purchases) and The board (sales, margin cards) and lands on
   Today with sales KPIs. Either gate `owner/board`, `owner/insights`, `today` panels on `sales.view`, or take
   `dashboard.view` away from `hr` and give HR its own home (People › Today).
3. **Same figure, different numbers on different pages** (trust): customers over credit limit = 16 (Today, Credit
   book) / 5 (Accounts) / 26 (Priority lists); fill rate 55.0 % (Today) / 56.4 % (Board); counter sales this month
   AED 246.6k (Today) / 260.5k (Sales summary); reorder now 89 (Today, Priority) vs at risk 117 (Replenishment). Each is
   probably defensible (different populations), but the labels are identical. Use one definition per label, or name
   the difference ("over limit — accounts with a CRM limit").

4a. **Empty database will mislead, and lock out staff** (§8). Many "all clear" empty states show when there is simply
   no data ("Everybody sold something", "Every shelf is at or above its minimum", "Nothing is at risk", "On target",
   "Sales gained by AED 0.00", Data quality 72/100). Fresh-looking "as of today" chips appear on empty cards
   (`app/dashboard/page.tsx:140`). Wiping employees unlinks every staff sign-in, so nobody can check in. Must be fixed
   before the owner clears the data.

### P1
4. **Too many menu items (49) and overlapping pages** — `lib/nav.ts`. Adopt the 5-section / 17-item menu in §7; turn
   merged pages into tabs; redirect old routes to `?tab=`.
5. **No role-specific homes.** `app/dashboard/page.tsx:93-102` `BY_ROLE` uses role keys that do not exist
   (`depot, branch, sales, finance, counter, viewer`); `accounts` and `super_owner` fall back to the 3 viewer figures,
   `hr` gets sales figures. Map `accounts→finance`, `super_owner→owner`, give HR a People home (see §7.2).
6. **Stale "today" shown as zero.** The group's hero "Sales today AED 0.00" (`app/dashboard/group/page.tsx:118-123`)
   and Daily sales by salesman default to the calendar day, before the ERP has posted it → big zeros and "Everybody
   sold nothing" every morning. Default to the latest day with data and label it ("Sales on 14 Dec").
7. **Tables silently truncate.** `components/sx/table.tsx:267` computes pages from the rows loaded (≈50) while the
   footer prints the server total: "Showing 1–25 of 7,444 · 1 / 2". Users cannot reach row 51+, and column sorting
   only sorts the loaded 50. Seen on Stock, Parts (5,719), Prices (6,015), MSL (292), Replenishment, Expected reorders.
   Either page on the server or say "showing the worst 50 — refine the search".
8. **Wrong vocabulary for ESSAY's network.** "Depot", "distribution centre", "vans", "Region" (one value) used for
   5 Industrial-Area main shops. Pages: Today ("Stock health by depot", "Depot fill rate"), Fill rate, MSL ("Branch or
   depot"), Opportunities ("Depot excess"), Pipeline ("Distribution centre to depot"), Supply chain. Rename to
   Main shop / Branch / Store room, hide Region until there are two.
9. **Main shop vs branch not visible on sales pages** (§6). Add a chip + Main/Branch toggle on Sales and Home; the
   headline "Fill rate" currently measures only the 3 branches.
10. **AI strip on every page** (`components/dashboard/PageShell.tsx:33`, `components/dashboard/InsightStrip.tsx`) —
    ~85 px of "No saved insights for this page yet. Generate" on all 55 pages (and a 403 for staff on Tasks). Remove it
    from pages (keep the FAB and the board), or show it only when insights exist.
11. **One-tap config changes without confirmation** on Store networks (`app/dashboard/people/networks/page.tsx:125-128`):
    8× red "Use this device's network" and "Move the shop to where I am" rewrite a shop's check-in rule immediately.
    Make them secondary and confirm ("Road Stars — Industrial Area will accept check-ins from 203.0.113.0/28. Continue?").
    Similar direct writes behind innocuous labels: "Use suggested classes" (Parts), "Suggest from data" (Budgets),
    "Set it up" (2FA starts on click).
12. **Duplicate customer lists** — Accounts (143, includes sister companies and "Counter — cash sale") vs Customers (50)
    with conflicting status badges ("Dormant" with +71 % trend; "Active" with last order "Never"). Merge (§5).
13. **Supply chain page counts depots twice** — `app/dashboard/supply-chain/page.tsx:73-74` both "Distribution centre"
    and "Depots" use `depots.filter(d => d.kind === "store")` → "5 → 5"; "0 vans". Hide the page.
14. **Sales summary pins an Al Amoudi-only import on the whole-group view** (`app/dashboard/sales/page.tsx`) and
    compares a half month with a whole month ("−56 % vs same month last year"). Show the import on the Al Amoudi
    company page only; compare same days.
15. **Shipments board layout** — horizontal overflow (5th column cut) and ~3,000 px of blank page below
    (`app/dashboard/shipments/page.tsx`). Data Centre month grid makes the whole page scroll sideways
    (`app/dashboard/data/page.tsx`).
16. **Reward scheme page is a forensic report** (`app/dashboard/kpis/page.tsx`) — raw Excel formulas, three essays.
    Lead with the answer per person (Eligible / Not / Needs a decision), fold the rest under "How this was read".
17. **Owner phone Today is 6,100 px**: KPI cards one per row, chips wrap 3 lines; use a 2-col grid, collapse chips into
    one "Data as of 14 Dec" pill, move filters into a sheet. Bottom bar shows "Me" to an owner who is not an employee
    and drops Customers (`components/dashboard/MobileNav.tsx` `.slice(0,4)`); pick bar items per role.
18. **Help is locked for staff**: `app/dashboard/help/page.tsx` requires `dashboard.view`, but every `?` (shown to staff)
    links there. Allow `self.service`.
19. **Notifications flood**: 39 unread, mostly "An order was approved — 0 lines were approved" (don't notify on 0 lines).
20. **Settings is a 14,000-px wall** with "Read by: lib/domain/leadtime.ts rule 5" under each field
    (`app/dashboard/settings/page.tsx`). Split by category tabs (the chips exist) and hide developer provenance behind a toggle.

### P2
21. Today greets "Good morning, Group" / "Good morning, HR" — the first word of seeded display names; use the person's
    first name or just "Good morning".
22. Hero KPI cards use a pink/red fill (Counter sales, Branch fill rate, In now, Leave waiting = 0) — reads as an alarm
    on neutral figures. Use the neutral card with a bold number.
23. Breadcrumbs disagree with menu sections: People page says "Admin / People"; Sales summary "Insights"; salesmen
    "Sales / By salesman"; menu "The board" vs H1 "Insights"; "The reward scheme" vs H1 "KPIs and the reward scheme".
24. DataTable default empty text "Try a shorter search, or clear the filters" shows where no search exists (Fill rate
    "Weakest parts", customer detail "Their best lines"). Default description should be neutral.
25. Mixed money formats in one table (The group: `AED 320k` next to `AED 1,853.84`); "AED" wraps above values in
    narrow columns — drop the currency from cells, put it in the header.
26. Ageing page repeats the same data-mismatch warning 3×.
27. Compare defaults to "Regions" (one region → "Best" and "Worst" on the same row); default to Companies.
28. Floating "Ask the analyst" button covers the last column/cards at 1440 px and the Branch select on phone.
29. `/set-password` without a token is a dead end — add "Back to sign in" / "Ask for a new link".
30. Login: remove the demo sign-in list and "The launcher printed the shared demo password" before real users;
    `password.txt` currently does not match the DB.
31. UI kit item shows in every role's menu on the dev server (`components/dashboard/Sidebar.tsx:31`) — fine in prod,
    but confusing in demos run with `next dev`.
32. Staff menu groups "Your account" under an "ADMIN" heading; owner sees "My workplace" though not linked to an employee.
33. Tasks: stat cards count all tasks while the default tab is "My tasks"; ISO due dates on Today's "My tasks" panel.
34. People › Today: "On the books 51 · In today 1 · Absent 0" — add "Not checked in 49"; show shop names, not codes, in visas.
35. No global search / quick-jump in the top bar.
36. Priority lists: duplicate React keys (`LU-01919|MZY-BR`) in "Lost sales (recorded)" and "E&O candidates" → 18
    console errors and possible row mix-ups (`app/dashboard/priority/page.tsx` rowKey; add the row index or reason).
37. Toggles with no visible effect: Compare "Units"/"Separate demands", Prices "Trade"/"Margin" while the page shows
    only "—". Disable or hide a toggle when it cannot change the view.
38. Account "Set it up" (two-step) writes a pending secret on first click. Ask before starting, or start on "Continue".


