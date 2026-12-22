# Reliability, graceful failure, /admin console, security: audit
Repo: /home/user/Al-Amoudi (Next 16.5.0, React 19.3). Read-only audit, 2026-12-15.
Verification: `npm run typecheck` passes with no errors. `npm test` gives 143 tests: 142 pass, 1 skipped (the PG parity test needs PF_TEST_PG_URL). NOTE: tests run against the shared local demo DB `.local/demo/company.db`, not a scratch file.
`npm run build` was NOT run. Reading the scripts: build = check-contrast, then `scripts/preload.ts`, then `next build`. preload migrates the schema, syncs roles, loads seed/amoudi and seeds demo staff (when PF_DEMO_PASSWORD is set) into DATABASE_URL. Every Vercel build, previews included, writes to whatever DB that env points at, and it "never fails the build", so a deploy can ship on an un-migrated schema.

Severity: P0 = can take the app down or leak data. P1 = real failure or security gap. P2 = hardening.

---------------------------------------------------------------------------
## 1. Error-handling path, end to end

### What a module throw becomes (server/gateway.ts)
- `HttpError` (via `bad()` / `u.need`): returns `{error: message}` with e.status (gateway.ts:86-96). Writes are audited with outcome refused/failed. OK.
- Anything else: inserts a row into `errors` (at, route, message, status=500) and returns the generic "Something went wrong at our end" (gateway.ts:97-103). Stack and internal message are not sent to the client. Good.
- **P1 – no stack, user, request id or query in the error log.** The `errors` table (schema.sql:822) has only at/route/message/status, so nobody can tell who hit the 500 or with what input. Fix: add user_id, company, query JSON, a truncated body summary (reuse summariseBody), the stack (first 4 KB), request_id and digest. Return `requestId` in the 500 body so the user can quote it.
- **P1 – production logs nothing.** `console.error` is skipped when NODE_ENV=production (gateway.ts:102). When the DB is the thing failing, the errors INSERT also fails and is swallowed (`.catch(() => {})`). The error is then lost entirely: not in the DB and not in the Vercel logs. Fix: always `console.error` a structured JSON line ({requestId, route, userId, message, stack}). Also add `instrumentation.ts` with `onRequestError` (documented in node_modules/next/dist/docs/app/api-reference/file-conventions/instrumentation.md) so server-component and layout errors are captured too.
- **P0 – a failed cold start poisons the instance.** `getCtx()` caches the promise (ctx.ts:161-163), and `openStore` caches likewise (db.ts:400-405). If `buildCtx()` rejects (Neon blip, a migrate error, a timeout during migrate), `ctxPromise` keeps the rejected promise, so every later request on that instance fails until the instance is recycled. Fluid instances live a long time. Fix: `ctxPromise = buildCtx().catch(e => { ctxPromise = null; resetStoreCache(); throw e; })`, plus backoff.
- **P1 – getCtx() is outside the try/catch.** gateway.ts:47 and route.ts:74 (`currentUser` → `sessionFromToken`) run before any try. If the DB is down, the route handler throws and Next returns its default 500 (HTML, not JSON). Nothing is logged to `errors`. The client falls back to its generic text, which is acceptable, but there is no 503 and no Retry-After. Fix: wrap `run()` in route.ts in try/catch and map DB-connect failures to 503 `{error:"The database is not answering. Try again in a minute.", code:"db_unavailable"}` with Retry-After.
- **P1 – audit failure turns a committed write into a 500.** On the success path `await audit(...)` (gateway.ts:76) runs after the handler committed. If it throws, the user sees "Something went wrong", retries, and duplicates the write. The idempotency INSERT has the same problem (audit.ts:72). Fix: catch-and-log audit failures on the success path, or write the audit row inside the handler's transaction.
- **P2 – internal messages reach users and the model.** assistant.ts:301 and :352 return raw `e.message` (which can carry SQL or driver text) to the model and transcript. admin.ts:142/149 show raw DB errors (acceptable for an admin page). Any `bad(msg, 500)` message is shown verbatim.

### Timeouts and DB failure (Neon down)
- **P1 – no DB query, connect or statement timeout.** db.ts:166 builds `new Pool({max:2, idleTimeoutMillis})` with no `connectionTimeoutMillis`. On Vercel `poolQueryViaFetch=true` (db.ts:157), and fetch has no timeout. Every query can hang until `maxDuration=60` (route.ts:16) kills the function. Vercel then returns a 504 HTML page, the client shows a generic error, and nothing is logged. Fix: connectionTimeoutMillis about 5 s; `SET statement_timeout` (or an `options` param) about 20 s; an AbortSignal-wrapped fetch for the HTTP driver. Classify ECONNREFUSED/timeout as 503.
- **P1 – cold start does too much work inside a user request.** Every cold start runs about 203 schema statements serially (ctx.ts:106 → migrate) and possibly `preloadAmoudi` (ctx.ts:154). That means XLS parsing plus tens of thousands of inserts when the build step could not reach the DB. Fix: add a `schema_version` table and skip migrate when the version matches. Never preload from a request path; do it from the console or a job only.
- **P2 – AI timeout is longer than the function limit.** The AI call timeout is 90 s (ai.ts:174) but the function maxDuration is 60 s, so the function dies before the AI error path runs (no ai_runs row, no message). Set the AI timeout to 45 s or raise maxDuration for assistant routes.
- **P2 – Vercel's body limit is below the app's.** MAX_BODY is 20 MB (route.ts:18) but Vercel functions accept about 4.5 MB. Bigger uploads get a non-JSON 413 from the platform. The message happens to fit, but the real limit is undocumented.

### Client (lib/sx/api.ts, hooks.ts, states.tsx)
- Status mapping is good (api.ts:81-98): 401 signin, 403 forbidden, 429 busy, 5xx server, non-JSON bodies fall back to plain text, offline is detected.
- **P1 – no session-expiry handling.** No code acts on `code === "signin"`. When a session expires mid-day, every panel shows "Please sign in again" but the user is never redirected to /login?next=... Fix: in `toError`, on 401 for non-auth routes, dispatch a single global event that `clearSxCache()`s and `location.assign('/login?next='+path)`.
- **P1 – no client timeout or retry policy.** `sxGet`/`sxSend` have no AbortSignal.timeout. GETs are not retried on 502/503/504 or network blips. ErrorState auto-retries every 30 s only where a page renders it. Fix: about 25 s timeout; 2 retries with jitter for GET on 0/502/503/504; never auto-retry writes unless an idempotency key is reused.
- **P1 – idempotency keys are cosmetic.** `idempotencyKey: true` mints a new UUID on every `sxSend` call (api.ts:138-156), and all 26 call sites pass `true` (none pass a stable key). A user's second tap or a retry carries a different key, so nothing is deduped server-side. Fix: create the key once per form or dialog (useRef) and reuse it on retry. Hold the button busy until the request settles (most buttons already do).
- **P2 – read errors are dropped on many pages.** Pages that destructure only `{data, loading}`: dashboard sales, opportunities, trends, supply-chain, compare, returns, map, help, security, plus CompanySwitcher, InsightStrip, Topbar and **app/admin/page.tsx** (Overview, Errors, Roles, Routes and Agent all show "Reading…" forever on failure).
- 429 is mapped, but nothing on the server ever returns 429.

### React error boundaries: none exist
`find app -name error.tsx -o -name global-error.tsx -o -name not-found.tsx -o -name loading.tsx` returns nothing, and there is no proxy.ts or middleware.ts. Missing (P1):
- `app/global-error.tsx`. The root layout calls `getBranding()`. That has a fallback, but any throw in the root layout shows the bare Next 500.
- `app/error.tsx`, `app/dashboard/error.tsx` (the dashboard layout's `currentSession()` throws when the DB is down) and `app/admin/error.tsx`. Use the Next 16.2+ `retry` prop described in docs/app/api-reference/file-conventions/error.md, and show `error.digest` as a reference.
- `app/not-found.tsx` and `app/dashboard/not-found.tsx` (branded 404).
- `app/dashboard/loading.tsx` and `app/admin/loading.tsx`. The layouts are dynamic and await the DB, so navigation shows no feedback.

---------------------------------------------------------------------------
## 2. Input validation (sampled 26 write routes)
The shared helpers are weak. `u.str` has no length cap. `u.int` accepts 1e300, which overflows Postgres BIGINT and causes a 500 (util.ts:243-251). `u.page` offset is unbounded. There is no schema validation layer: bodies are cast with `as {...}`, and arrays are used without `Array.isArray` (only 5 such checks in all modules).

Bad, can 500 or corrupt data:
| Route | file:line | Problem | Sev |
|---|---|---|---|
| POST prices | pricing.ts:133-149 | `Number(b.value)` unchecked. NaN or negative stored (PG accepts 'NaN' for double). Part existence not checked. History is written even when 0 rows were updated. No tx. | P1 |
| PUT prices/deductions | pricing.ts:151-161 | Percentages unvalidated (strings, objects, >100, negative). An object param gives a 500. | P1 |
| PUT settings | config.ts:37-63 | Values not validated against the setting's type, options or range. `security.passwordLength="abc"` makes `len < NaN` false, so any password is accepted. `security.lockoutAttempts="abc"` disables lockout. Objects are stored as "[object Object]". Multi-key save is not in a tx. | P1 |
| POST transfers | transfer.ts:200-225 | `b.lines` not an array gives a TypeError and a 500. qty Infinity passes `>0`. Source location `from` not scope-checked. partNo not verified. Ref = last+1 races; the UNIQUE ref turns the loser into a 500. | P1 |
| PUT transfers | transfer.ts:228-247 | receivedQty unvalidated and unclamped (negative or NaN). Stage and lines are separate statements, no tx. Non-array lines give a 500. | P1 |
| POST shipments | shipments.ts:158-183 | supplier optional; `lines` a string iterates characters, giving a NOT NULL 500. qty/unitCost not numeric-checked. Destination not scope-checked. Ref race (PO-n). | P1 |
| PUT shipments (field edit) | shipments.ts:236-255 | `stage` accepts any string. `destination` can be moved outside the editor's scope. Values can be objects (500). freightCost not numeric. | P1 |
| POST reorder/approve | reorder.ts:351-400 | qty unvalidated (negative or NaN). Not transactional. UNIQUE(kind,ref) on approvals (schema.sql:501) means a part at a location can be approved once ever; the next cycle is refused forever (functional bug). | P1 |
| POST reorder/fill-to-target | reorder.ts:261-289 | targetCoverDays unvalidated (string gives NaN). Up to 5,000 single upserts with no tx, which can exceed 60 s on Neon and leave a partial result. | P1 |
| PUT returns/cores | returns.ts:135-155 | Not idempotent, not transactional. A double tap books returns twice. | P1 |
| POST rbac/people | rbac.ts:280-331 | User INSERT and user_scope INSERTs are not in one tx. A failure in between leaves a user with NO scope rows, which means unlimited scope. | P1 |
| POST people/login | people.ts:614-648 | Same non-tx user plus scope. A null company_code fails after the user exists. | P2 |
| PUT rbac/roles | rbac.ts:428-470 | `b.permissions` not an array gives a 500. | P2 |
| POST data/import | datacentre.ts:246+ | rows unbounded. N+1 `partByNo`/`locationByCode` per row, which times out on large files. | P1 |
| POST data/unmatched | datacentre.ts:90-117 | `ids` unbounded, not validated, not scope-checked. | P2 |
| POST locations/import | locations.ts:192-215 | No tx. kind, currency and openedOn unvalidated. Row count unbounded. | P2 |
| POST tasks | tasks.ts:111-147 | assignee id unvalidated (nonexistent user, or a user outside scope). priority and dueOn unvalidated. Dedupe check-then-insert races into the UNIQUE index (500). | P2 |
| POST budgets | budgets.ts:180-196 | Month format unchecked. units/value unchecked (objects give a 500, NaN is stored). | P2 |
| POST hr/leave/request | hr.ts:505-547 | from/to not checked as dates, so `days` is NaN. | P2 |
| POST hr/person/save | hr.ts:550-611 | New locationCode and managerCode not checked against HR's company scope. | P2 |
| POST lost-sales | lostsales.ts:308-339 | `date` not validated (any string; month = slice). | P2 |
| PUT connectors/one | connectors.ts:170-195 | A non-string `secret` gives a 500. `writeReference` is required but never stored (the message says it is kept). | P2 |
| POST auth/sign-in | account.ts:52-116 | A user with a NULL password_salt or hash makes scrypt throw, giving a 500. Password length is uncapped. | P2 |
OK, validated well: POST hr/attendance/mark (date regex, enum, scope); POST people/me/clock (lat/lng range); PUT reorder/draft; POST keys/create; POST keys/revoke; POST settings/reset; POST auth/set-password; POST auth/forgot.

Recommendation: add a tiny dependency-free validator in server/util.ts (`u.body(req, {field: u.v.int({min,max}), ...})`) that throws a 400 with a field name. Cap strings (default 500, notes 4,000). Require `Array.isArray` plus a max length on every array. Bound ints to ±2^31 and offsets to 100k.

---------------------------------------------------------------------------
## 3. Concurrency and idempotency
- Gateway idempotency (audit.ts:58-79). The key is global: not scoped to user or route. A key reused on another route returns the first route's response. The flow is check-then-run-then-insert with no reservation, so two concurrent identical requests both execute. The table is never pruned. Fix: key = hash(userId|route|key). INSERT a 'pending' row first (ON CONFLICT means in progress: return 409 or wait). Prune after 24 h.
- With the client minting a fresh key per call (§1), idempotency does nothing in practice.
- Idempotent-listed routes: account/two-step, admin/self-check, assistant/ask, budgets, settings/reset, crm/activity, crm/correct, data/import, data/unmatched, fill-rate/target, hr ×4, kpi ×3, lost-sales, msl/rules, people ×6, keys/create, prices, rbac/people, rbac/roles, reorder/approve, shipments, skus/list, skus/lost-sales, tasks ×3, transfers.
- NOT idempotent but should be: POST people/me/clock (double check-in; check-then-insert with no unique constraint), PUT returns/cores, POST data/upload (apply=1), POST locations/one, POST locations/import, POST quality/acknowledge, POST skus/list/add, POST parts/classes/apply, POST reorder/fill-to-target, POST budgets/suggest, POST kpi/assign is listed but DELETE kpi/assign is not. admin/self-check SHOULD NOT be idempotent: a cached health result is wrong.
- Reference generation races: transfers (TR-n), shipments (PO-n) and leave refs read MAX then +1. Use a sequence or RETURNING id, or retry on a unique violation.
- Transactions present: transfers POST, shipments POST/receive/undo, set-password, account/password, two-step confirm, rbac scope replace, loadLedger, loadSalesReport, writeKpi. Missing: prices, reorder/approve, fill-to-target, returns/cores, rbac/people create, people/login, PUT transfers, PUT settings (multi-key), locations/import, tasks POST (task plus event plus notification).
- The plan lock is in-process only (`let running`, plan.ts:17), so several Vercel instances can run the plan at once. `markDirty()` uses setTimeout(20 s) (ctx.ts:118), which never fires on serverless after the response. POST reorder/replan returns "plan ran" even when it was skipped because a run was already going. Fix: a DB lock row (`plan_runs` with state='running' and a lease) and an explicit trigger.
- The SQLite tx `depth` is module-global (db.ts:285-296), so concurrent requests nest into each other's transaction (local dev only, P2).

---------------------------------------------------------------------------
## 4. Auth and security
- Password hashing: scrypt with a 16-byte salt and timingSafeEqual (session.ts:8-17). OK, but uses default cost N=16384. Consider N=2^17 with a stored params version. (P2)
- Session tokens: 32 random bytes; only the sha256 is stored. Good.
- Cookie (route.ts:116-126): httpOnly, SameSite=Lax, Secure in production, path=/. maxAge is fixed at 12 h while the server uses `security.sessionHours`, so they drift (P2). No idle timeout. `last_used_at` is written on EVERY request (a DB write per read, session.ts:77; P2).
- **P1 – sign-out does not end the session server-side.** auth/sign-out, account/password, account/sign-out-device and account/me read `req.headers["x-pf-session"]` (account.ts:181,190,220,271). route.ts strips the cookie (line 72) and never sets x-pf-session (only standalone.ts does). So: sign-out leaves the session row valid for 12 h (only the cookie is cleared). A password change also deletes the CURRENT session (signing the user out, contrary to the message). "Sign out everywhere else" includes this device. The "current device" flag never shows. Fix: in route.ts set `headers["x-pf-session"] = cookie token` after the auth lookup (and never accept a client-supplied value: delete it first).
- **P1 – the service worker caches every /api/data GET.** public/sw.js:25-37 stores every response in CacheStorage, ignoring `cache-control: no-store`, and sign-out does not clear it (Topbar.tsx:144-148 clears only the in-memory cache). On shared shop PCs, the previous user's costs, HR data and customer credit stay on disk and are served offline to the next person. Fix: do not cache /api/data (or only an allowlist of non-sensitive routes); `caches.delete('pc-data-v1')` on sign-out; vary the cache key by user.
- CSRF: no Origin or Referer check. SameSite=Lax blocks cross-site POSTs, but the production host alamoudi.sm-stratagem.si shares its registrable domain with other sm-stratagem.si apps, so the same site can forge requests. Body-less routes (POST admin/self-check, DELETE platform/errors, POST reorder/replan) accept text/plain or form posts. Fix: for non-GET cookie-authenticated requests, require `Origin` to equal the host (or `Sec-Fetch-Site: same-origin`), and require content-type application/json or octet-stream. (P1)
- **P1 – login brute force.**
  - Lockout is per account only (account.ts:59-85). There is no IP or global throttle, so password spraying across accounts is unlimited.
  - Anyone can lock out any account (DoS).
  - The two-step code check (account.ts:91-104) does NOT count failures: once the password is known, the 10^6 TOTP space (×3 windows) and recovery codes can be brute-forced without limit.
  - TOTP codes can be replayed within the window.
  - `failed_attempts` read-then-write races.
  Fix: count two-step failures into failed_attempts; add an IP+email sliding-window limiter table (`auth_throttle`) returning 429; store last_totp_step to block replay.
- User enumeration (P2): a locked account answers 403 with a different message, while an unknown email answers 401. An unknown email skips scrypt (timing oracle). Fix: one message, plus a dummy scrypt.
- Password reset: no email. /forgot notifies admins (per-user 15-min throttle, non-enumerating). Admins mint one-time links: sha256-stored, 1 day (reset) or 7 days (invite), single-use, which invalidates other links and kills sessions (account.ts:119-142, rbac.ts:136-143). Good. P2: the token sits in the URL query; call `history.replaceState` after reading it on /set-password. Min length comes from a setting that may be NaN (see PUT settings).
- Role and scope enforcement: generally careful (rbac judge/actorReach, `u.locationScope` intersects, ?company only narrows).
  - **P0 – GET data/export leaks cost and ignores scope.** datacentre.ts:230-242 runs `SELECT * FROM ${dataset}` (whitelisted table names) with only `u.need("export")`. There is NO location, company or customer scope, so a branch-scoped user exports the whole group's movements, customers, stock_lines and shipments. Cost redaction keys on camelCase names (util.ts:14-20) but SELECT * returns snake_case: `movements.cost_value`, `fact_month.cost_value` and `shipment_lines.unit_cost` reach roles without cost.view. The `hr` role holds `export` but not cost.view or sales.view (constants.ts:350), so HR can download the full sales ledger with cost, plus customer credit. Fix: scope every dataset, map columns to the camelCase API names before redact (or add snake_case names to COST_FIELDS), and require the dataset's view permission (sales.view, stock.view, crm).
  - P2: admin/ai-run and ai-usage are gated by audit.view and show every person's questions and answers (which may contain out-of-scope data).
  - P2: assistant writeRoute (assistant.ts:330-352) calls handlers directly, so the created task is not audited under its own action (the comment claims the gateway audits it).
- API keys and MCP: keys are sha256-hashed, prefixed, revocable and expirable. Read keys are GET-only (route.ts:78-83). MCP is GET-only through `handle`, so scope and redaction apply. Gaps (P2):
  - A FULL key can call keys/create (keys mint keys), PUT settings, rbac/* and account/*. Deny those route prefixes to key sessions.
  - No rate limit on /api/mcp or the bearer routes.
  - `sessionFromApiKey` does not re-check `users.ai_app_access` (it relies on revocation when access is switched off).
  - MCP has no maxDuration.
- Secrets at rest (server/crypto.ts): AES-256-GCM with a random IV and auth tag. Good. P1: with no PF_SECRET_KEY it silently uses a per-process random key (crypto.ts:9-14), so on serverless each instance has a different key and secrets saved on one instance cannot be read on another, even before a restart. In production: refuse to save a secret (or fail boot) when the key is missing. The scrypt KDF on a static salt is fine. There is no key rotation or versioning beyond the "v1" prefix.
- Security headers (next.config.ts): nosniff, Referrer-Policy same-origin, XFO DENY and Permissions-Policy are present. Missing (P2): Content-Security-Policy (at least `default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'`), Strict-Transport-Security (Vercel adds one on its domains; set it explicitly for the custom domain), Cross-Origin-Opener-Policy: same-origin.
- Demo accounts in production (P1): the build seeds demo staff with the shared PF_DEMO_PASSWORD whenever that env is set (scripts/preload.ts:39-43). `GET branding` (unauthenticated) returns the demo password if the company name starts with "DEMO" (config.ts:125). Make sure PF_DEMO_PASSWORD is unset in Production and PF_DEMO_OPEN is never 1 there. Show a red banner on /admin if they are.
- Tests mutate the developer's local DB (.local/demo/company.db). Point the tests at a temp file (PF_DB_FILE=mktemp) (P2).

---------------------------------------------------------------------------
## 5. /admin maintenance console

### Today
- app/admin/layout.tsx: server-side `currentSession()`, then redirect to /login?next=/admin, and a redirect to /dashboard without `platform.admin`. `platform.admin` is held only by the `developer` role (constants.ts:326; owner = all except platform.admin).
- app/admin/page.tsx tabs:
  - Overview: GET platform/overview. Engine info, secret presence, AI config, errors 24 h/7 d, recent and worst errors, table counts, users by role.
  - Errors: GET admin/errors (audit.view) and DELETE platform/errors (platform.admin). No confirmation dialog.
  - Settings: GET/PUT settings (settings.manage).
  - Roles: GET platform/roles (shows drift from code).
  - Routes: GET platform/routes.
  - AI agent: keys/list, keys/create, keys/revoke, agent/manifest.
- app/dashboard/admin ("System status"): GET admin/status (audit.view), which lists jobs from JOB_DEFS. **No scheduler exists:** no vercel.json crons, no CRON route, no setInterval; only kpi.snapshot and selfcheck ever write `jobs` rows. So accounts.cleanup, errors.retention, audit.prune, uploads.cleanup, plan.rerun, email.queue and backup.check never run, and sessions, idempotency and errors grow without bound (P1). Also: admin/errors, admin/uploads, admin/ai-usage and POST admin/self-check (DB read and write probe, plan age, stock freshness).
- Weaknesses:
  - The console cannot work when it is most needed. The layout's `currentSession()` hits the DB with no error.tsx; Overview hangs on "Reading…" when the API fails.
  - There is no DB-free health endpoint.
  - The console has no audit view of its own actions.

### Exists vs missing
| Capability | Status |
|---|---|
| Health check: DB reachable, latency | Partial (self-check: read and write only, no latency or pool stats; under audit.view, not platform.admin). Missing: an unauthenticated `GET /api/health` (liveness, no DB) and an authenticated `/api/health?deep=1` (DB ping latency, migrate version, last plan, job lag) for uptime monitors. |
| Schema version and migrations | Missing (no schema_version table; migrate runs every cold start). Add a version table, pending-statement count and a "Run migrations now" button. |
| Maintenance mode | Missing. Add `platform.maintenance` (setting or row with message and until). A `proxy.ts` (Next 16 rename of middleware; docs/app/api-reference/file-conventions/proxy.md) or the dashboard layout rewrites non-platform.admin users to /maintenance, and the gateway returns 503 plus Retry-After for writes (reads optional). Proxy cannot share DB globals, so cache the flag in a signed cookie or a cheap edge-config or env read; or enforce in the gateway and dashboard layout. |
| Wipe business data with typed confirmation | Missing (only scripts/push-neon --reset). Add POST platform/wipe {scope: company or all, confirm: "WIPE <company>"}, platform.admin only, plus a fresh 2FA code or password re-entry, a pre-wipe export, one transaction, audited. |
| Re-run jobs and plan | Partial: POST reorder/replan (replenishment.view, not console). Missing: a job runner (`POST platform/jobs/run {key}`) wired to real implementations, plus a Vercel cron route `/api/cron/[job]` protected by CRON_SECRET. Show lag against `every`. |
| Clear error log | Exists (DELETE platform/errors, supports ?before). Add confirmation and "clear older than N days". |
| View recent errors | Exists (20 on overview, 200 over 72 h on Errors). Add filters (route, status, user), stack detail, request id search, and an "errors by hour" sparkline. |
| Sessions list and revoke-all | Missing in the console (counts only). Per-user sign-out exists in rbac. Add GET platform/sessions (user, device, created, last used, ip) plus POST platform/sessions/revoke {userId | all}, keeping the caller's own session. |
| Backup and export | Missing (backups "off in the demo"; backup.check job never runs). Rely on Neon PITR, show the branch and restore point. Add a streamed JSON or CSV export of all tables (platform.admin), and a "create Neon branch" runbook link. |
| User unlock and reset | Exists in Team & access (PUT rbac/people action unlock, reset-link, reset-two-step, sign-out-everywhere, switch-off). Not surfaced in /admin; add a locked-accounts list (locked_until > now) with one-click unlock. |
| Data import status | Partial: GET admin/uploads (imports table) on System status; preload state flag `_preload.amoudi` not shown. Add it, with a retry. |
| Audit of console actions | Platform writes are audited via action "platform". Add a filtered audit view in the console. |
| Env and secret sanity | Exists (presence only). Add warnings: PF_DEMO_PASSWORD or PF_DEMO_OPEN set in production, crypto key missing, DATABASE_URL points at a non-prod branch. |
Guards: every platform/* route calls `u.need(req,"platform.admin")` except platform/routes (platform.admin or agent.connect). The admin/* routes use audit.view (managers can read raw 500 messages; P2: move admin/errors to platform.admin or scrub the messages). Destructive console actions should additionally require re-authentication (password or TOTP within 5 min) and an Origin check.

---------------------------------------------------------------------------
## 6. Priority fix list (suggested order)
1. P0: reset `ctxPromise`/`cached` on failure; try/catch plus 503 in route.ts; DB timeouts.
2. P0: scope and redact GET data/export.
3. P1: error boundaries (global-error, app/dashboard/admin error.tsx, not-found, loading); instrumentation.ts onRequestError; structured console.error in prod; enrich the errors table with a request id.
4. P1: set x-pf-session from the cookie in route.ts (sign-out, password change, devices).
5. P1: service worker: stop caching /api/data or clear it on sign-out.
6. P1: login throttling plus two-step failure counting; Origin check for cookie writes.
7. P1: typed validation for PUT settings plus a body validator; wrap the multi-statement writes listed in §3 in tx; stable idempotency keys; user-scoped idempotency with reservation.
8. P1: a real scheduler (Vercel cron, CRON_SECRET) for JOB_DEFS; a DB-level plan lock.
9. P1: a global 401 redirect plus GET retry and timeout in api.ts.
10. /admin: health endpoint, maintenance mode, sessions, jobs runner, wipe with typed confirmation, schema version.
