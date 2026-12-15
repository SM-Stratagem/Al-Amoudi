# HR / People / Wi-Fi check-in audit (read-only)

Repo: /home/user/Al-Amoudi · date 2026-12-15 · auditor: sub-agent (read-only, no repo edits)

Method: read every file in scope; ran `npm test` (143 tests: 142 pass, 1 skip = the Postgres type test); ran
pure-function probes and handler-level probes through `server/gateway.ts handle()` against a **copy** of the
local SQLite DB and against a brand-new DB file (both in the scratchpad, via `PF_DB_FILE=`). Probe scripts:
`(scratch)/probe.ts`, `dyn.ts`, `empty.ts`. The repo tree is unchanged
(`git status` clean).

Severity: **P0** = check-in or HR record keeping is broken/forgeable in normal use · **P1** = a real failure
point, wrong figure, or missing record in a common case · **P2** = hardening / edge case / UX.

---

## 0. The ten things to fix first

| # | Sev | Finding | Where |
|---|-----|---------|-------|
| 1 | P0 | IPv6 effectively unsupported: exact-string match only, no prefixes, no canonicalisation. Phones use rotating privacy IPv6 addresses, so a registered IPv6 address matches only the device that registered it, for about a day. | server/people.ts:82-100 |
| 2 | P0 | GPS fallback trusts client-supplied `lat/lng/accuracy`. Under the **default** rule `network_or_gps`, anyone can check in from home by POSTing the shop's coordinates (fake-GPS app, devtools, curl with their session). Leaving out `accuracy` counts as "precise". | server/modules/people.ts:97-108, 216-221 |
| 3 | P0 | There is no route to create an employee. Employees come only from the seed or the Al Amoudi sales-report import (ALA salesmen only). On an empty DB nobody from RDS/MZY/MRS, and no storeman, driver or manager, can be put on file. So nobody can get a sign-in, check in, book leave, or be marked. | server/modules/hr.ts (no create), server/amoudi.ts:394-423 |
| 4 | P1 | A double tap or two tabs on Check in can record two `in` events (race reproduced: both requests 200, two rows, the same `at`). The route is not in `idem`, the page sends no Idempotency-Key, and there is no DB guard. | server/modules/people.ts:213-248, 652-655; app/dashboard/me/page.tsx:108 |
| 5 | P1 | Overnight / after-midnight check-out is impossible. The day bucket is today's Dubai date, so an `out` after 00:00 finds no `in`, returns 409, and the shift stays open forever with hours null. Matters in Ramadan, when shops trade past midnight. | server/modules/people.ts:224-229; server/people.ts:132-149 |
| 6 | P1 | Leave approval charges every kind (sick, unpaid, emergency) against the **annual** balance. Two concurrent approvals deduct twice (reproduced: a 3-day sick leave moved `leave_days_taken` from 26 to 32). | server/modules/hr.ts:633-648 |
| 7 | P1 | Refusing leave from the HR Overview **always** fails: the dialog sends no reason, the server requires one and returns 400, the page has no catch, and nothing is shown. Marking attendance on the HR register also has no catch. | app/dashboard/hr/page.tsx:93-101, 204-213 |
| 8 | P1 | Setting an employee to "left" leaves their sign-in active. `me()` never checks employee status, so a leaver can still open My workplace, check in and book leave. | server/modules/hr.ts:586-591; server/modules/people.ts:43-53 |
| 9 | P1 | `POST hr/leave/request` does not validate dates. Garbage gives a 500 (NOT NULL `days`). `2026-02-30` stores a 0-day leave. There is no overlap check and no notification. The ref has no random part, so two requests in one ms hit the UNIQUE constraint and 500. | server/modules/hr.ts:505-546 |
| 10 | P1 | The HR attendance register can only change rows that already exist (GET reads `attendance` only). On a fresh day or empty DB, HR cannot mark anyone absent, sick or off. | server/modules/hr.ts:187-212; app/dashboard/hr/page.tsx:196-280 |

---

## 1. Wi-Fi check-in correctness

### 1.1 Which IP header is trusted: `clientIp()` server/people.ts:68-72
```ts
const raw = headers["x-real-ip"] || (headers["x-forwarded-for"] ?? "").split(",")[0] || "";
```
- **On Vercel** the edge sets `x-real-ip` and overwrites `x-forwarded-for` and `x-vercel-forwarded-for`
  with the connecting client's address. A browser cannot spoof them there. Prefer
  `x-vercel-forwarded-for`, then `x-real-ip`, when `process.env.VERCEL` is set. Never take the
  left-most XFF entry from a request that did not come through a trusted proxy.
- **Off Vercel** (`npm run dev`, `next start` on a VM, any proxy in front of Vercel) all three headers
  are whatever the client sends. I reproduced a check-out passing as "network" using only a forged
  `x-forwarded-for: 203.0.113.9` (dyn.ts). The left-most XFF value is the client-controlled one.
  - Fix (P1): `clientIp()` honours forwarded headers only under an explicit `PF_TRUST_PROXY=vercel|cloudflare|none`,
    and uses `cf-connecting-ip` only for `cloudflare`. Without trust, use no IP, so Wi-Fi verification
    is off and says so in the UI.
- **Cloudflare in front of the custom domain** (alamoudi.sm-stratagem.si; I could not resolve its DNS
  from here). If it is orange-clouded, Vercel sees Cloudflare egress IPs, so every staff member looks
  like they share one address, or a few. That either matches everyone or no one. Verify by opening
  /dashboard/people/networks on a phone on 4G and on the shop Wi-Fi: "Internet address" must differ
  and must equal what a "what is my IP" site shows.
- The audit log takes its IP in the other order (XFF first): server/audit.ts:19-20. Use the same
  `clientIp()` (P2).
- The standalone engine binds 127.0.0.1 and passes raw headers through (server/standalone.ts:45-46).
  That is fine for dev, but it is spoofable.

### 1.2 IPv6 (P0)
Code paths: `validAddress` (people.ts:83-90), `ipMatches` (93-100).
- A CIDR is accepted only for IPv4: `2001:db8:aa00::/56` returns 400.
- Any IPv6-looking string matches only exactly, after lowercasing. `2001:0db8::0001` ≠ `2001:db8::1`.
  An IPv4-mapped address stored as `::ffff:94.200.1.2` never matches.
- The validator is a character-class test: `":"`, `":::::"` and `"abc:def"` are all accepted. I
  registered `":"` successfully. Link-local `fe80::1`, ULA `fd00::/8` and `::1` are accepted too.
- In practice: Etisalat (e&) and du both hand out native IPv6 on fixed lines (Etisalat delegates a
  /56 to home and business routers). Android and iOS use temporary privacy addresses, rotated about
  every 24 h and different on every phone. Every phone on the shop Wi-Fi shares the **/64** (often
  the /56), never the full address. So "Use this device's network" over IPv6 registers one
  phone-and-day-specific address, and nobody else's check-in matches it.
- Happy Eyeballs: whether a given request arrives over v4 or v6 varies by device, so a shop needs
  **both** its v4 address and its v6 prefix registered. The page only ever sees one family per request.
  - Whether production currently gets IPv6 depends on whether the domain has AAAA records. Vercel's
    anycast A record has historically been IPv4-only; a Cloudflare proxy adds AAAA by default. Check
    with `dig AAAA alamoudi.sm-stratagem.si`. Even if it is IPv4-only today, the code must handle v6
    before anyone adds AAAA.
- **Fix:**
  1. Replace `v4()` with a parser for both families: `node:net` `isIP`, plus a 128-bit BigInt
     expansion for IPv6 that handles `::` compression and v4-mapped addresses.
  2. Store `family`, a canonical `network` and `prefix_len` on `location_networks`.
  3. When registering from the current device over IPv6, store the **/64** by default and offer /56.
  4. Validate prefix bounds: IPv4 /22-/32, IPv6 /32-/64 (or /128 exact).
  5. Reject private, CGNAT (`100.64.0.0/10`, accepted today), loopback, link-local, ULA, multicast
     and documentation ranges.
  6. Reject over-wide ranges: `5.0.0.0/8` is accepted today, roughly half of a national ISP's pool.
  7. Reject `1.2.3.4/24/1`, which is accepted today because of `split("/")`.

### 1.3 Dynamic ISP addresses and re-registration
- Today: HR (hr.manage or settings.manage only) must stand in the shop, open
  /dashboard/people/networks and press "Use this device's network". Old addresses are never retired.
  `last_matched_at` is shown but nothing warns when it is stale.
- Risks:
  - **(a)** After the ISP rotates, everyone is refused until HR physically visits.
  - **(b)** Stale addresses pile up and are later reassigned to someone else's home connection, so
    they become a false "at the store".
  - **(c)** If the HR device was on 4G or 5G and not the shop Wi-Fi, the registered address is a
    carrier CGNAT egress shared by thousands. Nothing detects this: the button is enabled whenever
    any IP is visible (networks/page.tsx:112).
- Recommended:
  1. Give each shop's line a **static IP** (Etisalat and du business add-on). This is the only fully
     reliable Wi-Fi signal.
  2. **"Replace with this device's network"** as a one-tap action on each shop card. It removes the
     shop's addresses that have not matched in N days, in the same transaction.
  3. Let the **branch or store manager** (a new `people.networks` permission, not full hr.manage)
     do it on site.
  4. **Learning suggestions:** when ≥2 GPS-verified or HR-corrected check-ins at shop X come from the
     same unknown address the same day, offer HR "register 94.x.x.x for X?".
  5. Mark a network "stale" when it has not matched for 7 days, and notify HR.
  6. Before saving a "this device" registration, show the address and its family and require
     "I am connected to <shop>'s Wi-Fi" to be ticked.
  7. Optional, the strongest proof: a counter tablet showing a rotating QR or 6-digit code that staff
     scan or enter. It does not depend on IP and cannot be faked from home.

### 1.4 What staff see when not matched: app/dashboard/me/page.tsx:105-160
- Before tapping: "Not on a store Wi-Fi. We will ask your phone where it is." This `here` flag comes
  from GET people/me, polled every 60 s. If the phone joins or leaves Wi-Fi in between, `go()` skips
  asking for GPS based on stale state (me/page.tsx:108).
- The server returns `shopsWithNetwork` and `shopsWithPosition` (people.ts:199-200), but the page
  never shows them. When no shop has a network or position registered (go-live, empty DB), every
  attempt fails with the generic "We could not tell that you are at the store…".
  - Show "Your shop has no Wi-Fi registered yet — HR has been told" and notify HR.
- If location permission is denied, `position()` resolves `null` silently (me/page.tsx:92-101), so
  the user is never told to enable location.
- The page should show the address the server sees, with a "Send to HR" action that creates a "please
  register this network" request.
- After a successful but duplicate tap, the second request returns 409 "already checked in", shown as
  a red error. It should be an idempotent 200.

### 1.5 GPS fallback maths: people.ts:97-111, server/people.ts:103-109
- Haversine is correct (R = 6 371 000 m). Nearest-shop selection is fine.
- **Trust (P0):** lat, lng and accuracy are all client claims. `accuracy === null` counts as precise
  (people.ts:106). Treat `verified_by='gps'` as lower trust:
  - (a) Default the rule to `network`, with GPS enabled per shop only where a shop has no fixed line.
  - (b) Or record GPS check-ins as `gps` **and flagged for review** (soft-verified).
  - (c) Require `accuracy` and reject `accuracy < 3` (fake-GPS apps often report 0 or 1 m) and
    `accuracy > 100`.
- The precision allowance `max(100, fence)` plus the fence lets someone up to about 2 × fence away
  pass (P2).
- **Shop position (P1):** POST people/position (people.ts:595-605) stores whatever the browser says,
  with no accuracy. A laptop's Wi-Fi geolocation can be off by hundreds of metres to kilometres, which
  breaks or loosens every GPS check-in at that shop.
  - Send `accuracy` and refuse > 50 m.
  - It also returns "Position saved" for a non-existent shop code (reproduced) and silently moves the
    shop on the map module. Check `changes === 1` and audit the old and new coordinates.

### 1.6 Check-in rule settings: server/settings-defaults.ts:219-235
- They are global. One shift start, grace and rule apply to all 4 companies and all 7 shops. There are
  no per-shop hours, no weekly day off and no rota, so "With a sign-in, not in" counts people on
  their day off (P2).
- No value validation on save (server/modules/config.ts:37-62, ctx.ts:67-82):
  - A rule of "foo" behaves like network_or_gps.
  - A geofence of "-5" disables GPS; "99999" makes all of the UAE "at the shop".
  - A shift start of "8am" silently becomes 08:00, and "25:99" becomes minute 1599.
  - Fix (P2): validate select options, numeric ranges and the `^([01]\d|2[0-3]):[0-5]\d$` pattern.
- PERMISSION_LABELS says hr.manage can "set check-in rules", but only `settings.manage` can save
  settings, and the HR role lacks it. Give HR the people.* keys or fix the label (P2).

### 1.7 Clock state machine
- **Double check-in / race (P1):** see top-10 #4. The second sequential tap gets 409, which is fine;
  concurrent taps both insert. Fix:
  - Put `POST people/me/clock` in `idem`, and have the page send `idempotencyKey: true`. The key alone
    is not enough, because `withIdempotency` is check-then-run (server/audit.ts:56-77) and two
    in-flight requests with one key both run.
  - Make the write atomic: `store.tx` with `SELECT … FOR UPDATE` on the employee row (Postgres) or
    `BEGIN IMMEDIATE` (SQLite). Alternatively, a conditional insert:
    `INSERT … SELECT … WHERE COALESCE((SELECT kind FROM clock_events WHERE employee_code=? ORDER BY at DESC LIMIT 1),'out') <> ?`.
  - Treat a same-kind tap within about 2 minutes as success (return the existing event).
- **Check-out without check-in:** refused with 409 (good). `dayFromClock` ignores a stray `out`
  (good).
- **Overnight (P1):**
  - Look up the last event across dates (for example within the last 18 h), not just today's.
  - File the `out` under the date of the open `in`.
  - Close or flag shifts left open (`stillIn` on a past date) so they do not stay open forever.
  - Fix `people/me` `clock.state`, which reads today's events only (people.ts:162-190): yesterday's
    open shift shows as "Not checked in yet".
- **Timezone:** `ctx.todayIso()` and `TZ` both come from `PF_TIMEZONE`, defaulting to Asia/Dubai, so
  they are consistent. `localMinutes` uses Intl in TZ (correct). The HR correction offset
  (people.ts:512-519) uses the toLocaleString round-trip trick. That is fine for Dubai (no DST) but
  wrong near DST edges for other zones (P2).
- `lateMinutes` deliberately counts from shift start once past grace (8:25 gives 25). It is
  documented, but say so in the UI.
- **settleDay overwrites manual marks (P2):** people.ts:116-129 always writes status 'present' with
  note 'From check-in'. A day HR marked sick, leave or absent silently turns present on a check-in or
  correction. Keep a manual status unless HR changes it, or at least keep the note and flag the
  conflict.

### 1.8 Audit trail of clock events and corrections
- `clock_events` is append-only per its schema comment. Self check-ins store ip, lat, lng, accuracy,
  distance and verified_by; corrections store `entered_by` and `reason`. Good.
- The gateway audit row for `people.me.clock` has `target = NULL` (no subject key in the body) and
  `detail` = the body (kind, lat, lng). That is acceptable because `user_id` is set; adding
  `employeeCode` would help filtering.
- **HR cannot void or reject an event (P1).** An accidental or forged check-in can only be
  "outweighed" by adding another event. Add `POST people/clock/void {id, reason}` that sets
  `voided_at`, `voided_by` and `void_reason` (never a delete) and excludes voided rows from
  `settleDay`.
- **Correction validation (P2):**
  - `time` matches `^\d{1,2}:\d{2}$`, so `23:99` was accepted and stored as 00:39 the **next** day
    under `date=2026-12-01` (reproduced). Validate 00-23 and 00-59, and assert that the computed `at`
    falls on `date`.
  - The date has no lower bound, which is acceptable because a reason is required.

### 1.9 Flagged check-ins workflow
- Flagged = `verified_by IS NULL` (only under rule `flag`). HR gets a bell notification
  (people.ts:251-257). The Check-ins page shows a "Flagged" pill and count
  (people/attendance/page.tsx:72).
- There is **no accept or reject** action (P1). A flagged check-in counts as present with full hours
  whether HR agrees or not, and there is no record of HR having reviewed it.
  - Add `review_status` (pending, accepted, rejected), `reviewed_by` and `reviewed_at` on
    clock_events.
  - Add "Accept" and "Reject (with reason)" buttons. A rejection voids the event and notifies the
    employee.
  - Include GPS-verified events in the review queue if 1.5(b) is adopted.

---

## 2. HR records

### 2.1 Employees CRUD: server/modules/hr.ts
- **Create: missing (P0).** There is no `POST hr/person/create` and no employee-file upload.
  `purgeDemoStaff` (amoudi.ts:347-359) relies on `source` to tell app-created staff from demo staff,
  so a create route must set `source='app'`.
- **Update `POST hr/person/save` (hr.ts:550-614):**
  - Permission-checked (hr.manage) and company-scoped. Audited by the gateway (body only, **no
    before-values**: P2, put the diff in the audit detail).
  - Validation gaps (reproduced, P2):
    - `leaveDaysYear: -5` is accepted.
    - `monthlyTarget: "x"` silently becomes NULL, wiping the target.
    - `visaExpiresOn: "2026-99-99"` matches the regex. It was rejected only because another field
      failed first; validate a real date.
    - Decimal targets are truncated by `u.int`.
    - A manager cycle (A→B→A) is accepted (reproduced). The manager is not checked to be in the same
      company or scope.
    - Status left→active does not clear `ended_on`.
  - **Status 'left' must** (P1):
    - deactivate the linked user(s) (`users.active=0`);
    - delete their sessions;
    - void pending leave and paper requests;
    - be refused by `me()`, which should also check `status <> 'left'`.
- **Delete:** none (acceptable: "left" is the soft delete).
- The HR edit form posts `role` from a fixed list (hr/page.tsx ROLES). The server only accepts
  salesman, storeman, driver, manager, admin or accounts. That is fine, but imported roles outside the
  list would block every save of that person.
- A location-scoped HR officer is widened to the **whole company** by `companyClause` (people.ts:56-64,
  hr.ts:18-27), while `rbac.checkEmployee` and `hrRecipients` use different semantics. Pick one (P2).

### 2.2 Leave
- **Employee booking, `POST people/me/leave` (people.ts:270-312).** Good:
  - kind whitelist, date regex, from ≤ to, no past annual leave, sick back-dating window, max 60 days;
  - overlap check against requested and approved leave;
  - reason required for non-annual; HR recipients notified; idempotent.

  Gaps:
  - Regex-only dates, so `2026-02-30` passes (V8 rolls it over). Validate a real calendar date.
  - Balance overrun is allowed, with a warning (by design).
  - The overlap check races (no tx). It is acceptable with the idempotency key.
- **HR booking on someone's behalf, `POST hr/leave/request` (hr.ts:505-546) (P1):**
  - No date format check: "zzz" gives a **500** (reproduced). Impossible dates give 0-day leave.
  - **No overlap check** (reproduced: an overlapping request was accepted).
  - No notification to the employee or other HR.
  - Ref `LV-${Date.now().toString(36)}` has no random part, so a collision in the same ms is a 500.
  - It can book leave for a status='left' employee.
- **Decide, `POST hr/leave/decide` (hr.ts:617-658):**
  - Guarded (`status !== 'requested'` gives 409). So approving an already rejected or cancelled
    request is refused, *sequentially*.
  - **Race:** read-then-update, no tx. Two approvals deduct twice (reproduced). An employee cancel
    racing an HR approve can leave a cancelled request whose days were deducted.
  - Fix: `UPDATE leave_requests SET … WHERE ref=? AND status='requested'`, check `changes===1`, and
    do the balance update in the same `store.tx`.
  - **Wrong balance (P1):** deducts for sick, unpaid and emergency too. `people/me/leave/cancel`
    refunds every kind as well (people.ts:326-330), and the UI says "Their leave balance will be
    reduced" for every kind. Only `annual` should touch `leave_days_taken`. Track sick days
    separately if needed.
  - Approval does not write `attendance` rows ('leave' or 'sick') for the leave days, so the
    "On leave" counts on HR Overview stay 0 unless HR also marks each day by hand (P2).
  - No HR route to cancel or shorten **approved** leave (P1 for record keeping). The employee can
    cancel only before the start day.
- **Who is notified:**
  - New, cancelled and paper requests go to `hrRecipients()`: every active user whose role has
    hr.manage and whose scope reaches the company. That includes **owner and developer**, whose roles
    hold every permission. The developer account therefore receives every employee's leave and
    paper requests (P2 privacy). Exclude `platform.admin`, or add an opt-in.
  - The employee is notified on decide, paper update and HR correction, but not when HR raises leave
    for them.
  - Paper cancellation by the employee does not notify HR (P2).
- **Balance year:** `leave_days_taken` is a single running number with no year. Nothing resets it on
  1 January or on the anniversary, and there is no carry-over (P2, needs a policy decision).

### 2.3 Paper / document requests
- Employee create and cancel are fine (open-duplicate check, needed-by ≥ today, idempotent create).
  Employee cancel has no confirm dialog (me/page.tsx:302-309) and no HR notification (P2).
- **HR `POST people/papers/update` (people.ts:412-439):**
  - Scoped, reason required for refusal, terminal states guarded (cancelled, collected).
  - Any other transition is allowed: refused→ready, ready→requested, and so on (P2). Define the
    allowed edges: requested→in_progress|refused; in_progress→ready|refused; ready→collected.
  - Read-then-update race as above.
  - `hr_note = COALESCE(?, hr_note)` keeps an old refusal note on a later "ready".

### 2.4 Visa expiry
- Shown on HR Overview (≤90 days, including already expired) and in trends bands.
- Nothing is pushed: there is no job or notification, and there is no scheduler on Vercel
  (`vercel.json` has no `crons`). Add a daily Vercel Cron that notifies HR at 90, 60, 30 and 7 days
  and on expiry (P2).
- The date is not validated as a real date.

### 2.5 Salesman targets
- `monthly_target` is set via hr/person/save (int-truncated, negative allowed, a bad value silently
  becomes null) and read by salesmen and boardroom.
- It is not audited with a before-value, there is no history per month (changing it rewrites every
  past month's "% of target"), and there is no effective-from date (P2).

### 2.6 Cross-cutting: transactions, audit, 500s
- `store.tx` exists (used by rbac scope and the imports) but **no people or hr write uses it**.
  Multi-statement writes that can leave half a record:
  - decide (status + balance + notify);
  - leave cancel (status + refund);
  - `people/login` (user + scope + invite token). If the scope insert fails, an employee user exists
    with no scope.
  - clock (insert + network touch + settleDay + notify).
- `gateway.ts:75-81` awaits `audit()` *after* the handler succeeded. If the audit insert fails, the
  client gets a 500 for a write that committed, and its retry re-runs non-idempotent routes. Wrap it
  in try/catch and log to `errors`, or include the audit in the same tx.
- `withIdempotency` is not concurrency-safe and its key is global (not scoped to user or route), so a
  client could replay another user's key and read that response if keys were ever predictable. They
  are random, so this is P2.
- Routes that can 500 on bad input (found):
  - `POST hr/leave/request` with bad dates (reproduced).
  - `POST kpi/assign` with a non-numeric `target`. On SQLite it is stored as text (reproduced 200);
    on Postgres DOUBLE PRECISION it raises 500. `userId` is not checked to exist (999999 accepted).
  - Ref collisions in hr leave refs.
- Audit coverage: every POST, PUT and DELETE in `people` and `hr` modules gets a row, because both
  declare `action`. Missing pieces:
  - before-values for person/save, attendance/mark (overwrites), network delete (detail is `{id}`
    only, not the address removed) and position (old coordinates);
  - writes done inside GET: `kpi/mine` writes kpi_snapshots, and `people/me` is read-only (fine);
  - the reward tracker upload replaces rows (it is audited through uploads).
- `hr/attendance/mark`: `hours: 7.5` is stored as 7 (int) and `lateMinutes: -30` is stored
  (reproduced). Date is regex-only (`2025-13-45` would pass). Use `Number` with range checks.

---

## 3. Reward scheme / KPI with no data

- **Reward scheme page** (/dashboard/kpis → `GET scheme/person`, server/modules/scheme.ts) depends
  solely on `kpi_tracker_*`, loaded from `kpi_sales.xlsx`. That file is uploaded in the Data Centre
  (uploads.ts:86-100, needs data.manage or hr.manage) or **auto-loaded by `server/preload.ts`** from
  `seed/amoudi/` at build and at first server start.
  - So **the DB will not stay empty**. A fresh DB file came up with 6 ALA salesmen and the "Shakeel"
    tracker rows before anything was uploaded (empty.ts). The rows were loaded while `companies` and
    `locations` were empty, so their `company_code` is NULL permanently and they are invisible to any
    company-scoped viewer until re-uploaded.
  - To keep it empty, set `PF_PRELOAD=off` at runtime **and** at build (`scripts/preload.ts`), or
    remove the bundle.
  - Empty tracker: the route returns 200 `available:false` and the page shows `NeedsData`. The text is
    misleading, though: "Nobody on the scheme works for a company you may see." Distinguish
    `all.n === 0`, which should say "The reward tracker (kpi_sales.xlsx) has not been loaded. Upload
    it in Data Centre" (P2).
  - Scoping (P1): an HR user scoped to RDS can upload a tracker whose rows match no company (the
    `coversCompany` check is skipped for null company). `writeKpi` then deletes **all** tracker rows
    for the source across every company (kpitracker.ts:383-385).
  - Tracker rows are matched to employees by exact name at import time and never re-linked when
    employees are added later (P2).
- **KPI cards** (`GET kpi/mine`, `kpi/overview`): on an empty DB both return 200 with
  `rows: []`. After `POST kpi/standard` each KPI returns `value: null` with a reason, so the empty
  state is graceful. Weak points:
  - **(a)** When a measurement has no `asOf`, `recordKpi` writes nothing. Every page view then
    re-measures every KPI (the 1-hour cache never kicks in), and the stored reason is lost, so the
    card falls back to "This KPI has not been measured yet" instead of "No sales have been recorded
    yet" (kpi.ts:20-42, 78; kpimeasure.ts:276-297) (P2).
  - **(b)** `GET kpi/mine` writes on GET (P2).
  - **(c)** `kpi/assign` does no scope or user-existence check, and HR (tasks.assign) can assign KPIs
    and targets to the owner (P2).
- HR pages on an empty DB (all 200, with empty states): hr/overview, trends, people, leave,
  attendance, people/inbox, people/clock, people/networks (shops [] gives "No shops you look after"),
  scheme/person, people/me (`linked:false`). `hr/person` with an unknown code returns 404 with a
  message.
  - The dependency chain is not explained anywhere in the UI: companies/locations → employees
    (**cannot be created**) → sign-ins → networks/positions → check-in.

---

## 4. Staff logins ↔ employee records

- **HR path `POST people/login` (people.ts:614-649):**
  - Requires hr.manage and scopes to the HR user's company.
  - Refuses if the employee already has an active login or the email is taken.
  - Creates role `employee` with a `company` scope and a 7-day invite link, shown once in the modal
    and copied by HR (nothing is emailed).
  - Gaps:
    - not transactional;
    - no check that the employee is not `left`;
    - a location-scoped HR officer creates a company-wide employee scope (harmless with
      self.service and tasks.work only).
- **Admin path:** `POST rbac/people` with `employeeCode`, or `PUT rbac/people action=link-employee`
  (rbac.ts:121-133, 389-393). It checks the employee's company is in reach and that the employee is
  not linked to another *active* user.
  - `switch-on` of a deactivated user does **not** re-check, so two active users can end up linked to
    one employee. `userOfEmployee` then picks one arbitrarily.
  - There is no unique index on `users.employee_code`. Add
    `CREATE UNIQUE INDEX ux_users_employee ON users(employee_code) WHERE employee_code IS NOT NULL AND active = 1`
    (works on both SQLite and Postgres) (P2).
- **What a staff user sees:**
  - Role `employee` has `self.service` and `tasks.work`.
  - /dashboard redirects to /dashboard/me (app/dashboard/page.tsx:108-109). The nav shows only "My
    workplace" (and tasks).
  - Every other HR route returns 403 (covered by the existing test).
  - If not linked, they see "Not linked to an employee record yet…" and clock returns 409.
  - A leaver keeps all of this (see #8).

---

## 5. Tests to add to server/people.test.ts

Today the test file uses the developer's live local DB (or `DATABASE_URL` if exported) and skips when
the demo staff are absent. Make it hermetic first:
- `PF_DB_FILE` set to a temp file and `PF_PRELOAD=off`;
- build fixtures (companies, two shops, employees, an hr user, an employee user, a scoped HR user) in
  a `before()`;
- refuse to run if `DATABASE_URL` is set without `PF_TEST_PG_URL`.

Pure functions (`server/people.ts`):
1. `validAddress` rejects:
   - `":"`, `":::::"`, `"abc:def"`;
   - `fe80::1`, `fd00::1`, `::1`, `100.64.1.1`, `169.254.1.1`, `0.0.0.0`, `224.0.0.1`;
   - `5.0.0.0/8` and other too-wide ranges;
   - `1.2.3.4/24/1`, `1.2.3.4/`, `01.2.3.4`.

   It accepts `2001:db8:1:2::/64`.
2. `ipMatches` IPv6:
   - same /64, different host (and privacy address) → true for a stored /64;
   - compressed vs expanded forms → true;
   - v4-mapped `::ffff:a.b.c.d` vs `a.b.c.d` → true;
   - different /64 → false.
3. `ipMatches` IPv4 boundaries: /32, /24 first and last host, the /31 edge, `0.0.0.0/0` rejected by
   the validator.
4. `clientIp`:
   - with trust=vercel, `x-vercel-forwarded-for` is preferred;
   - with trust=none, forwarded headers are ignored;
   - XFF `"spoof, real"` never returns `spoof`;
   - brackets and port (`[2001:db8::1]:443`) are stripped.
5. `dayFromClock`:
   - `in,in,out`, `out,in`, `in,out,out`;
   - overnight `in 22:00 D` + `out 02:00 D+1` gives 4 h on D;
   - a check-in exactly at shift+grace is not late, and at +1 min it is late;
   - a malformed `shiftStart` is rejected at the settings layer.
6. `metresBetween` known distances (Dubai↔Sharjah ≈ 3 decimal places, 0 for the same point).

Handlers (through `handle()`):

7. Double tap: `Promise.all` of two `POST people/me/clock {kind:"in"}` produces exactly one `in`
   event; the second answer is 200 or 409, never a second row.
8. A replay with the same Idempotency-Key returns the same body and no second row.
9. Overnight: check-in at 23:30 and check-out at 00:30 the next day both succeed; attendance on day D
   has 1 h.
10. Rule `network`: GPS inside the fence is refused. Rule `network_or_gps`:
    - `accuracy` missing is refused (after the fix);
    - accuracy 0 is refused;
    - accuracy 30 at 50 m is accepted;
    - 300 m is refused with the distance in the message.
11. Rule `flag`: an unplaced check-in is stored with `verified_by NULL`, HR is notified exactly once,
    and an HR accept or reject is recorded and changes attendance.
12. Spoofing:
    - with trust=vercel, `x-forwarded-for` alone does not match a registered network;
    - a check-in from a registered IPv6 /64 with another host part matches.
13. `POST people/networks`:
    - rejects private, CGNAT and too-wide ranges;
    - registering a /64 from a v6 request stores the canonical prefix;
    - a duplicate returns 409;
    - a shop out of scope returns 403;
    - "replace" retires stale addresses.
14. `POST people/position`: unknown shop returns 404; accuracy > 50 is refused.
15. Leave, employee side:
    - overlapping returns 409;
    - `2026-02-30` returns 400;
    - annual in the past returns 400;
    - sick 8 days back with sickBack=7 returns 400;
    - >60 days returns 400;
    - non-annual without a reason returns 400.
16. `POST hr/leave/request`:
    - bad dates return 400, not 500;
    - an overlap returns 409;
    - two in the same ms produce no 500;
    - an employee with status `left` returns 409.
17. `POST hr/leave/decide`:
    - approve sick does **not** change `leave_days_taken`;
    - approve annual changes it by `days`;
    - concurrent approve×2 deducts once;
    - approve after refuse or cancel returns 409;
    - refuse without a reason returns 400;
    - scoped HR at RDS deciding an ALA request returns 404.
18. Cancel vs approve race: the final state is consistent with the balance.
19. `POST people/papers/update`:
    - refused→ready returns 409 (after transition rules);
    - collected and cancelled are terminal;
    - the employee is notified on ready and refused;
    - scoped HR is refused for another company.
20. `POST people/clock/correct`:
    - `23:99` and `24:00` return 400;
    - a future time returns 400;
    - other company returns 404;
    - the event has `entered_by` and `reason`;
    - the employee is notified;
    - void removes the event from hours but keeps the row.
21. `POST hr/person/save`:
    - negative leave days return 400;
    - a non-numeric target returns 400 (not a silent null);
    - an invalid visa date returns 400;
    - a manager cycle returns 400;
    - status `left` deactivates the linked user, after which `people/me` returns 409 or 403.
22. `POST hr/attendance/mark`:
    - hours 7.5 are stored as 7.5;
    - negative lateMinutes returns 400;
    - `2025-13-45` returns 400;
    - an employee with no row yet can be marked from the register list.
23. `POST people/login`:
    - a second active login returns 409;
    - switching on an old user linked to the same employee returns 409;
    - the employee user gets exactly the company scope;
    - the invite token expires after 7 days.
24. `hrRecipients`:
    - scoped HR at RDS receives RDS requests only;
    - the developer is not a recipient (after the fix);
    - the requester is excluded.
25. Empty DB (`PF_PRELOAD=off`, no rows): every GET in hr/*, people/*, scheme/person, kpi/* returns
    200 with `available:false` or empty arrays and a reason string; nothing returns 500.
26. Audit:
    - every people and hr write produces one audit row with an outcome (ok, failed, refused) and,
      after the fix, before and after values for person/save and network delete;
    - an audit insert failure does not turn a committed write into a 500.
27. `kpi/assign`: non-numeric target returns 400 on both dialects; unknown userId returns 404.
28. Tracker upload by RDS-scoped HR does not delete other companies' rows.
