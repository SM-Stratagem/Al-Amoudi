# ESSAY Control Center

A spare-parts supply and sales control platform, built for Al Amoudi.

It answers the questions a parts business actually asks every morning: what do
we reorder today, where is the stock we are short of, which lines did we fail
to fill, what is ageing on the shelf, and how much of that is money we are
never getting back.

It starts empty. A new database holds the structure and nothing else: the
group, its four companies (Road Stars, Al Mazaya, Al Amoudi, MARS), their
seven stores, the roles, and the connector and job rows. Parts, stock, sales,
customers and people arrive from Wisdom or are uploaded in the Data Centre.
See [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md).

## Run it

```bash
npm install
PF_SETUP_TOKEN=any-long-random-string npm run dev
```

Open http://localhost:3000/setup, enter that token, and make yourself the
owner. Setup only opens while nobody can sign in, only with the token, and
only once. Then add everybody else from Team & access.

Unset, the app keeps its data in a local SQLite file at
`.local/demo/company.db` (`PF_DB_FILE` moves it).

People have genuinely different access: a company-scoped account sees only
its companies, and only roles with `cost.view` receive cost and margin at
all. The server removes what a reader may not see before the payload leaves
it, so switching roles changes the data, not just the chrome.

### Made-up data for development

`npm run seed` builds the synthetic test fixture (made-up parts, customers,
people and two years of trading on the real structure) into
`.local/fixture/company.db`, never into the app's own file:

```bash
npm run seed -- --small --reset
PF_DB_FILE=.local/fixture/company.db npm run dev
```

Every made-up person signs in with the password printed at the end. The
generator refuses to run in production or against Postgres.
`npm test` builds its own throwaway copy in the system's temporary folder and
never touches `.local/demo` or `DATABASE_URL`.

## The commands

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Contrast gate, then the schema and structure into the database, then the Next.js build |
| `npm test` | The domain maths, the engine, SQL portability, on a throwaway fixture |
| `npm run typecheck` | `tsc --noEmit`, strict |
| `npm run seed` | Build the made-up fixture into `.local/fixture/company.db` (development and tests only) |
| `npm run preload` | Bring the database's schema and structure up to date (the build does this) |
| `npm run engine` | The engine alone, no Next.js, on `:7801` |
| `npm run docs:api` | Regenerate `docs/API-CONTRACT.md` from the routes |
| `npm run check:contrast` | The colour-contrast gate on its own |
| `npm run check:api` / `check:prod` | Every data route as each sign-in in `PF_API_ROLES` (whole addresses), password in `PF_CHECK_PASSWORD` |
| `npm run check:pages` | Every page as each sign-in in `PF_WALK_ROLES` |
| `npm run check:scope` / `check:scope:prod` | A one-company sign-in (`PF_SCOPE_USER`) sees nothing of another company's, against a group-wide one (`PF_SCOPE_OWNER`) |
| `npm run import:amoudi` | Load Al Amoudi's ERP exports (from `data/`, never committed). Replaces everything held for Al Amoudi's shops |
| `npm run merge:dupes` / `ageing:rebuild` | One-off repairs: fold duplicate part codes, rebuild the ageing table |
| `node --experimental-strip-types scripts/restore-backup.ts backup.json` | Load a backup downloaded from /admin → Maintenance into a new, empty database |

## Deploying

The project runs on Railway: one web service plus a Postgres service, in the
same region as your users (Singapore is the closest Railway region to Dubai).
[`railway.json`](railway.json) holds the build and start commands.

**Environment variables** — set these on the web service. Names and notes
are in [`.env.example`](.env.example).

| Name | Required | What it is |
|---|---|---|
| `DATABASE_URL` | yes, in production | Reference the Postgres service: `${{Postgres.DATABASE_URL}}` (private network). Unset, the app uses a local SQLite file |
| `PF_SECRET_KEY` | yes, in production | 32+ random bytes. Encrypts integration credentials at rest. Without it, secrets do not survive a restart |
| `PF_SETUP_TOKEN` | for a new database | Any long random string. Opens `/setup` while nobody can sign in, so the first owner can be made. Remove it afterwards |
| `BETTER_AUTH_SECRET` | yes | Signs sessions and one-time codes. Long and random. Falls back to `PF_SECRET_KEY` |
| `BETTER_AUTH_URL` | yes | The public address of the deploy |
| `PF_OTP_PROVIDER` | for codes | `msg91` (default in production) or `console` (dev only: the code is printed to the log) |
| `MSG91_*` | for codes | `AUTH_KEY`, `SMS_TEMPLATE_ID`, and for WhatsApp `WA_NUMBER`, `WA_TEMPLATE`, `WA_NAMESPACE`, `WA_LANG`. See `.env.example` |
| `PF_TRUST_PROXY` | off Railway and Vercel | `1` when a proxy you run sits in front and sets `X-Forwarded-For`. On Railway the client address comes from `X-Real-IP`; anywhere else without this, every caller shares one sign-in throttle and Wi-Fi check-in is off |
| `PF_JOBS` | no | `off` stops the background jobs in this process |
| `PF_DEMO_PASSWORD` | demo only | The shared password the sign-in page shows beside the demo shortcuts. Seed with the same value in `PF_FIXTURE_PASSWORD` so the two agree (unset, the seed picks one and writes it to `.local/fixture/password.txt`) |

**A new database.** Every build migrates the schema and adds the structure
(`scripts/preload.ts`, then `server/structure.ts`); it never adds data or
sign-ins. Set `PF_SETUP_TOKEN`, deploy, open `/setup`, make the owner.

**The hosted database is never seeded.** It gets its data from Wisdom and the
Data Centre. To load the made-up fixture into a *scratch* Postgres, put that
database's connection string in `.env.neon` (not `.env.local`, which Next.js
loads automatically) and run
`node --env-file=.env.neon --experimental-strip-types scripts/push-neon.ts --i-know-this-is-not-production`.
It refuses in production.

**Clearing a database that has data in it.** Sign in at `/admin` as the
developer and use Maintenance → Clear business data. It shows what will go,
asks for the phrase `CLEAR ALL BUSINESS DATA` and your password, and clears
everything in one transaction: parts, stock, sales, customers, suppliers,
employees, attendance, leave, KPIs, imports, tasks and notifications. It keeps
the structure, your own sign-in (and, unless you tick the box, everybody
else's), the settings and the audit trail, and writes the clear to the audit
log. Every table's class is in [`server/wipe.ts`](server/wipe.ts).

Al Amoudi's own exports are not kept in the repository: their figures live in
the database. Upload them in the Data Centre; on a developer's machine they can
sit in `data/` (ignored by git) for `npm run import:amoudi` and the tests.

**Moving existing data** from the old Neon database: `pg_dump --no-owner
--no-acl "$NEON_URL" | psql "$RAILWAY_PUBLIC_URL"`.

**Background jobs.** `server/jobs.ts` lists them; `instrumentation.ts` starts
them once per server process. If the database is down at boot they retry with
backoff instead of failing the site. System status shows each job's last run.

## How it is put together

```
app/                 Next.js App Router pages. They compose; they do not style
components/sx/       The UI kit. Everything a page renders comes from here
components/dashboard/ Shell — sidebar, topbar, freshness strip, mobile nav
lib/sx/              The client side of the gateway, hooks, formatting
lib/domain/          The maths. Pure functions, no database, properly tested
server/gateway.ts    The one data gateway
server/modules/      54 modules, 291 routes. Plain TypeScript, no Next.js
server/standalone.ts The same modules served without Next.js — the proof
server/schema.sql    83 tables, one portable SQL subset
seed/                The test fixture's data simulator
server/structure.ts  What every database starts with
server/wipe.ts       Clearing business data, and every table's class
scripts/             The contrast gate, the verification harnesses
```

Data flows one way, and there is no second path:

```
page → lib/sx/api.ts → /api/data/[...path] → server/gateway.ts → server/modules/<module>.ts
```

`npm run engine` boots the same modules on `/api/sx/*` with Next.js absent.
That is not a demo of modularity, it is the test of it: if the engine stops
booting, the boundary has rotted and the suite says so.

### Two databases, one SQL

`node:sqlite` locally, Postgres (Railway) in production, behind one async `Querier`
interface. The schema is written in a portable subset with `{{PK}}`, `{{NUM}}`
and `{{INT}}` markers rendered per dialect, and
[`server/guard.test.ts`](server/guard.test.ts) fails the build on SQL that only
one of them accepts. Placeholders are translated `?` → `$n` for Postgres.

This was proved, not assumed: the whole schema, the seeder and the engine
tests were run against a real Postgres server before deploying.

It was not enough. Postgres returns `BIGINT` and `NUMERIC` as strings and
SQLite returns numbers, so `leadDays + coverDays` was 44 locally and `"1430"`
in production — every route answered 200 and the reorder sheet advised 13.5
million units. `openPostgres()` now parses those types as numbers, and a test
asserts both backends hand back the same JS types.

**Changing the schema.** `server/schema.sql` runs on every start, so it is
only ever added to: a new table at the end, a new column as
`ALTER TABLE … ADD COLUMN` at the end. The number of statements is the schema
version, recorded in `schema_meta`; /admin → Maintenance → Health warns if a
database is ahead of the code or if the file was edited instead of added to. Run it with a scratch
Postgres: `PF_TEST_PG_URL=postgresql://... npm test`.

## What to read next

| Document | What is in it |
|---|---|
| [docs/API-CONTRACT.md](docs/API-CONTRACT.md) | Every route, and the rules all of them follow. Generated |
| [docs/DOMAIN.md](docs/DOMAIN.md) | The forecasting, safety stock and service maths, and the decisions behind them |
| [docs/UI-KIT.md](docs/UI-KIT.md) | The components, and the four rules they enforce |
| [docs/DESIGN-TOKENS.md](docs/DESIGN-TOKENS.md) | The theme, and the contrast gate that keeps it honest |
| [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) | Why nothing is connected yet, and what adding a connector takes |
| [CHANGELOG.md](CHANGELOG.md) | What changed, release by release, and what is left to do |
| [docs/archive/](docs/archive/README.md) | The original brief, the first build report and the December readiness audit, kept for the record |
| [docs/screen-and-data-readiness.md](docs/screen-and-data-readiness.md) | Per screen: what real data it needs before it means anything |

## Branding

Three colours and two images, all settings, all read at request time:

| Setting | Default | Where it shows |
|---|---|---|
| `branding.brand` | `#076633` | Fills: chips, the active menu item, primary buttons |
| `branding.brandInk` | `#FFED00` | The only text colour allowed on the brand fill |
| `branding.brandDeep` | `#005C2C` | Brand as text, links and icons on white |
| `branding.logoUrl` | `/logo.png` | The full lockup, on the sign-in page |
| `branding.markUrl` | `/logo-mark.png` | The square mark, in the menu and as the app icon |

Two images rather than one because neither does both jobs: a wide lockup is
illegible at 32px, and a square monogram is thin as a sign-in header. The
green and the yellow are read off Al Amoudi's own logo.

## The rule worth knowing

**Unknown is `null`. It is never `0`.**

A part with no sales history has unknown demand, not zero demand — the two lead
to opposite actions. Every figure that cannot be worked out comes back `null`
with a reason, renders as "—" with that reason attached, and a panel that
cannot be built at all says what is missing and what to do about it. There is
no code path in this product that turns an unknown into a zero.
