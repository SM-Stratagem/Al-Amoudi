# Audit: data lifecycle, bootstrap, stores (READ-ONLY)

Repo: `/home/user/Al-Amoudi` at `0754aa9`. Nothing was edited. The local DB (`.local/demo/company.db`, 113 MB) was opened read-only for counts.

Severity: **P0** blocks the owner's ask or is a security issue. **P1** is wrong or misleading and should be fixed in this pass. **P2** is polish.

Local DB today: 6 companies (incl. SBK), 23 locations (8 sites plus 15 internal holds, 3 of them SBK-*), 260,708 movements, 6,015 parts, 143 customers, 55 employees, 11 users, `_preload.amoudi = done`, `branding.companyName = "DEMO - ESSAY Group (Retail Division)"`. SBK-01 has the most sales rows of any site (51,910, AED 22.5m), all generated.

---

## A. What happens on a brand-new empty database

### A1. Who writes what (code path → tables)

| Step | Where | Runs when | Tables written |
|---|---|---|---|
| `migrate()` | `server/db.ts:229-245`. Called from `server/ctx.ts:106` on every boot, `scripts/preload.ts:33` on every build, and several scripts | always | DDL only (71 `CREATE TABLE`s). **No rows.** `schema.sql` has no `INSERT`s and no FKs (`grep REFERENCES` = 0). |
| `syncRoles()` | `server/preload.ts:107-132` | **only** at build (`scripts/preload.ts:35`) and `scripts/migrate-roles.ts:39`. **Not** at server boot (`ctx.ts` never calls it) | `roles` (7 built-ins) |
| `preloadAmoudi()` | `server/preload.ts:43-99` | build (`scripts/preload.ts:37`) **and** first server boot (`server/ctx.ts:150-156`, unless `PF_PRELOAD=off`). Also forced by the seeder (`seed/generate.ts:799-804`) | `settings` (`_preload.amoudi` flag), `imports`, `employees` (ALA salesmen), `sales_reports`, `sales_report_lines`, `parts`, `part_groups`, `suppliers`, `customers`, `movements`, `stock_lines`, `stock_age`, `fact_month`, `feeds`, `kpi_tracker_*`. Deletes via `purgeOperational`/`purgeDemoStaff` (`server/amoudi.ts:319-366`) |
| `seedStaff()` | `seed/staff.ts:32-100` | build when `PF_DEMO_PASSWORD` is set (`scripts/preload.ts:39-44`), the seeder (`seed/generate.ts:814-816`), `scripts/demo-staff.ts` | `users` (staff1/staff2), `user_scope`, `location_networks` (fake 203.0.113.0/28), `clock_events`, `attendance` notes, `leave_requests`, `doc_requests`, `notifications`. It needs `employees` at RDS-01/MZY-01 to already exist, so on an empty DB it does nothing |
| `generate()` | `seed/generate.ts:67-820` | `npm run seed`, `npm run demo` (`scripts/demo.mjs:25-29`), `npm run seed:neon` (`scripts/push-neon.ts:41`) | **Everything.** This includes the only writer of `companies` (`:130-137`), the bulk `locations` (`:142-151`), `settings` (all defaults, `:119-120`), `roles` (`:254`), demo `users` + `user_scope` (`:252-275`), `connectors` (`:723-729`), `jobs` (`:733-736`), plus all business tables. `--reset` on Neon DROPs every table (`:96-108`) |
| `migrate-roles.ts` | `scripts/migrate-roles.ts:43-70` | manual | `roles`; creates `developer@sm-stratagem.com` with `PF_DEMO_PASSWORD` |

**Result on a truly empty DB (fresh Neon branch or a new local file):**
- **P0.** `companies` and `locations` stay empty. Nothing outside the seeder inserts companies: no route does (`grep "INSERT INTO companies"` finds only `seed/generate.ts`). Locations can be added in the app (`server/modules/locations.ts:68-124`), but `POST locations/one` refuses unless the company row exists (`:84-85`). So an empty DB cannot be configured from the UI at all.
- **P0.** On the first boot, `preloadAmoudi` still loads Al Amoudi's real Excel into `movements`/`stock_lines`/`fact_month` with `location_code` ALA-01/ALA-BR. The `locations` rows for those codes do not exist, so the data is orphaned. `companyLocations()` returns `[]`, so `purgeOperational` is a no-op (`server/amoudi.ts:303-325`).
- **P0. Nobody can sign in.** `users` is empty, there is no first-run or setup flow, and no "create the first owner" route (searched for bootstrap / first-run / setup: none). Every user-creation route (`rbac.ts:317`, `people.ts:633`) needs an existing `users.manage` session. The only ways in are the seeder, `seed/staff.ts`, or `scripts/migrate-roles.ts`, which makes `developer@` from `PF_DEMO_PASSWORD`.
- **P1.** Locally without `.local/demo/`, `scripts/preload.ts:25-26` skips everything, including `syncRoles`. Roles are then empty. `session.ts:29-41` falls back to `ROLE_PERMISSIONS`, so this does not break anything, but Team & access lists no roles.
- `connectors` and `jobs` stay empty (only the seeder writes them, `seed/generate.ts:723-736`). The Data Centre "ERP" card (`datacentre.ts:202-228`) shows `connector: null` and System status lists no jobs.
- `settings` can stay empty: `ctx.ts:54` merges `SETTING_DEFAULTS`. **But** the default `branding.companyName` is `"DEMO - ESSAY Group (Retail Division)"` (`server/settings-defaults.ts:323`). So a fresh production DB turns on demo mode: the banner, the login shortcut list, and the password disclosure (see B2).

### A2. Minimum structural data the app needs

1. `companies`: ESSAY (group), RDS, MZY, ALA, MRS, with brand colours and sort order. Needed by `GET branding`, the switcher (`companies.ts:21-26`), `POST locations/one`, budgets, the map and the KPI tracker matching.
2. `locations` (kind store|branch): RDS-01/RDS-BR, MZY-01/MZY-BR, ALA-01/ALA-BR, MRS-01, with `supplies_from` and `is_hub`. Internal holds (`*-DMG/CORE/PACK`, `seed/network.ts:59-80`) are generated, not real. Create them only when Wisdom shows such warehouses.
3. `roles`: `syncRoles`.
4. `connectors` rows: `erp` = Wisdom 9, `einvoice`, `file` (today only seeded at `seed/generate.ts:723-729`).
5. `jobs` rows from `JOB_DEFS` (`server/jobs.ts`), all "not started".
6. One active `owner` (or `developer`) user with a password, or an invite token (`password_tokens`).
7. `settings`: only overrides are needed, and `branding.companyName` must NOT start with "DEMO".
8. Optional config: `part_groups` (the ledger loader creates missing ones, `amoudi.ts:~495`) and `location_networks` (real store IPs only).

### A3. Every table in `server/schema.sql`, classified (71 tables; the README says 60)

**Structural / config (keep on wipe):** `companies`, `locations`, `roles`, `users`, `user_scope`, `settings`, `connectors`, `connector_mappings`, `jobs`, `location_networks`, `part_groups`, `api_keys`, `dashboard_prefs`, `kpis` (per-user KPI targets).
Business configuration that you could keep or wipe (recommend **wipe**, because all of it is seeded): `msl_rules`, `price_rules`, `recurring_rules`, `budgets`, `quality_acks`.

**Business data (wipe):** `parts`, `vehicles`, `fitment`, `suppliers`, `supplier_lead_times`, `customers`, `customer_sites`, `contacts`, `activities`, `movements`, `fact_month`, `stock_lines`, `stock_age`, `shipments`, `shipment_lines`, `transfers`, `transfer_lines`, `plan_lines`, `plan_runs`, `reorder_drafts`, `approvals`, `lost_sales`, `cores`, `tasks`, `task_comments`, `task_events`, `kpi_snapshots`, `price_history`, `feeds`, `imports`, `unmatched_items`, `corrections`, `connector_runs`, `staged_rows`, `employees`, `attendance`, `leave_requests`, `clock_events`, `doc_requests`, `sku_lists`, `sku_list_items`, `kpi_tracker_months`, `kpi_tracker_periods`, `kpi_tracker_defects`, `sales_reports`, `sales_report_lines`, `notifications` (they point at business items), `insights` (cache), `ai_runs` (prompts and answers quoting business data).

**Logs / sessions / auth (keep, append only):** `audit`, `setting_history`, `errors` (may clear), `idempotency` (ephemeral; may clear), `sessions`, `recovery_codes`, `password_tokens`.

---

## B. Where mock data and the auto-preload are wired in

| # | Sev | Location | What |
|---|---|---|---|
| B1 | **P0** | `package.json` `build` script → `scripts/preload.ts:28-44` | Every Vercel build migrates Neon, then runs `preloadAmoudi` (the committed real Excel) and `seedStaff` when `PF_DEMO_PASSWORD` is set |
| B2 | **P0 (security)** | `server/modules/config.ts:94-128` (`GET branding`, no `u.need`, reachable as `ANONYMOUS` via `app/api/data/[...path]/route.ts:30-32`) | With `demo` true (the default, see A1) and `PF_DEMO_PASSWORD` set (README:61 says to set it in Vercel), the **shared password of owner@/s.owner@/accounts@… is served to anyone, signed out**. `app/login/page.tsx:94-119` prints it and pre-fills it |
| B3 | **P0** | `server/ctx.ts:150-156` | Boot-time `preloadAmoudi` on every cold start. After a wipe that clears `settings._preload.amoudi` or `imports`, the Excel reloads itself |
| B4 | P0 | `server/settings-defaults.ts:323` | Default `branding.companyName = "DEMO - …"` turns on demo mode (`config.ts:110-111`, `rbac.ts:175`, `lib/sx/brand.ts:78`) |
| B5 | P1 | `app/login/page.tsx:11-22`, `:94-120` | Hard-coded `DEMO_ACCOUNTS` list (10 demo emails) and the "Demo sign-in" card |
| B6 | P1 | `components/dashboard/DemoBanner.tsx:6-23`, `app/dashboard/layout.tsx:8,26` | "Demo data… a made-up company" banner |
| B7 | P1 | `lib/sx/auth.ts:20-29` | `PF_DEMO_OPEN=1` signs visitors in as `viewer@demo.alamoudi.ae` |
| B8 | P1 | `scripts/demo.mjs:22-41`, `package.json` `demo`, `seed`, `seed:neon`, `seed:staff[:neon]`, `import:amoudi[:neon]` | Commands that write mock or demo data, some straight to Neon. `seed:neon --reset` DROPs every Neon table (`seed/generate.ts:96-108`). Nothing stops it in production |
| B9 | P1 | `seed/staff.ts:20,23-26,57-60,78-97` | Fake staff logins, a fake network 203.0.113.0/28, a fake leave request and a fake paper request |
| B10 | P1 | `scripts/migrate-roles.ts:43-70` | Creates `developer@sm-stratagem.com` with the shared demo password |
| B11 | P1 | `seed/amoudi/*.xls(x)` (committed, `.gitignore` exceptions) + `server/preload.ts:27-32` | Real sales, staff and supplier data in git. If the owner wants "no data", these must not auto-load. Better: take them out of the repo (history too, if privacy matters) |
| B12 | P1 | `server/modules/platform.ts:76-79` | The env list advertises `PF_DEMO_PASSWORD` and `PF_DEMO_OPEN` |
| B13 | P2 | `server/modules/admin.ts:55` ("Backups are off in the demo"), `app/dashboard/security/page.tsx:136` ("Off in the demo"), `lib/sx/format.ts:223` (`seed: "Demo data"`), `uploads.ts:66` and `amoudi.ts:26,345-366,458` ("demonstration figures", `purgeDemoStaff`) | Demo wording |
| B14 | P2 | `README.md:10-11,15-35,39-45,61-73`, `.env.example` (`PF_DEMO_PASSWORD`), `docs/{INTEGRATIONS,BUILD-REPORT,DATA-REQUEST,AMOUDI-DATA,screen-and-data-readiness,DOMAIN,wisdom-integration-discovery}.md` (the last says at `:158-160` "public synthetic role-selection demo"), `SPARE-PARTS-DEMO-BRIEF.md` | Docs describing a demo |
| B15 | P1 | `server/engine.test.ts:14-27,35-40`, `server/people.test.ts:46-134` | Tests run against the **default DB file** (`getCtx()` → `.local/demo/company.db`) and require the seeded demo users. They also write to it (e.g. a lost-sale POST at `engine.test.ts:138`). Empty the dev DB and `npm test` fails |

### B-fix-1. Fresh deploy: start empty with structure plus a bootstrap admin

1. **New `server/structure.ts`** (canonical, not under `seed/`). Export `GROUP`, `COMPANIES` (ESSAY, RDS, MZY, ALA, MRS) and `SITES` (7 sites, no SBK), moved from `seed/companies.ts`. Make `seed/companies.ts` re-export it so the generator keeps working. Point `scripts/check-contrast.mjs:250` at the new path.
2. **`ensureStructure(store)`**, idempotent, in one transaction:
   - upsert companies by `code` (`ON CONFLICT (code) DO NOTHING`, so admin edits survive);
   - upsert the 7 locations;
   - upsert `connectors` (`erp` "Wisdom 9 (Versatile)", `einvoice`, `file`);
   - upsert `jobs` from `JOB_DEFS`;
   - `syncRoles`;
   - write `settings('_structure.version', N)`.
   
   Call it from the build script (replacing `preloadAmoudi` and `seedStaff`) **and** from `buildCtx`, guarded by the version flag so it is one read per cold start. Remove `server/ctx.ts:150-156` and `scripts/preload.ts:37-44`. Keep `server/amoudi.ts` for manual Data Centre uploads only. Rename `scripts/preload.ts` → `scripts/prepare-db.ts`.
3. **Bootstrap admin, CLI not web.** Add `scripts/bootstrap-admin.ts --email you@… [--neon]`. If no active `owner`/`developer` exists, it creates the owner with an unusable random hash (like `rbac.ts:316`) plus an invite in `password_tokens` (same `makeLink` logic, `rbac.ts:136-143`), and prints `/set-password?token=…` to the operator's terminal only. Refuse if an owner already exists, unless `--reset-link`. Audit it via `auditAnon('bootstrap.owner', email, 'ok')`.
   - Optional fallback env: `PF_BOOTSTRAP_OWNER_EMAIL`, consumed by `ensureStructure` only while `users` is empty. Never put a password in env.
   - Do not print tokens in Vercel build logs.
4. **Demo off by default.** Set `settings-defaults.ts:323` to `"ESSAY Group (Retail Division)"`, and add a one-off `UPDATE settings SET value = 'ESSAY Group (Retail Division)' WHERE key = 'branding.companyName' AND value LIKE 'DEMO%'` to `ensureStructure`.
   - Remove `demoPassword` from `GET branding` entirely (`config.ts:123-127`).
   - Delete `DEMO_ACCOUNTS` and the demo card (`login/page.tsx:11-22,94-120`), `DemoBanner`, and the `PF_DEMO_OPEN` path (`auth.ts:20-29`).
5. **Fence the generator.** `seed/generate.ts` and `push-neon.ts` should refuse when `NODE_ENV=production`, `VERCEL` is set, or the target is `DATABASE_URL`, unless `--allow-demo-on-postgres`. Drop the `seed:neon`, `seed:staff:neon`, `import:amoudi:neon` and `demo` scripts from `package.json`, or rename them `fixture:*`.
6. **Tests.** `npm test` should build a throwaway fixture first: `PF_DB_FILE=.local/test/fixture.db PF_PRELOAD=off node seed/generate.ts --small --reset`, then run with the same `PF_DB_FILE`. The real DB is then never read or written by tests.

### B-fix-2. Safe, audited "wipe all business data"

- **Module.** New `server/wipe.ts` exporting `WIPE_TABLES` (the Business list in A3), `KEEP_TABLES`, `LOG_TABLES`, `previewWipe(store)` (counts) and `wipeBusinessData(store, actor)`.
- **Guard test.** Add one to `server/guard.test.ts`. It parses every `CREATE TABLE` in `schema.sql` and fails if a table is in none of the three lists, so a new table can never be forgotten.
- **Route.** `GET admin/wipe` returns the preview counts. `POST admin/wipe` takes body `{ confirm: "DELETE ALL BUSINESS DATA", password }` and requires an `Idempotency-Key`; register it in `idem`.
  - Permission: `platform.admin` (developer), or add `data.wipe` and grant it to `owner` only.
  - Re-check the password with `hashPassword` against the actor's own row.
  - Refuse if `req.user.scope` is limited (a company-scoped admin must not wipe the group).
- **Order.** There are no FKs, so order is for logic and readability only: children before parents.
  - `sku_list_items, sku_lists, task_comments, task_events, tasks, shipment_lines, shipments, transfer_lines, transfers, reorder_drafts, approvals, plan_lines, plan_runs, sales_report_lines, sales_reports, kpi_tracker_defects, kpi_tracker_periods, kpi_tracker_months, kpi_snapshots, attendance, leave_requests, clock_events, doc_requests, employees, activities, contacts, customer_sites, customers, fitment, vehicles, supplier_lead_times, suppliers, stock_age, stock_lines, fact_month, movements, lost_sales, cores, price_history, price_rules, msl_rules, budgets, recurring_rules, feeds, unmatched_items, corrections, imports, staged_rows, connector_runs, quality_acks, notifications, insights, ai_runs, parts`
  - Then the structural clean-up:
    - `UPDATE users SET employee_code = NULL`
    - `DELETE FROM user_scope WHERE kind = 'customer'`
    - `DELETE FROM location_networks WHERE address = '203.0.113.0/28'`
    - `DELETE FROM settings WHERE key = '_preload.amoudi'` (only once B3 is removed)
    - reset `connectors.last_run_at/last_reason` and `jobs.last_run_at/outcome`.
- **Dialects (one transaction).**
  - Postgres (inside `store.tx`): a single `TRUNCATE TABLE a, b, c … RESTART IDENTITY`. It is transactional in PG and much faster than DELETE on 260k movements. Neon's `Pool.connect()` client in `db.ts:191-205` supports it.
  - SQLite (inside `store.tx`): `DELETE FROM <t>` per table, then `DELETE FROM sqlite_sequence WHERE name IN (…)`. Then **outside** the transaction, `VACUUM` (the file is 113 MB).
  - Do not use `DROP` (that is what the seeder does). Keep the schema.
- **Audit.** The gateway audits writes automatically (`gateway.ts:75-81`, admin module `action`). Also insert an explicit `audit` row inside the same transaction, with `detail = {tables: {name: rowsDeleted}}`, `outcome 'ok'`, and the IP. `audit` and `setting_history` are never wiped. Write a pre-flight `audit` row `admin.wipe.requested` before the transaction, so a failed or rolled-back wipe still leaves a trace.
- **After the wipe.** Call `store.invalidateSettings()`, clear the `ctx` caches, and end every session except the actor's (`DELETE FROM sessions WHERE user_id <> ?`).
- **Demo accounts.** To remove them, delete `users` that are not the actor or the bootstrap owner, plus their `user_scope`, `api_keys`, `sessions`, `recovery_codes` and `password_tokens`. Offer this as a separate checkbox, "Also remove every sign-in except mine".
- **CLI twin.** `scripts/wipe-business-data.ts [--neon] --yes-delete-everything` calls the same `wipeBusinessData`, for the very first clean of Neon before any admin exists.
- **UI.** Settings → Data → "Danger zone", showing the preview table, the typed phrase and the password.

---

## C. Sabkha / SBK / SBK-01 references

| Sev | File:line | What | Removal |
|---|---|---|---|
| P0 | `seed/companies.ts:69-79` | SBK company row | delete |
| P0 | `seed/companies.ts:122-126` | SBK-01 site | delete. This also removes the derived SBK-DMG/CORE/PACK (`seed/network.ts:69-80`), SBK employees (`seed/people.ts:93` loops `SITES`), budgets and MSL rows |
| P2 | `seed/companies.ts:3,8-9` | header says "Five trading companies across eight locations… Sabkha…" | → "Four trading companies, seven sites" |
| P2 | `server/engine.test.ts:639` | comment | edit |
| P2 | `scripts/check-scope.mjs:9` | comment | edit |
| P2 | `app/dashboard/locations/page.tsx:385,387` | form placeholders `SBK-01`, `Sabkha` | use e.g. `MRS-BR`, `MARS — branch` |
| P2 | `docs/DATA-REQUEST.md:346-351`, `docs/AMOUDI-DATA.md:155` | prose ("Eight locations, five companies… Sabkha") | edit |
| P1 | **live databases** (local and Neon): `companies` SBK, `locations` SBK-01/-DMG/-CORE/-PACK, `movements`/`fact_month`/`stock_lines` etc. at SBK-*, `employees.company_code='SBK'`, `budgets(dimension='company',key='SBK')`, possibly `user_scope.value` | Removing SBK from the code does **not** delete it from existing DBs | The wipe removes the business rows. `ensureStructure` should then `DELETE FROM locations WHERE company_code = 'SBK'`, `DELETE FROM companies WHERE code = 'SBK'`, `DELETE FROM user_scope WHERE value = 'SBK' OR value LIKE 'SBK-%'`. A plain wipe would otherwise leave SBK in the switcher |

- **Count-sensitive code:** none hard-codes 5/6 companies or 8/23 locations. `scripts/check-contrast.mjs:250-291` regex-reads `seed/companies.ts` and prints the scheme count without asserting it. `public/brands/` has no Sabkha artwork. Tests use `> 0` style checks (`engine.test.ts:152,872,1060`). Test 13 (`engine.test.ts:676-702`) needs "a company ops2 cannot see", and RDS/MZY/MRS still satisfy that.
- **Not Sabkha but stale:** `seed/people.ts:4` says "the eight who sign in". `SPARE-PARTS-DEMO-BRIEF.md` is unchecked (it does not mention SBK).

---

## D. Store vs branch: how it is modelled and surfaced

### D1. Model
- `locations.kind` is `cdc|store|branch|van|internal` (`schema.sql:115-141`). Related columns are `supplies_from` (branch → parent), `is_hub`, `tracked_balance`, `source_sales`, `stopped_reporting_on`. There is **no explicit "main" flag**, no rule of one main store per company, and no ERP-side code (`erp_code`) separate from our `code`.
- `kind` is **overloaded**. `store` means "replenishment hub / trade shop" and `branch` means "counter". That drives business logic:
  - **P1.** Fill rate, lost sales, priority and transfer only look at `kind='branch'`: `fillrate.ts:100,160,248`, `lostsales.ts:160,169`, `priority.ts:117,125`, `analytics.ts:370`, `assistant.ts:90`, `transfer.ts:157`, `fitment.ts:131`, `pipeline.ts:81`.
    - Consequence: the **main stores' counter sales are excluded from availability KPIs**.
    - **MARS (MRS-01 only) gets no fill rate at all.**
  - The reorder plan only replenishes `kind='store'` and rolls branch demand up to `supplies_from` (`plan.ts:93,125-170`). That fits main/branch and should stay.

### D2. Surfaces
| Sev | Where | What the reader sees | Problem |
|---|---|---|---|
| **P1** | `server/modules/companies.ts:453` `kindLabel: branch ? "Counter branch" : "Trade shop"`; `:154-155,474-477` `counter`/`trade` series; `app/dashboard/companies/[code]/page.tsx:268-269,290-296` "Counter against trade… walk-in counter sales beside sales to trade accounts" | Main store vs branch shown as "trade vs counter" | Wrong meaning. Both of the owner's stores sell over the counter. Rename to **Main store / Branch** and the chart to "Main store vs branch" |
| **P1** | `server/modules/trends.ts:179-240` (`GET sales/summary`), `app/dashboard/sales/page.tsx:37-76` | "Counter sales" = kind branch, "Trade sales" = everything else (internal holds included) | Same mislabel. No per-store or per-company rows. "By region" is useless because every site is Sharjah. `pick()`'s `|| null` turns a real 0 into "unknown" (`trends.ts:193-195`, P2) |
| P1 | `server/modules/analytics.ts:95-99` (`GET today`) | counter = branch, trade = rest | same |
| P1 | `app/dashboard/page.tsx:166,206-208` | The "Every branch" dropdown lists only `kind === "branch"` | Main stores (RDS-01, MZY-01, ALA-01, MRS-01) cannot be picked, although `today?branch=` accepts any code (`analytics.ts:75-81`) |
| P1 | `server/util.ts:127-174` `locationScope` | Supports `?company=` narrowing only | There is no generic `?location=` filter, so no page can be narrowed to one store |
| P2 | `server/modules/companies.ts:570-700` (`companies/overview`, the group page) | Per-company sales; sites only as counts (`:625-628`, `group/page.tsx:465`) | No main/branch sales split on the group board |
| OK | `companies/one` "Sites" tab (`companies.ts:446-473`, page `:371-470`) | Per-site 6-month sales, units, stock, fill | The **only** per-store sales view. It is buried in a tab and has a fixed 6-month window |
| OK/P2 | `GET sales/reports` (`uploads.ts:126-195`), sales page `:163-200` | ERP-printed sales by shop and salesman for ALA | It exists only for uploaded Al Amoudi profitability reports |
| P2 | `server/modules/salesmen.ts:35-48,74` | Daily sheet grouped by salesman. Location = the employee's **home** location, not where the sale was rung up | A salesman who sells in both shops (as the ALA report shows, `amoudi.ts:398-405`) is credited to one. Group by `(salesman_code, location_code)` |

### D3. What is missing for a first-class "sales by store, main vs branch, per company" view
1. **Schema.** Add `locations.role TEXT` (`main`|`branch`) or simply treat `kind store=main / branch=branch` and rename every label. Add `locations.erp_code` (the Wisdom warehouse/branch id) and `sort_order`. Enforce at most one `main` per company in `POST/PUT locations/one` (`locations.ts:68-158`).
2. **Endpoint.** `GET sales/by-store?from=&to=&grain=day|month&compare=prev|yoy`.
   - Read `movements` (`kind IN ('sale','return')`, `SUM(value)`, `SUM(-qty)`, `COUNT(DISTINCT ref)`) for day grain, `fact_month` for month grain.
   - Group by `l.company_code, l.code, l.kind`, using `locationScope` + `?company`.
   - Return per store: sales, units, invoices, margin (cost-gated through `u.redact`), change vs comparison, share of company. Add per-company subtotals (main + branch) and the group total.
3. **UI.** Put a "Sales by store" block at the top of `/dashboard/sales`: a company × {Main, Branch, Total} matrix with a period picker and month trend lines per store. Add a Main/Branch split column to the group board (`group/page.tsx`). Make the `companies/[code]` "Sites" tab the default or a hero, renamed. Rename every "counter/trade" term.
4. **Global store filter.** Add `?location=` narrowing to `u.locationScope` (same narrowing-only rule as `?company=`, `util.ts:135-141`). Add a store picker next to the company switcher, and include main stores in the dashboard dropdown.
5. **Decouple availability KPIs from `kind='branch'`.** Use a `sells_counter` flag (default 1 for store and branch) so main stores and MRS count.
6. **Bug, P1.** `POST locations/import` (`locations.ts:206-211`) inserts without `company_code`, which is `NOT NULL` (`schema.sql:118`). Every new row fails on both dialects. It also ignores `kind` validation and audits nothing specific.

### D4. How imported sales are attributed to a store today
- **Ledger** (`server/amoudi.ts:34-36,138-146,564-591`): the "Location" column `SH` → ALA-01, `BR` → ALA-BR, via the hard-coded `DIVISION` map.
  - A line with no division goes to the part's first located move, else `ALA-01` (`:566-570`).
  - Opening stock (not split by shop) is parked at that "home" store.
  - `salesman_code` is always NULL on ledger moves (`:587`).
  - `value` is **not** the invoice value. It is `cost × the company-average markup` from the sales report (`reprice`, `:375-385`). That is an estimate shown as sales (P1: label it, or replace it with invoice lines from Wisdom).
- **Sales report** (`:300-345` readSalesReport): division headers SH/BR set the location, else `MAIN`.
- **Both are hard-wired to `COMPANY = "ALA"`** (`:33`). RDS, MZY and MRS have no import path at all.
- **Generic Data Centre table import** (`datacentre.ts:246-418`): reads `location|branch|location_code` per row and reports unknown codes. **It never writes any business row.** On `apply` it inserts only an `imports` row and `unmatched_items`, then says "N rows imported" (`:375-417`). **P0 for any non-Amoudi data.**
- **Undo** (`datacentre.ts:141-198`) only marks `imports.state='undone'` and drops unmatched rows. Undoing a ledger or sales-report import leaves every movement, stock line and sales report in place (P1).

---

## E. Wisdom readiness

What exists:
- `server/connectors/README.md`: an adapter contract (`pull/push`, mappings, unmatched, runs, re-runnable). **The directory has no adapter.**
- `server/modules/connectors.ts`: `CONTRACT` per kind (sales has `documentId+lineId` for idempotency, `:52-61`), `connector_mappings` CRUD (`:151-168`), encrypted secret (`:170-197`), and guards that are text only (`:139-145`, "staged, reconciled, published with rollback": **none of it is implemented**).
- Schema: `connectors`, `connector_runs`, `connector_mappings`, and `staged_rows` with `UNIQUE (connector, kind, external_id, period)` (`schema.sql:743-790`). `imports.fingerprint`. `feeds(source, location_code, month, state)` for per-store freshness.
- `jobs.ts:15` lists "connector.sync" every 15 min, but **no scheduler or runner exists**. There is no `setInterval`, no Vercel cron in `vercel.json`, and `staged_rows`/`connector_runs` are never written.
- `docs/wisdom-integration-discovery.md`: Wisdom 9 = VB over (likely) MSSQL, no API. Recommended route is a read-only SQL account plus an outbound agent, with a watermark per table.

| Sev | Gap | Recommended change |
|---|---|---|
| **P0** | No ingestion path writes business tables except the ALA-only Excel loader (D4) | Write `server/ingest/*.ts` publishers per kind (parts, stock, sales lines, customers, suppliers, receipts). Each upserts from `staged_rows` into live tables in one `store.tx`, per company or store. Reuse them for both the Wisdom pull and the Data Centre "table" upload |
| **P0** | `fact_month` is only ever written by the seeder and `amoudi.ts:627`. The schema comment "Rebuilt by the plan worker" (`schema.sql:329-330`) is false; `plan.ts` only reads it (`:108`) | Add `rebuildFactMonth(store, {locations, fromMonth})` (one `INSERT … SELECT … GROUP BY month, part_no, location_code` from `movements`, portable SQL) and call it after every publish. Every sales page reads `fact_month` |
| **P0** | `movements` has no source identity: no `external_id`/`doc_id`/`line_id`/`connector`, and no unique index. Re-loads are "purge the company and reinsert" (`amoudi.ts:319-341`) | `ALTER TABLE movements ADD COLUMN ext_ref TEXT` (doc + line), `ADD COLUMN import_id`, `UNIQUE (source, ext_ref)`, and upsert with `ON CONFLICT`. Same `ext_ref`/`source` columns on `parts`, `customers`, `suppliers`, `stock_lines(as_of)` |
| **P0** | Wisdom codes cannot be mapped to our stores and companies. `connector_mappings` maps *field names* only | Add `locations.erp_code` (or a `connector_value_maps(connector, kind, their_value, our_value)` table). A sale whose Wisdom branch/warehouse is unmapped goes to quarantine and is never attributed to a default store, unlike the ledger's `MAIN` fallback |
| P1 | No watermarks or cursors | `connector_cursors(connector, kind, cursor TEXT, overlap, updated_at)`. Each run reads `> cursor - overlap`, then advances only on a successful publish |
| P1 | Staging and quarantine are not used. `unmatched_items` only holds part codes | Write every pulled row to `staged_rows` (run_id, external_id, period, payload). Validate, then publish or quarantine with a reason (extend `staged_rows` with `state`, `reason`). Show a "Quarantine" tab in the Data Centre. Enforce the reconcile guard (`general.syncRemoveWarnPct`) in code, not only in prose |
| P1 | No run executor or scheduler | Add `POST connectors/run` (manual) plus a Vercel cron route, or an on-prem agent POSTing batches to an API-key-authenticated `POST ingest/batch` (Wisdom is on their LAN, so a push from an agent is the realistic shape). Record `connector_runs` start/finish/rows/outcome. Update `jobs` |
| P1 | Connector identity mismatch: `capabilitiesFor` keys on `"wisdom-crm"` with CRM kinds (`connectors.ts:22-23,83-86`), but the seeded row is `erp` = "Wisdom 9" (`seed/generate.ts:724`). Wisdom is the ERP | One `wisdom` (or `erp`) connector with ERP kinds. Drop `wisdom-crm` |
| P1 | Freshness: `today/freshness` takes "ERP as of" from `MAX(date)` of stock/movements (`analytics.ts:40-60`). Nothing shows last successful sync, per store | Read `connector_runs` (last ok run, last error) and per-store `feeds`/cursor. Show "Wisdom synced 10:40 · RDS-BR last sale 2 days ago" in `FreshnessStrip` and on the sales-by-store table |
| P1 | Undo of a publish is not real (D4) | Tag every published row with `import_id`/`run_id`. Undo deletes by that id, then rebuilds `fact_month` |
| P2 | `imports` has no company/location column | Add `company_code` so the Data Centre history can be scoped |

---

## Suggested order of work
1. Kill the auto-preload and demo exposure: B1, B2, B3, B4, B5, B6, B7. Fence the generator (B8).
2. `server/structure.ts` + `ensureStructure` + `scripts/bootstrap-admin.ts`. Remove SBK (C), including the DB clean-up.
3. `server/wipe.ts` + route + CLI + guard test. Run the wipe on local and Neon. Then bootstrap the owner.
4. Rename counter/trade → main/branch. Add `sales/by-store` + UI + `?location=` scope. Fix `locations/import`.
5. Wisdom: `erp_code`, `movements.ext_ref` + unique, `rebuildFactMonth`, a staging publisher, cursors, run records, freshness.
6. Tests on a throwaway fixture DB.
