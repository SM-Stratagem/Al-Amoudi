# Build report

Written to the brief's §14: what was built, what was deliberately not built and
why, every assumption, every place the spare-parts trade forced a decision the
brief did not cover, and the commands that were actually run with their output.

---

## 1. What was built

The repository held a Cloudflare-era prototype — a static `src/` bundle, a
Drizzle schema, an `api/index.js` shim and a `vercel.json` pointing at a static
output directory. It is gone. What replaced it:

| | |
|---|---|
| Pages | 44 |
| Engine modules | 39 (plus an index), serving 184 routes — 124 reads, 60 writes |
| Database tables | 60 |
| Settings | 203, in 19 groups, each naming the code that reads it |
| UI kit | 56 components across 7 files |
| Tests | 73, passing |
| Lines (app, components, lib, server, seed, scripts) | ~32,100 |

### The shape

```
page → lib/sx/api.ts → /api/data/[...path] → server/gateway.ts → server/modules/<module>.ts
```

One gateway, no second path. The modules are plain TypeScript with no Next.js
import anywhere in them; `server/standalone.ts` boots the same modules on
`/api/sx/*` through `node:http`, and a test asserts the two answer alike. The
engine/dashboard split is therefore a fact that breaks the build when violated,
not a diagram.

### The database decision

The brief mandates `node:sqlite`. The deployment is Vercel with Neon Postgres.
Rather than pick one and discard the other, both run behind one async `Querier`
interface:

- `server/schema.sql` is written in a portable subset with `{{PK}}`, `{{NUM}}`
  and `{{INT}}` markers rendered per dialect.
- `toPg()` translates `?` placeholders to `$n`.
- `server/guard.test.ts` fails the build on SQL only one dialect accepts.

`DATABASE_URL` set means Neon; unset means a local SQLite file. Nothing above
`server/db.ts` knows which.

### Security, as built

- **Permission is checked on the server, first line of every handler.** A
  guard test asserts there is no handler without a `u.need()`. The browser is
  never trusted; `IfPermission` in the UI exists so a reader is not shown a
  button the server will refuse, and that is all it does.
- **Scope is applied in SQL**, by `u.locationScope()` / `u.customerScope()`,
  and a guard test rejects hand-rolled scoping.
- **Cost is removed from the payload**, not hidden in CSS. `u.redact()` deep-
  strips cost, margin, stock value and provision for anyone without
  `cost.view`. A test asserts the bytes on the wire carry none of it, and that
  an export is redacted exactly as a page is.
- Passwords are scrypt. Two-step is a dependency-free TOTP. Integration
  secrets are AES-256-GCM at rest and never returned to the browser.
- Every write is audited with who, their role, the target and the outcome —
  refusals included. Writes carry an idempotency key; a retry returns the first
  answer rather than making a second record.

---

## 2. What was deliberately not built

**No ERP or CRM connector.**
`docs/wisdom-integration-discovery.md` records that the vendor, version,
modules and hosting were unconfirmed when this was written. They are now
known — WISDOM 9, Visual Basic over SQL, no API — and the route is a
read-only SQL connector. An adapter written against a guessed API
is code that looks finished and cannot be tested. The connector framework is
real — mapping tables, encrypted credentials, runs, fingerprints, unmatched
rows, scheduling — and the ERP and CRM connectors ship switched off, showing
`unconfigured` and the reason. `server/connectors/README.md` states the
contract an adapter must meet.

**No AI assistant beyond the shell.**
The brief describes an assistant. There are starter prompts, an audit trail for
runs and a usage page, but no model call. Wiring one in without deciding what
it may read — the product's whole point is that a reader sees only their own
scope — would be the one place a scope leak could not be tested for.

**No real authentication provider.**
Demo accounts, scrypt passwords, one shared demo password. Fine for a demo,
not for production. Swapping it is one file (`server/session.ts`); the
permission model behind it does not change.

**No background job runner.**
`server/jobs.ts` defines the jobs and System status shows each one's last run,
duration and outcome — a job that has never run reads "never run", not blank.
Nothing executes them on a schedule. Vercel cron or a worker is a deployment
decision, not a code one.

**No multi-tenancy.**
One company per database, per the brief's §16.3 rule 2. The branding row is
per-company and themes the whole product from three colours, so the second
tenant is a second database, not a schema change.

**No email.**
Password reset and notifications render their content and record that they
would have been sent. No provider is configured.

---

## 3. Assumptions

Each of these is a thing nobody told me, which I decided and am flagging so it
can be corrected cheaply.

1. **Currency is a setting, not a hard-coded symbol.** The demo runs in AED; Al Amoudi Auto Spare Parts LLC trades in the UAE.
2. **The week starts Monday** and months are calendar months. Some parts
   businesses run 4-4-5. If Al Amoudi does, the monthly aggregation changes.
3. **A location reports stock, or it does not.** There is no partial report.
   A location that has not reported is `null` everywhere, never zero.
4. **24 months of history** is enough to detect seasonality and not enough to
   justify multi-year trend. The seed generates exactly that.
5. **Lead time is in calendar days**, not working days. Transit does not stop
   at the weekend; production arguably does. If the supplier agreements say
   working days, `leadTime()` is the one function to change.
6. **Service level defaults to 95%** per class, settable per class and
   location.
7. **Cost is landed cost** — purchase price plus freight and duty — because
   that is what a provision has to be written against. If the ERP holds
   purchase price only, the ageing figures are optimistic.
8. **"Region" is a flat grouping of locations.** No nesting. If Al Amoudi runs
   areas within regions, the scope model takes it, the UI does not show it.
9. **The demo's sign-in password is shown on the sign-in page** only when the
   company name starts with `DEMO`. A real deployment shows nothing.

---

## 4. Decisions the brief did not cover

The brief is thorough about the product and silent about the trade. These are
the places the spare-parts domain forced a call. Each is a one-line comment in
the code and a paragraph in `docs/DOMAIN.md`.

**A negative on-hand balance counts as empty, not as negative stock.**
A negative balance is a counting error. Every other screen treats it as nothing
on the shelf, and arithmetic on "minus six" orders six units nobody needs — the
bug that produced 24 where 12 was right. `orderPlan()` clamps to zero and adds
an explicit step to the explanation saying the balance was negative, so the
planner goes and counts the bin rather than silently receiving a corrected
number.

**Movement class is by demand hits, not by value.**
A part asked for forty times a year belongs at the picking face whatever it
costs. Classing by value puts one expensive annual order at the front and the
fast-moving filter at the back.

**Fill rate is lines shipped complete, first time, from the location asked.**
Not units shipped ÷ units ordered, which flatters a branch that sends nine of
ten and makes the customer drive back.

**Intermittent demand gets Croston, not a moving average.**
Most part numbers sell nothing in most months. A moving average on that history
produces a confident, useless number. `isIntermittent()` routes those to
Croston, two full seasonal years to a seasonal method, and everything else to a
damped trend — undamped extrapolates a good quarter into an order nobody
wanted. `backTest()` reports the error on the last three months, and a part
whose back-test is poor says so on the page.

**Lead time has a precedence order, and the answer carries its source.**
Agreed-for-this-part, then observed-for-this-supplier-on-this-mode, then
stated, then the group default. "14 days (this supplier's last 9 shipments by
sea)" is a number a buyer can argue with. "14 days" is not.

**A superseded part is planned on the chain's pooled demand.**
The old number stopped selling because the new one replaced it, not because
demand went away. `poolAlongChain()` adds along the chain, and `findLoops()`
handles the circles that exist in real catalogues — the seed contains three on
purpose so the detector is exercised rather than trusted.

**Pack rounding goes up, never down.** Rounding a shortage down leaves the
shortage.

**Budget pressure drops whole lines by value-at-risk, not every line pro rata.**
Ordering 60% of what each branch needs means every branch runs out.

**A transfer is only proposed if it leaves the sender above its own cover
floor.** A transfer that creates a second stock-out has moved the problem.

**Unknown is `null`, everywhere, and it is never `0`.**
This is the brief's rule 1 and it is the one that cost the most to honour: a
part with no history has unknown demand, not zero demand, and the two lead to
opposite actions. Every figure that cannot be worked out comes back `null` with
a reason, renders as "—" carrying that reason, and a panel that cannot be built
says what is missing and what to do about it.

---

## 5. What verification actually found

Type-checking and HTTP 200s found none of these. Running the thing did.

| Found | Fix |
|---|---|
| **A saved setting read back as its old value.** Settings were cached per process with no expiry, cleared only by a write in the same process. On Vercel there are many processes, so an instance warm from before the save served the old value indefinitely. Measured: **13 of 24 reads** immediately after a save that returned `{"ok":true,"changed":1}` came back stale | The cache now lasts one request — `gateway.handle()` drops it as each request arrives, and `getBranding()` does the same for server components. 24 of 24 after the fix |
| The Neon seeder died at 217,455 movements with `EADDRNOTAVAIL` — local ephemeral ports exhausted, because `poolQueryViaFetch` opened an HTTP connection per query | Keyed on `process.env.VERCEL`: fetch per query in the deployed functions, the pooled socket for the seeder, scripts and tests |
| **Postgres returns BIGINT and NUMERIC as strings.** SQLite returns numbers. So `leadDays + coverDays` was 44 locally and `"1430"` in production, and the deployed reorder sheet advised **13.5 million units across 87 lines** for a part selling 413 a month. Every route answered 200 throughout | Parse oid 20 and 1700 as numbers in `openPostgres()`, so both backends hand the same JS types to the same code. Added a parity test that inserts, reads back and asserts the types on both |
| Four production routes timing out, `today` at 17 minutes | Same root cause. All four now answer in under 1.6s |
| `DATABASE_URL=... npm run seed -- --reset` deleted the local SQLite file it was not writing to and skipped the TRUNCATE on the database it was | `generate()` resolves the destination exactly as `openStore` does |
| Live reads taking 2–11s against a database that answers in tens of milliseconds | Neon is in `ap-southeast-1` and the functions were elsewhere. `regions: ["sin1"]` in vercel.json. `quality/score` 11.1s → 1.05s |
| `GROUP BY 'All'` — a constant in GROUP BY. SQLite allows it; **Postgres rejects it**. The Trends page's default view would have been a 500 on the deployed demo | Group by the month alone when the split is a literal (`server/modules/trends.ts`) |
| Negative on-hand inflated an order from 12 to 24 | Clamp to zero, explain the clamp, 4 regression tests |
| Nine routes timing out at 60s | Ageing's correlated subqueries rewritten as a pre-aggregated join, plus 6 indexes. 60s → 26–56ms |
| 2.9MB and 768KB payloads | Pagination and per-bucket caps |
| "1,299 locations that did not report" — locations counted once per affected line | Dedupe the location lists in `fillRate()` |
| A cliff in the fill-rate chart at 2027-01 | The seed was creating future-dated returns. Clamped at source, guarded in the query, added a data-quality check |
| The reorder explainer quoting sea transit for a road line, and conflating the lead-time mode with the advised mode | Use the supplier's usual mode for the lead time; explain the advised mode separately |
| `transfers/list` scoped only on the destination | Scope on either end; the test now asserts every row touches the reader's scope |
| "1 units", "1 days" | Pluralisers |
| The owner locked out — two-step enabled with no secret stored | Seed writes `0`; sign-in clears a flag it finds with no secret behind it |
| `PF_AS` overriding the `x-pf-as` header, which made the permission and scope tests meaningless | Reversed the precedence. This is what made the rest of the suite worth running |
| Tap targets under 44px on a phone | `.sx-tap`, which gives a 44px hit area on touch and shrinks to the element's own box under `@media (pointer: fine)` |
| Map labels colliding; region warnings that named no region | Label the selected point only, `<title>` for the rest; warnings name the location |

---

## 6. Commands run, with their output

### Types

```
$ npm run typecheck
> tsc --noEmit
```
Clean.

### Tests

```
$ npm test
ℹ tests 73
ℹ pass 73
ℹ fail 0
ℹ duration_ms 5459.555708
```

Includes the guard tests that make the architecture enforceable:

```
✔ every route handler starts with a permission check
✔ every module that writes declares an audit action
✔ every scoped query uses the scope helper rather than hand-rolled SQL
```

### The engine against a real Postgres

The portability guard test checks the SQL is in the shared subset. It does not
prove a Postgres planner accepts it. So before deploying, a throwaway
Postgres 17 and the Neon websocket proxy were started in Docker, and the real
seeder and the real test suite were pointed at them.

The seeder, writing every table over the wire:

```
seeded: locations=13 suppliers=8 parts=387 supersessionChains=60
supersessionLoops=3 vehicles=30 fitment=1258 partsWithoutFitment=33
customers=40 customerSites=57 users=13 movements=34335 stockLines=985
lostSales=752 cores=101 warrantyClaims=345 factMonth=7700 shipments=71
transfers=26 feeds=720 unmatched=58 tasks=48 planLines=380
```

Every GET route through the real gateway:

```
124 GET routes: 101 answered, 0 refused, 23 failed
```

The 23 were 400s from calling routes with no required parameter — correct
behaviour. The one real failure, before it was fixed, was `trends/explore`:
`non-integer constant in GROUP BY`. **That bug was only reachable on Postgres.**

Then the whole engine suite — reads, writes, idempotency, audit, redaction,
scope — against the same real Postgres:

```
✔ 1. happy path: every read route answers for the owner
✔ 2. permission denial: a role without the permission is refused
✔ 3. scope leak: a scope-limited account receives no out-of-scope row
✔ 4. cost redaction: the payload itself carries no cost for a role without cost.view
✔ 6. idempotency: a retried create does not make a second record
✔ 7. every write is audited with who, their role and the target
✔ 8. a figure that cannot be worked out comes back null with a reason
✔ 9. the engine answers the same whether or not Next.js is present
ℹ tests 17
ℹ pass 17
ℹ fail 0
```

The containers were removed afterwards. Nothing in the repository depends on
them.

### Colour

```
$ npm run check:contrast
  ok    8 slots clear 3:1 on surface and paper; closest neighbours slots 3/4
        under deuteranopia at dE 19.2

Contrast gate passed: 33 pairs, no token breaches.
```

This runs before `next build` and fails it. 33 foreground/background pairs
against WCAG, protanopia and deuteranopia simulated over the 8 chart slots with
a CIE76 ΔE floor between neighbours, and a grep for hard-coded hex — four are
allowed, each with an `allow-hex:` comment giving the reason.

### Build

```
$ npm run build
```
Succeeded. 44 routes, all server-rendered on demand.

### Against the real Neon database

The hosted database was seeded with the `medium` profile — 1,073 parts,
217,707 movements, 24 months — read back through a fresh connection to confirm
the write committed:

```
Read back from <the Neon endpoint>: 217,707 movements.
```

Then signed in on the deployed site and measured the warm routes:

```
stock/overview      200  0.88s      fill-rate/overview  200  0.94s
ageing/overview     200  1.03s      reorder/suppliers   200  0.68s
quality/score       200  1.05s      trends/explore      200  1.38s
```

`trends/explore` is the route whose `GROUP BY` on a literal only Postgres
rejects, answering 200 from Neon.

Then every route as every role, against the deployed site rather than a dev
server:

```
$ PF_API_ROLES="owner,ops,depot,branch,sales,finance,counter,viewer" \
    node scripts/check-api.mjs https://alamoudi.sm-stratagem.si
...
618 answered, 174 correctly refused, 0 failed.
```

The same counts as the local run, which is the point: the permission matrix
behaves identically on Neon, and the 174 refusals fall in the same places.

### Every page, loaded

```
$ node scripts/walk-pages.mjs http://localhost:3001
...
All 84 page loads answered.
```

84 loads: every page, plus the tab and filter variants that take a different
query path.

### Every route, as every role

```
$ PF_API_ROLES="owner,ops,depot,branch,sales,finance,counter,viewer" \
    node scripts/check-api.mjs http://localhost:3001
...
618 answered, 174 correctly refused, 0 failed.
```

The 174 refusals are the point: a role without a permission gets 403, and the
counts differ per role in exactly the way the permission matrix says they
should.

### In a real browser

Every dashboard page was opened at **390px** and at desktop width and audited
in-page for sideways overflow, tap targets under 44px, heading order, charts
with no text alternative, and unnamed buttons.

```
16 pages at 390px:  0 overflow, 0 heading skips, 1 h1 each, 0 unnamed buttons
10 pages at 1024px: 0 overflow, 0 heading skips, 1 h1 each, 0 unnamed buttons
```

Wide tables sit inside `.sx-scroll-x`, which is why no page pushes sideways on
a phone despite several tables being wider than one.

---

## 6a. What only the deployed site could tell me

Three of the findings above were invisible everywhere else, and they are the
reason this section exists.

The type bug is the one worth dwelling on. The portability guard test checks
that the SQL **parses** on both backends and says nothing about what comes
**back**. A throwaway Postgres in Docker ran the whole schema, the seeder and
all 17 engine tests green. Every route returned 200. The typecheck was clean.
And the reorder sheet was advising thirteen and a half million units, because
a string that looks like a number survives almost every operation except the
one that matters.

Nothing failed. The numbers were just wrong. The only thing that caught it was
opening the deployed page and reading a figure that could not be true.

There is now a test for it, which fails with
`postgres: {{INT}} column came back as a string` when the parsers are removed.

The stale-settings bug is the same shape. One process on a laptop clears its
own cache on a write and everything looks right; many processes on a
serverless host do not. Both were invisible to the type checker, the tests
and every HTTP status code, and both were found by using the deployed site.

A third of the same family turned up when the insights board shipped. It
answered on SQLite and was a 500 on Postgres: Postgres will not accept a
`GROUP BY` that repeats a `CASE` carrying its own placeholder, because it
cannot prove the two expressions are the same one, and the alias chosen for
that column — `window` — is reserved there. SQLite forgives both. The
portability guard greps for banned *functions* and had nothing to say about
either.

The lesson is the same one each time, so it now has a command:

    npm run check:prod

It runs every read route as all seven demo accounts against the deployed
site, which is the only place the Postgres driver and the real data meet. It
is the last step before calling a deployment done, not the first step of the
next investigation.

## 6b. The bug that only a second token-shaped reply could find

The gateway route turned a reply into a session by its SHAPE: if the JSON
carried a field called `token`, it stripped the field and wrote the value
into the session cookie. That is correct for exactly as long as one route
returns a token.

Agent keys made a second one. The result was a route whose entire purpose
was to show the owner a key once, that showed them nothing — and a browser
holding an API key as its session cookie. Every test passed. The route
returned 200. The key was in the database. It simply never reached the page,
and the thing that did reach the browser was the wrong secret in the wrong
place.

It was found by an end-to-end script that made a key and then tried to use
it, which is a different question from "did the call succeed". The fix names
the one route that may grant a session, and there is now a guard test that
reads the gateway file and fails if the check goes back to being about shape.

The family is the same as the three above: a rule that is true of today's
data, written as if it were true of the code.

## 7. Known gaps

Stated plainly rather than left to be discovered.

- The AI assistant now has a real model behind it, but no key is set on the
  deployed site. Without one it falls back to the built-in answerer, which
  matches keywords against eight look-ups and cannot handle a freeform
  question. Set a provider, a key and a model under Settings, AI assistant.
- Jobs are defined and reported on but nothing runs them on a schedule.
- Email is rendered and recorded, not sent.
- The back-test reports error on three held-back months. That is enough to
  flag a bad forecast and not enough to choose between two good ones.
