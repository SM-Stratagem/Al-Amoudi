# Al Amoudi Control Center

A spare-parts supply and sales control platform, built for Al Amoudi.

It answers the questions a parts business actually asks every morning: what do
we reorder today, where is the stock we are short of, which lines did we fail
to fill, what is ageing on the shelf, and how much of that is money we are
never getting back.

> **This is a demo with generated data.** Every figure comes from the simulated
> dataset in [`seed/`](seed). No customer system is connected — see
> [`docs/INTEGRATIONS.md`](docs/INTEGRATIONS.md).

## Run it

```bash
npm install
npm run demo
```

That seeds a local SQLite database if there is not one, starts the dev server,
and prints the sign-in password. Open http://localhost:3000.

Sign in as any of the seeded people — the sign-in page lists them. They have
genuinely different access: a branch manager sees their branch, a regional
manager sees their region, and only roles with `cost.view` receive cost and
margin at all. The server removes what a reader may not see before the payload
leaves it, so switching roles changes the data, not just the chrome.

```bash
npm run demo -- --reset     # rebuild the dataset
npm run demo -- --small     # 400 parts instead of 3,500, much faster
```

## The commands

| Command | What it does |
|---|---|
| `npm run demo` | Seed if needed, then start the dev server |
| `npm run dev` | Dev server only |
| `npm run build` | Contrast gate, then the Next.js build. Fails if either fails |
| `npm test` | 73 tests — domain maths, the engine, SQL portability |
| `npm run typecheck` | `tsc --noEmit`, strict |
| `npm run seed` | Rebuild the local dataset |
| `npm run seed:neon` | Seed the hosted Neon database (reads `.env.local` and `.env.neon`) |
| `npm run engine` | The engine alone, no Next.js, on `:7801` |
| `npm run docs:api` | Regenerate `docs/API-CONTRACT.md` from the routes |
| `npm run check:contrast` | The colour-contrast gate on its own |

## Deploying

The project is on Vercel with a Neon Postgres database.

**Environment variables** — set these in the Vercel project. Names and notes
are in [`.env.example`](.env.example).

| Name | Required | What it is |
|---|---|---|
| `DATABASE_URL` | yes, in production | The Neon connection string. Vercel's Neon integration writes it for you. Unset, the app uses a local SQLite file |
| `PF_SECRET_KEY` | yes, in production | 32+ random bytes. Encrypts integration credentials at rest. Without it, secrets do not survive a restart |
| `PF_DEMO_PASSWORD` | demo only | The password every seeded person signs in with. Set it *before* seeding so the two agree |

**Seeding the hosted database**, from a machine with the connection string in
`.env.neon` — not `.env.local`, which Next.js loads automatically and which
would point your dev server at the hosted database:

```bash
npm run seed:neon -- --reset
```

That uses the `medium` profile — 1,100 parts and 24 months of history, enough
that every page has real data and small enough to load quickly over a network.
It refuses to run if `DATABASE_URL` is missing, rather than silently seeding a
local file and reporting success.

`vercel env pull .env.local` copies the variables down from the project — but
the Neon credentials come back as `[SENSITIVE]`, so take the connection string
from the Neon console and put it in `.env.neon`.

**Region.** `vercel.json` pins the functions to `sin1`, because the Neon
database is in `ap-southeast-1`. Without it every query crosses an ocean:
`quality/score` measured 11.1s before and 1.05s after. If the database moves,
move this too.

## How it is put together

```
app/                 Next.js App Router pages. They compose; they do not style
components/sx/       The UI kit. Everything a page renders comes from here
components/dashboard/ Shell — sidebar, topbar, freshness strip, mobile nav
lib/sx/              The client side of the gateway, hooks, formatting
lib/domain/          The maths. Pure functions, no database, properly tested
server/gateway.ts    The one data gateway
server/modules/      39 modules, 184 routes. Plain TypeScript, no Next.js
server/standalone.ts The same modules served without Next.js — the proof
server/schema.sql    60 tables, one portable SQL subset
seed/                The dataset simulator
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

`node:sqlite` locally, Neon Postgres in production, behind one async `Querier`
interface. The schema is written in a portable subset with `{{PK}}`, `{{NUM}}`
and `{{INT}}` markers rendered per dialect, and
[`server/guard.test.ts`](server/guard.test.ts) fails the build on SQL that only
one of them accepts. Placeholders are translated `?` → `$n` for Postgres.

This was proved, not assumed: the whole schema, the seeder and all 17 engine
tests were run against a real Postgres server before deploying.

It was not enough. Postgres returns `BIGINT` and `NUMERIC` as strings and
SQLite returns numbers, so `leadDays + coverDays` was 44 locally and `"1430"`
in production — every route answered 200 and the reorder sheet advised 13.5
million units. `openPostgres()` now parses those types as numbers, and a test
asserts both backends hand back the same JS types. Run it with a scratch
Postgres: `PF_TEST_PG_URL=postgresql://... npm test`.

## What to read next

| Document | What is in it |
|---|---|
| [docs/API-CONTRACT.md](docs/API-CONTRACT.md) | Every route, and the rules all of them follow. Generated |
| [docs/DOMAIN.md](docs/DOMAIN.md) | The forecasting, safety stock and service maths, and the decisions behind them |
| [docs/UI-KIT.md](docs/UI-KIT.md) | The components, and the four rules they enforce |
| [docs/DESIGN-TOKENS.md](docs/DESIGN-TOKENS.md) | The theme, and the contrast gate that keeps it honest |
| [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) | Why nothing is connected yet, and what adding a connector takes |
| [docs/BUILD-REPORT.md](docs/BUILD-REPORT.md) | What was built, what was not, and every assumption |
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
