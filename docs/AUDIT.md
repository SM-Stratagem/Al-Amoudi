# Readiness audit and change tracker

**Opened 15 December 2026.** This file tracks every change asked for in the
readiness brief, from the audit through to sign-off. Each line has an ID, a
severity, an owner stream and a status. Update the status here as work
lands; do not delete lines, strike them through or mark them `won't do` with
a reason.

The detailed findings, with file and line references, are in
[`docs/audit/`](audit):

| Report | Area |
|---|---|
| [data.md](audit/data.md) | Empty database, bootstrap, demo data, Sabkha, main store vs branch, Wisdom readiness |
| [hr.md](audit/hr.md) | HR, People, leave, papers, reward scheme, Wi-Fi check-in |
| [reliability.md](audit/reliability.md) | Failure handling, validation, idempotency, security, the `/admin` console |
| [ux.md](audit/ux.md) | Every page clicked, as five roles, on desktop and phone, seeded and empty |

## The brief

1. Simpler and easier to use and to navigate.
2. Clear the databases: no mock data, no data at all, ready for Wisdom.
3. Everything works end to end; `/admin` works for maintenance.
4. Every feature stress-tested; proper failure points; graceful failure.
5. HR properly backed and recorded; no failure point.
6. Wi-Fi check-in working properly.
7. Road Stars and Al Mazaya each have two stores, a main store and a
   branch: make the difference plain and sales easy to see per store.
8. Remove the Sabkha branch.

## What the audit found, in one paragraph

Nothing crashes: all 55 pages load with no console errors on seeded data and
none returns a 500 on an empty database. The problems are underneath. An
empty database cannot be used at all, because nobody can sign in and nothing
creates the companies, and the app reloads Al Amoudi's Excel files into it on
every deploy. The branding route hands the shared demo password to anyone
when demo mode is on. Wi-Fi check-in does not work on IPv6, and the GPS
fallback trusts whatever position the phone sends. There is no way to add an
employee. A double tap checks in twice, an overnight shift can never check
out, and two approvals deduct leave twice. One failed cold start breaks a
server instance until it is recycled. Sign-out leaves the session alive, and
the service worker keeps every data response on shared shop PCs. The export
ignores company scope and cost permission. The Data Centre's generic import
reports rows imported and writes none. The menu has 49 items, several pages
give different numbers for the same label, and an empty database shows "all
clear" where it should say "no data yet". Main store and branch are labelled
"trade shop" and "counter", and availability figures drop the main stores.

## Decisions taken

| # | Decision | Why |
|---|---|---|
| D1 | "No data at all" keeps the **structure**: the group, the four companies, their seven stores, the roles, the connector and job rows, and the settings. Everything else goes: parts, stock, movements, sales, customers, suppliers, employees, attendance, leave, KPIs, imports, tasks, notifications, and every demo sign-in. | Without the structure nobody can sign in or load a file; the structure holds no data. |
| D2 | A fresh database gets its first owner through a one-time **`/setup`** page. It only opens while there is no active user, and only with the `PF_SETUP_TOKEN` set on the server. | Vercel has no terminal to run a script in, and a page anyone could open would be a takeover. |
| D3 | The live database is cleared from **`/admin` → Maintenance → Clear business data**: you see a preview of the counts, type a phrase, and enter your password again. The clear is one transaction and is written to the audit log. Your own sign-in is kept. | This session cannot reach the Neon database, and a clear that runs on its own at deploy time is too dangerous. |
| D4 | The automatic load of `seed/amoudi/` at build and at start is **removed**. The files stay in the repository and can be uploaded on purpose from the Data Centre. | Otherwise the cleared database refills itself on the next deploy. |
| D5 | The synthetic data generator stays, but only as the test fixture. It writes to a temporary file, and it refuses Postgres and production. | The 143 tests need data, and they must never touch a real database. |
| D6 | Store kinds are relabelled **Main store** and **Branch** everywhere, with one main store per company. A store also gets an `erp_code`, so Wisdom's store codes map onto it. | Matches how the business talks about its shops, and how Wisdom will name them. |
| D7 | Wi-Fi check-in matches the store's **public address**: IPv4 exact or CIDR, IPv6 by /64 prefix by default. The default rule becomes **Wi-Fi only**, with GPS as an option that HR reviews. | This is the only network fact a web page can know, and a GPS position the phone reports can be faked. |
| D8 | Wisdom gets a **staged ingestion API**: an API key, batches per kind, idempotent on Wisdom's own document and line IDs, validated, with bad rows quarantined and a cursor per kind. The on-premises reader that pulls from Wisdom's SQL Server is the next step, once Versatile supplies the data dictionary. | We cannot write the SQL without their table names. Everything after the read can be built now. |

## Workstreams

| Stream | Scope |
|---|---|
| **A — Data lifecycle** | bootstrap, `/setup`, wipe, preload removal, demo removal, Sabkha, test fixtures |
| **B — HR and check-in** | People, HR, leave, papers, scheme, Wi-Fi |
| **C — Reliability and admin** | failure handling, security, `/admin` maintenance console |
| **D — Navigation and home pages** | menu, role homes, tabs, mobile |
| **E — Empty states, numbers and stores** | honest empty states, consistent figures, sales by store (main vs branch) |
| **F — Wisdom readiness** | ingestion API, staging, publish, freshness, Data Centre import, export |

Status: `todo` · `doing` · `done` · `verified` (checked end to end after merge).

### A — Data lifecycle

| ID | Sev | Change | Status |
|---|---|---|---|
| A1 | P0 | Stop the automatic Al Amoudi load at build (`scripts/preload.ts`) and at boot (`server/ctx.ts`). Keep the files; upload them from the Data Centre on purpose | done |
| A2 | P0 | `server/structure.ts`: group plus RDS, MZY, ALA, MRS, and seven stores (RDS-01/RDS-BR, MZY-01/MZY-BR, ALA-01/ALA-BR, MRS-01), roles, connector and job rows. `ensureStructure()` is idempotent and runs at build and at boot | done |
| A3 | P0 | `/setup` first-owner page: open only while there are no active users, and only with `PF_SETUP_TOKEN` | done |
| A4 | P0 | Remove the demo password from `GET branding`; remove the login page's demo account list, `DemoBanner`, `PF_DEMO_OPEN` and the build's demo staff; make the default company name a real one, not DEMO | done |
| A5 | P0 | `server/wipe.ts`: classify every table (structure, business, log). `wipePreview()` and `wipeBusinessData()` run in one transaction on both dialects. A guard test fails if any table is unclassified | done |
| A6 | P0 | Remove Sabkha (SBK, SBK-01) from the seed, structure, comments, docs and placeholders; delete its rows from existing databases | done |
| A7 | P1 | Tests run on a temporary fixture database, never `.local/demo` and never `DATABASE_URL` | done |
| A8 | P1 | `seed:neon --reset` and the generator refuse production and Postgres | done |
| A9 | P1 | `POST locations/import` leaves out `company_code`, so every new row fails | done |
| A10 | P1 | Locations: `kind` reads Main store / Branch; add `erp_code`; at most one main store per company | done |
| A11 | P2 | README and docs describe an empty product with a setup step, not a demo | done |

### B — HR and Wi-Fi check-in

| ID | Sev | Change | Status |
|---|---|---|---|
| B1 | P0 | Wi-Fi: parse IPv4 and IPv6 properly; IPv6 by prefix (default /64); canonical form; reject private, CGNAT, link-local, ULA and over-wide ranges | done |
| B2 | P0 | Trust only proxy headers that cannot be spoofed (`x-vercel-forwarded-for`, `x-real-ip` on Vercel); `x-forwarded-for` only when `PF_TRUST_PROXY` says so | done |
| B3 | P0 | Default rule becomes Wi-Fi only. GPS is opt-in, needs a sensible accuracy, and is flagged for HR review | done |
| B4 | P0 | Add an employee, edit one, and record a leaver, all scoped to the company and audited | done |
| B5 | P1 | Check-in: a double tap within 2 minutes is one event; overnight check-out closes the open shift; a transaction around every clock write | done |
| B6 | P1 | "Register the network I am on now" in one tap at the store, with a warning when the address looks like mobile data; old addresses age out; a store-manager permission | partial — one-tap register, mobile-data warning, confirm, Replace, last-check-in age; old networks are flagged after 14 days without a check-in, not removed automatically |
| B7 | P1 | Staff see why a check-in failed: no network registered for their shop, location refused, too far away | done |
| B8 | P1 | Leave: the decision is one conditional transaction (no double deduction); only annual leave comes off the balance; overlap check; bad dates give 400, not 500; the request ref cannot collide | done |
| B9 | P1 | Refusing leave from HR Overview sends the reason; the attendance mark shows errors | done |
| B10 | P1 | A leaver's sign-in is switched off; one active sign-in per employee (unique index) | done |
| B11 | P1 | The attendance register lists every active employee, not only those already marked | done |
| B12 | P1 | HR can void a clock event and accept or reject a flagged check-in; correction times are validated | done |
| B13 | P1 | Reward tracker upload only replaces the uploader's own companies | done |
| B14 | P2 | Paper request states can only move forward; requests go to the employee's own company HR, not the owner; empty reward scheme explains that no tracker is loaded | done |
| B15 | P1 | Tests: the 28 listed in [hr.md](audit/hr.md), on the fixture database | partial — 32 tests (server/checkin.test.ts, server/hr.test.ts) cover the hr.md areas on a temp database; not mapped one-to-one to the 28 listed |

### C — Reliability, security and `/admin`

| ID | Sev | Change | Status |
|---|---|---|---|
| C1 | P0 | A failed cold start is not cached; a database outage returns a JSON 503 and is logged; connect and statement timeouts | done |
| C2 | P0 | Error boundaries: `error.tsx`, `global-error.tsx`, `not-found.tsx`, `loading.tsx`; `instrumentation.ts` with `onRequestError` | done |
| C3 | P1 | The errors table records user, route, request ID and stack (server side only); production logs errors | done |
| C4 | P1 | Client: redirect to `/login` when the session expires; timeouts; retry safe reads; every page shows its read error | done |
| C5 | P1 | Idempotency: one key per user action (not per call), tied to user and route, reserved before running | done |
| C6 | P1 | Sign-out ends the session on the server (`x-pf-session` from the cookie); password change keeps the current device | done |
| C7 | P1 | The service worker no longer stores data responses, and sign-out clears its caches | done |
| C8 | P1 | Login throttle by IP; failed two-step attempts are counted; a code cannot be reused | done |
| C9 | P1 | Writes check the Origin header (CSRF); HSTS and a CSP | done |
| C10 | P1 | Validation on the routes listed in [reliability.md](audit/reliability.md): prices, settings by type, transfers, shipments, reorder approve and fill-to-target, returns, tasks, budgets, connectors; `rbac/people` in one transaction | done |
| C11 | P0 | `/admin` → Maintenance: health (DB latency, schema), maintenance mode (everyone but admins sees a maintenance page), clear business data (A5), sessions with revoke-all, locked accounts with unlock, run a job now, recent errors, audit of console actions | done |
| C12 | P1 | `GET health` without sign-in, for uptime checks | done |
| C13 | P1 | Scheduled jobs actually run: a Vercel cron route protected by `CRON_SECRET` (session, idempotency and error clean-up; visa alerts) | done |
| C14 | P2 | The `admin/*` error routes need `platform.admin`, not `audit.view` | done |

### D — Navigation and home pages

| ID | Sev | Change | Status |
|---|---|---|---|
| D1 | P1 | Menu: 49 items become about 17 in five sections (Home, Sales, Stock, People, Admin). Related pages become tabs of one entry; old routes still open | done |
| D2 | P1 | A home per role: staff go straight to check-in; HR to People today, with no sales; the owner to the daily sheet with main vs branch; accounts and super owner get their figures | done |
| D3 | P0 | HR no longer sees group sales or the board (`dashboard.view` taken away from `hr`; the board checks `sales.view`) | done (also taken off existing databases, once) |
| D4 | P1 | Phone bottom bar per role ("Me" only for staff, Customers kept for the owner); owner Today has two cards per row | done |
| D5 | P2 | Greeting uses the person's name; Help open to staff; `/set-password` without a link explains itself | done |

### E — Empty states, numbers and stores

| ID | Sev | Change | Status |
|---|---|---|---|
| E1 | P0 | Empty states carry a reason (no data yet, filtered, all clear). "All clear" and "on target" only show once data has arrived; "No data yet" replaces AED 0.00 | done |
| E2 | P0 | Today's cards no longer stamp today's date on figures that have no data | done |
| E3 | P0 | Reorder sheet: opens on a real supplier, or explains why it is empty | done |
| E4 | P0 | One definition each for over credit limit, fill rate, counter sales this month and reorder now / at risk, used by every page | done |
| E5 | P1 | **Sales by store**: per company, main store vs branch vs total, this period against the last, margin only for roles with cost access. At the top of Sales and on The group | done |
| E6 | P1 | A Main / Branch / All filter (`?location=` in the scope) on Sales and Home | done |
| E7 | P1 | Fill rate, lost sales and priority count the main stores as well as the branches | done |
| E8 | P1 | Vocabulary: no depot, distribution centre, van or one-value region; Supply chain stops counting shops twice | done |
| E9 | P1 | Tables page past row 50; the table's empty text only says "try a shorter search" after a search | done |
| E10 | P2 | Priority lists' duplicate row keys; the Compare and Prices toggles that do nothing; the empty AI strip hidden until it has something to say | done |
| E11 | P1 | "Today" sales pages default to the latest day that has data | done |

### F — Wisdom readiness

| ID | Sev | Change | Status |
|---|---|---|---|
| F1 | P0 | `POST ingest/batch` (API key, per kind: stores, items, stock, sales lines, movements, customers, suppliers, employees, attendance) runs stage, validate, then publish or quarantine | done |
| F2 | P0 | Idempotent on Wisdom's IDs: `ext_ref` unique keys on movements, sales lines and stock snapshots; a re-run changes nothing | done |
| F3 | P0 | `fact_month` is rebuilt from the published rows after each batch (today only the seeder writes it) | done |
| F4 | P1 | A cursor per kind; a run record per batch (rows in, published, quarantined, duration); freshness shows the last good sync per store | done |
| F5 | P0 | The Data Centre's generic import goes through the same publisher; today it writes nothing and reports success | done |
| F6 | P0 | `GET data/export` applies company scope and strips cost without `cost.view` | done |
| F7 | P1 | Undo of an import removes its rows | done |
| F8 | P1 | The connector row is the Wisdom ERP; its mappings take Wisdom store codes to our stores (`erp_code`) | done |
| F9 | P2 | `docs/WISDOM-CONNECT.md`: what the on-premises reader sends, with an example batch per kind | done |

### H — Usernames, phone numbers and codes (round 2)

Asked for on 16 Dec 2026: keep the demo sign-ins while testing; sign in with
usernames instead of email; give everyone a phone number; send one-time codes
by app notification, WhatsApp and SMS, because email does not reach people;
set it all up from `/admin`.

| ID | What | Status |
|---|---|---|
| H1 | Demo sign-in shortcuts back on the sign-in page while `PF_DEMO_PASSWORD` is set, with a switch in `/admin` to hide them | done — shown while `PF_DEMO_PASSWORD` is set and `/admin` → Settings → Security → "Show demo sign-ins" is on. The platform administrator is never offered as a shortcut |
| H2 | Every sign-in has a username and a phone number; email is optional. Existing sign-ins get a username from their email | done — existing sign-ins got their username from the part of the email before the @ (`owner`, `hr`, `staff1`…). Email can be blank. Phone numbers are stored as +971… |
| H3 | Sign in with username, phone number or email | done — `050 123 4567`, `+971501234567` and `ahmed.k` all reach the same person |
| H4 | `/admin` → Sign-ins: create, edit, reset (temporary password or link), switch off, unlock | done — plus "Send link to phone" |
| H5 | A temporary password must be changed at the first sign-in | done — until it is changed, only the account page and sign-out answer |
| H6 | App notifications: a phone that installed the app can turn notifications on; codes and the usual notifications reach it | done — account page → Devices → "Notifications on this device". Not tried on a real phone: a headless browser cannot subscribe. On an iPhone the app must be added to the home screen first |
| H7 | WhatsApp (Meta Cloud API or Twilio) and SMS (Twilio), set up in `/admin` → Messages, with a test send and a log of what was sent | done — needs the provider's details to send for real (see `docs/MESSAGING.md`). In the UAE, SMS needs a registered sender ID |
| H8 | One-time codes: short-lived, single use, limited tries, limited resends, never stored in plain text | done — 6 digits, 10 minutes, 5 tries, 60 s before a new one, 5 an hour; kept only as a keyed hash |
| H9 | Forgot password: a code to the person's phone, then a new password, without an administrator | done — the same answer whether or not the name exists. If no code can be sent, the administrators are told |
| H10 | Confirm a phone number with a code before codes are sent to it | done — a phone code goes by WhatsApp or SMS only, so it proves the number |
| H11 | Optional code at sign-in for the roles you choose | done — `/admin` → Settings → Security → "Ask for a phone code at sign-in" (for example `employee`). Off by default; the platform administrator is never asked |
| H12 | A new person's setup link sent by WhatsApp or SMS instead of email | done — the message names the username and the link works once, for seven days |
| H13 | Test mode: until a provider is connected, codes show in `/admin` → Messages so the flow can be tried end to end | done |
| H14 | Tested on Postgres as well as the local database | done — 304 of 304 tests pass against Postgres; the live database's six sign-ins were upgraded in a copy and each flow was clicked through in a browser |

## Sign-off checks

These are run after the streams are merged, on a fresh empty database.

| Check | Status |
|---|---|
| `npm run typecheck` clean | done — clean |
| `npm test` green on the fixture database | done — 246 pass, 1 skipped (the Postgres parity test, which needs a Postgres URL) |
| Fresh DB → `/setup` → owner signs in → every page loads with an honest empty state | done — setup now asks "who are you?" (platform administrator or business owner); a wrong setup token is refused with a clear message; the administrator lands on the home page and opens `/admin` |
| `/admin` maintenance: health, maintenance mode on and off, clear business data | done — during maintenance the owner's writes get 503 and the site shows the maintenance page, while the administrator keeps working. Clearing data asks for the exact phrase (wrong phrase → 400) and your password (wrong → 403), then cleared 76 rows and 3 other sign-ins, left the 4 companies and 7 stores, and every page still answered |
| An employee is added, given a sign-in, checks in on a registered network (IPv4 and IPv6), requests leave; HR approves it once | done — home internet and another company's router are refused with a message naming the IP; the main store's IPv4 router and the branch's IPv6 /64 both check in. Leave: 5 days approved, a second approval gets 409, the balance drops by 5 once, an end date before the start date gets 400 |
| A Wisdom batch is ingested twice: the second run changes nothing; a bad row is quarantined | done — the same batch again is replayed; the same rows in a new batch are "unchanged"; a row for an unknown store is held; the import key cannot read HR (403). Found and fixed: a part sent once per company was held as a duplicate (see G2) |
| Sales by store shows main and branch for Road Stars and Al Mazaya | done — All / Main stores / Branches each change the table and the "Sales this month" tile together (AED 1,040 / 790 / 250 on the test data) |
| No Sabkha anywhere | done — none in the code or the database; a test keeps it that way |
| Every page walked as owner, HR, staff and accounts, on desktop and phone | done — 55 pages (plus every tab) for each of administrator, owner, HR, accounts and staff, on desktop and an iPhone-sized screen: no crashed page, no browser error, no server error. Pages outside a role's menu show "You don't have access to this page" |

### G — Found during sign-off, fixed

| ID | What | Status |
|---|---|---|
| G1 | A brand-new database could only make an owner, and an owner cannot make a platform administrator, so `/admin` was out of reach. Setup now offers both. | done |
| G2 | Wisdom sending the same part for Road Stars and Al Mazaya in one items batch held the second copy for review, so every shared part would have filled the review list. The catalogue is group-wide: the second copy now counts as unchanged. The same part twice for one company is still held. | done |
| G3 | The home page's main tile was "Counter sales" (branches only), so "All stores" showed AED 250 beside a table totalling AED 1,040. It is now "Sales this month" for the stores you pick. The split tiles and the chart say "Main stores" and "Branches". | done |
| G4 | A boot could fail after Wisdom batches with repeated lines (an index the schema created and then dropped). Fixed with two tests. | done |
| G5 | The freshness chip "Counter sales" was really the lost-sale log; renamed. | done |

## What you need to do on the live site

1. **While you test:** keep `PF_DEMO_PASSWORD` set; the sign-in page shows
   the demo accounts. When testing ends, remove it in Vercel (or switch off
   `/admin` → Settings → Security → "Show demo sign-ins").
   Set `PF_SECRET_KEY` (a long random string) so codes and provider tokens
   are protected. Then follow `docs/MESSAGING.md` to connect WhatsApp or SMS.
2. When testing ends, sign in at `/admin` as the developer and run
   **Maintenance → Clear business data**, ticking "also remove every other
   sign-in" (this removes the demo accounts too).
3. Set `PF_SETUP_TOKEN` (any long random string) before a deploy to a new
   database. Set `CRON_SECRET` for the scheduled jobs.
4. Ask whether `alamoudi.sm-stratagem.si` sits behind Cloudflare, and whether
   each store has a fixed public IP from its ISP. A fixed IP makes Wi-Fi
   check-in reliable. Without one, HR re-registers the network from the
   store when it changes.
