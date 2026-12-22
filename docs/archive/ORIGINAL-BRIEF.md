# Build brief — "PartsControl": a spare-parts supply & sales control platform (demo build)

**This whole document is the prompt.** Paste it to the coding agent as-is. It is self-contained: it describes the product to build, the exact design system, every page, every rule, the data model, the integrations and the demo dataset. Do not ask the user to re-explain any of it.

---

## 0. Your role and mission

You are building a **complete, demo-ready web application** called **PartsControl** (working name — the brand is runtime-configurable, see §3.1).

It is a **supply-chain and sales control platform for a spare-parts distributor** — a company that imports and distributes vehicle/equipment spare parts, holds them in a central distribution centre and regional depots, and sells them over branch counters, to trade accounts (workshops, garages, fleets, dealers) and to retail chains.

It answers six questions:

1. Where is every part, right now?
2. What is selling, to whom, and for which vehicles?
3. What should we reorder, how much, by when, and by which shipping mode?
4. Where are we losing sales — empty bins, lost counter requests, obsolete parts?
5. Which customers are at risk, under-ordering, or over their credit limit?
6. How trustworthy are the numbers?

**The deliverable is a demo**: it must run end to end on one command against a **synthetic seeded dataset**, with every page populated, every state (loading / refreshing / error / empty / data) reachable, and nothing hard-coded or faked in a way that would have to be torn out later. It is built as the real product with a swappable data layer, not as a clickable mockup.

### Hard rules — these are non-negotiable and apply to every single file you write

1. **Unknown is `null`, never `0`.** A missing number renders as `—` or "Needs data" with a reason. Never substitute a zero, an average or a guess for a figure you do not have. If a whole panel cannot be computed, return `{ available: false, reason: "<plain sentence>" }` and show that sentence.
2. **Every figure that can go stale carries `asOf` (ISO date) and `source`**, and renders an as-of chip.
3. **Plain language everywhere.** Non-technical users. Errors say what to do ("Choose a branch first"), not what broke. Labels say "weeks of stock left", not "DOC". Where a term of art is unavoidable, it gets a `?` tooltip and an entry in the glossary page.
4. **One `<h1>` per page**, rendered by `PageHeader`. Nothing else.
5. **Phone first (390 px).** No horizontal page scroll anywhere, tap targets ≥ 44 px, tables become cards on phones.
6. **Colour is never the only signal.** Status = word + icon + colour. Charts = legend + dash/marker + a "Show as table" toggle.
7. **Use the kit, not a recipe.** Every panel is `Card` / `ChartCard` / `.sx-card`. Never re-type `rounded-xl border bg-white`. Never hard-code a hex that has a token.
8. **Permissions are enforced on the server, not only in the UI.** Hiding a button is not security. The data layer refuses forbidden reads and writes and strips cost fields.
9. **Nothing invented in the demo data is presented as real.** The company name starts with `DEMO` and a "Demo data" banner shows in the shell.
10. **No new runtime dependency** beyond the list in §2 without stating the reason in your build report.

---

## 1. What already exists (the source product you are porting)

This brief is derived from a working, deployed product in an adjacent domain: a supply-chain control platform for a consumer-electronics accessories brand selling through retailers across the GCC. It has 32 menu pages, 20 permissions, 8 roles, 230 settings, 34 data-quality checks, 11 KPIs, 8 priority lists, 38 AI tools, 18 background jobs, and a Next.js + Node/SQLite split.

**You are rebuilding that product for spare parts.** Same shape, same design, same discipline — different domain. §5 gives you the exact domain translation. Where this brief says "the same as the source product", it means: same interaction, same component, same five states, new nouns.

---

## 2. Tech stack, repo layout and how it runs

### Stack (use exactly this)

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript strict |
| Styling | Tailwind CSS v4 (`@import "tailwindcss"` + `@theme inline`), CSS custom properties for all tokens |
| Charts | Recharts 3 |
| Icons | lucide-react (only) |
| Client state | zustand (session/profile, UI prefs, toasts) |
| Server data | Route handlers under `/app/api/*` reading a seeded SQLite file via `node:sqlite` (Node ≥ 22.13), **no ORM, no query builder** |
| Fonts | System stack. `Inter, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`. **No network fonts.** |

**Do not add:** a component library (no shadcn/MUI/Chakra), a date library, a CSS-in-JS runtime, a state machine library, a chart library other than Recharts, or an auth SaaS. Everything in §3 is hand-built once and reused.

### Repo layout

```
app/
  layout.tsx                 # fonts, tokens on <html>, ToastHost, brand from settings
  globals.css                # ALL design tokens (§3)
  login/ forgot-password/ set-password/
  dashboard/
    layout.tsx               # the shell: sidebar + topbar + mobile nav + AI button
    page.tsx                 # Today
    <one folder per page in §6>
  api/
    data/[...path]/route.ts  # the single data gateway (see "Data layer" below)
components/
  sx/                        # THE UI KIT (§3.4) — barrel export from components/sx/index.ts
  dashboard/                 # Sidebar, Topbar, MobileNav, NotificationBell, UserMenu, AskAI
  <one folder per feature area>
lib/
  sx/
    api.ts hooks.ts me.ts format.ts constants.ts links.ts toast.ts config.ts brand.ts
  nav.ts                     # the menu definition, permission-driven
  domain/                    # pure functions: forecast, reorder, fill rate, ageing, classes
server/
  db.ts                      # node:sqlite open + migrate
  schema.sql
  modules/                   # one file per domain module, mirrors §6 pages
  rbac.ts                    # permission + scope + cost-redaction middleware
  audit.ts
seed/
  generate.ts                # the synthetic dataset builder (§12)
  catalogue.ts fitment.ts network.ts customers.ts demand.ts supply.ts people.ts
docs/
  DESIGN-TOKENS.md  UI-KIT.md  API-CONTRACT.md  DOMAIN.md  INTEGRATIONS.md
scripts/
  demo.mjs                   # one-command demo launcher
  check-contrast.mjs         # fails the build if any token pair drops below WCAG
```

### Data layer — the one architectural decision that matters

Pages **never** call `fetch` directly and never import from `server/`. They call `useSx<T>(path, params, opts)`. That hook hits **one** gateway route, `/api/data/<path>`, which dispatches to a module in `server/modules/`.

This means the entire product can later be re-pointed at a separate engine service by changing one file (`lib/sx/api.ts`), and the demo runs with no second process. **Build it this way from the first commit.**

> **The engine is the other half of this product and has its own rules — read §16 before writing anything under `server/`.** It is dependency-free Node over one SQLite file per company, it is the authority on permissions, scope and cost redaction, and it must stay runnable without Next.js present.

```ts
// lib/sx/api.ts — the only place that knows the transport
sxGet<T>(path, params?, { signal? })        // GET  /api/data/<path>?<params>
sxSend<T>(method, path, body?, { idempotencyKey?: string | true, params? })
sxUpload<T>(path, file, params?)            // raw body + x-filename header, 20 MB cap
sxUrl(path, params?)                        // for <a href download>
// Errors are SxError: { code, status, message (plain), details? }
// code ∈ offline | signin | forbidden | missing | unavailable | conflict | toobig | busy | invalid | server
```

```ts
// lib/sx/hooks.ts
const { data, error, loading, refreshing, refresh } = useSx<T>(path | null, params?, { poll?: number; enabled?: boolean });
// loading  = true only while there is NO data at all
// refreshing = true while data is on screen and a new answer is coming
// de-dupes identical in-flight requests, aborts on unmount of the last consumer,
// keeps the previous data while a new URL loads, keeps last-good data if a refresh fails
mutateSx(prefix)   // re-fetch every mounted hook whose path starts with prefix
clearSxCache()
```

**Params rules:** `undefined`, `null` and `""` are dropped; booleans become `1`/`0`; arrays join with commas.
**Response rules:** camelCase, ISO dates (`YYYY-MM-DD`), months `YYYY-MM`, timestamps epoch ms, numbers as numbers (never strings), lists as `{ rows, total }`, pagination `limit` (default 50, max 500) + `offset`.
**Write rules:** every write route has an audited `action` name and a `target`; creates accept `idempotencyKey: true` so a retried tap cannot double-create.

### Running it

```bash
npm run demo        # builds the synthetic dataset (first run), starts the app, prints the sign-in details
npm run demo -- --reset --small --seed 7
```

- `--reset` rebuilds `.local/demo/*` from scratch. `--small` = fast profile (6 branches, 400 parts, still 24 months). `--seed N` = different random numbers; default is fixed so everyone sees the same company.
- Everything the launcher creates lives in `.local/` and is git-ignored. Secrets are generated per machine, mode 0600, never printed, never committed.
- The demo binds to `127.0.0.1`.

---

## 3. The design system — build this first, before any page

The look is **gold-and-white**: ivory page, white cards, warm charcoal text, **one** gold accent, status colours only for status. Calm, dense, data-first. Light theme only (no dark theme).

### 3.1 Tokens — put these in `app/globals.css` verbatim

The three `--brand*` values are written onto `<html>` **at request time** from the company's branding setting, and every other gold token derives from them with `color-mix`. One owner changing their brand colour re-skins the chrome, the buttons and the Recharts SVGs with **no rebuild**.

```css
:root {
  color-scheme: light;
  --brand: #B79B65;        /* brand gold: logo chip, avatars, light washes */
  --brand-ink: #1C1A16;    /* the ONLY text colour allowed on --brand (6.5:1) */
  --brand-deep: #7A6230;   /* gold as text/links/icons on white (5.7:1) */
}
:root, .sx-brand-scope {
  --brand-soft:   color-mix(in srgb, var(--brand) 20%, white);
  --primary:      var(--brand-deep);                                   /* primary fill: buttons, selected toggles, single-series charts */
  --primary-deep: color-mix(in srgb, var(--brand-deep) 76%, black);    /* hover / pressed */
  --primary-soft: color-mix(in srgb, var(--brand) 16%, white);         /* done step, empty-state icon wash */
  --hero:    linear-gradient(125deg, color-mix(in srgb, var(--brand) 22%, white), color-mix(in srgb, var(--brand) 40%, white));
  --sidebar: linear-gradient(180deg, var(--surface), color-mix(in srgb, var(--brand) 8%, var(--surface)));
  --gold-light: color-mix(in srgb, var(--brand) 42%, white);           /* active nav item background, ink text on it */
  --gold-pale:  var(--brand-deep);                                     /* gold icons/text on the chrome */
}
:root {
  --paper:   #FAF8F4;   /* page background, ivory */
  --surface: #FFFDF9;   /* cards, inputs, popovers */
  --cream:   #F3EDE2;   /* neutral wash: neutral chips, progress track, secondary hover */
  --header-wash: linear-gradient(115deg, #FFFDF9, #F0EADF);
  --line:        #E5DFD3;   /* hairlines: cards, rows, panel heads — decoration only */
  --line-strong: #8A8372;   /* control borders: inputs, secondary buttons (3.7:1, WCAG 1.4.11 needs 3:1) */
  --text:  #23211D;     /* body, warm charcoal, 15.2:1 on paper */
  --muted: #6B665C;     /* secondary text, 5.4:1 on paper */
  --good: #17623D;  --warn: #A86A0A;  --bad: #B42318;  --info: #2F5D8A;
  --good-soft: #DFF3E6;  --good-ink: color-mix(in srgb, var(--good) 92%, black);
  --warn-soft: color-mix(in srgb, var(--warn) 11%, white);  --warn-ink: color-mix(in srgb, var(--warn) 85%, black);
  --bad-soft:  #FDE7E7;  --bad-ink:  color-mix(in srgb, var(--bad) 90%, black);
  --info-soft: color-mix(in srgb, var(--info) 11%, white);  --info-ink: color-mix(in srgb, var(--info) 85%, black);
  --radius-card: 12px;
  --shadow-card: 0 3px 10px rgb(47 36 23 / 0.03), 0 1px 2px rgb(47 36 23 / 0.04);
  --shadow-pop:  0 12px 32px rgb(32 37 31 / 0.16);
  --font-sans: Inter, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
```

Expose every token to Tailwind with `@theme inline` (`--color-paper`, `--color-surface`, `--color-line`, `--color-line-strong`, `--color-ink`, `--color-muted`, `--color-primary`, `--color-good|warn|bad|info` + `-soft` + `-ink`, `--color-brand`, `--color-on-brand`, `--color-brand-deep`, `--color-gold-light`, `--color-gold-pale`, `--color-cream`, `--shadow-card`, `--shadow-pop`) so pages write `bg-paper`, `text-muted`, `border-line`, `bg-primary`.

**Contrast rules you must not break** (`scripts/check-contrast.mjs` asserts them in CI):
- **Never white text on `--brand`** — it is 2.7:1. Use `text-on-brand` (ink).
- Gold as text on white is **always** `--brand-deep`.
- `--warn` is 4.4:1 — fine for icons and dots, **never** for small text. Warn text uses `--warn-ink`.
- Primary buttons are `--primary` with white text (5.8:1).

### 3.2 Surfaces, helpers and motion (also `globals.css`, in `@layer components`)

```css
.sx-card    { border:1px solid var(--line); border-radius:var(--radius-card); background:var(--surface); box-shadow:var(--shadow-card); }
.sx-hero    { background:var(--hero); color:var(--text); border-color:var(--gold-light); /* re-scopes --muted and the status inks darker so they stay ≥4.5:1 on gold */ }
.sx-sidebar { background:var(--sidebar); }
.sx-header-wash { background:var(--header-wash); }
```

- `.sx-focus:focus-visible` → `outline: 2px solid var(--brand-deep); outline-offset: 2px`. Put it on **everything** focusable.
- `.sx-tabular` → `font-variant-numeric: tabular-nums`. On every number in a table or KPI.
- `.sx-skeleton` → the shimmer gradient. Skeletons are shaped like the final layout; **no spinners in the middle of content**.
- `.sx-loading-bar` → a 2 px indeterminate bar pinned to a card's top edge for "refreshing". It takes no layout space, so nothing moves and the data stays readable. Its final keyframe is a steady full bar so it degrades to a quiet marker under `prefers-reduced-motion`.
- `.sx-scroll-x` → a sideways-scrolling box that shows a soft shadow only on the side that actually has more content.
- Dialogs use the **native `<dialog>`** element (free focus trap, Escape, inert background, top layer). `.sx-drawer` = bottom sheet on phones / right panel (34 rem, `wide` 52 rem) from `md`. `.sx-modal` = centred. Toasts live in the top layer via `popover` so they stay above an open drawer.
- Honour `prefers-reduced-motion: reduce` globally — one rule that kills animation duration and scroll-behavior.

### 3.3 Type and spacing

| Thing | Spec |
|---|---|
| Body | 14 px / 1.5 |
| Page title (`PageHeader` h1) | 30 px / 1.2, bold, tracking −0.8 px (24 px on a phone) |
| Page subtitle | 13 px, muted |
| Panel / card title | 17 px semibold, tracking −0.2 px, over a hairline, 12 px below it |
| Secondary text | 12–13 px muted |
| Field label | 12 px semibold |
| Table cells / headers | 13 px cells, 12 px semibold ink headers |
| Chips | 11 px, weight 550, padding 4 px × 9 px, rounded-full |
| Spacing scale | 4 / 8 / 12 / 16 / 24 / 32 / 48 |
| Card padding | 16 px · grid gap 16 px · card radius 12 px |
| Inputs & selects | 40 px tall (44 px on phones), 8 px radius |

### 3.4 The UI kit — `components/sx/`, barrel-exported

Build **all** of these before building pages. Each must render correctly in every state and at 390 px. Ship a `/dashboard/_ui-kit` page (development only; 404 in production) that shows every component in every state.

**Layout**
- `PageHeader` `{ title; subtitle?; actions?; breadcrumbs?; meta?; oneLineSubtitle? }` — the page's one h1. `meta` (as-of chip, count) and `actions` group on the right; on phones they drop under the title full-width.
- `Card` `{ title?; subtitle?; meta?; actions?; footer?; padding?: "none"|"sm"|"md" }` and `PanelHead` (that header alone, so hand-laid panels line up with Cards). **Never nest cards.** `padding="none"` for edge-to-edge tables. The as-of chip goes in `meta`, never in `actions`. When a panel is narrow, actions drop under the subtitle as a group and wrap inside the panel, never past its edge.
- `Section` `{ title; description?; actions? }` — a titled block with no border, between cards.
- `Stat` `{ label; value: ReactNode|null; unit?; icon?; delta?: {pct, vs}; deltaGood?: "up"|"down"; status?; help?; href?; asOf?; source?; loading? }` — the KPI tile: optional gold icon, semibold label, big bold tabular figure, trend line with a trend icon, as-of chip, "See details" pinned to the bottom. Tiles in a row stretch to equal height. `value: null` → "Needs data". `help` is a `?` popover whose tap never follows the tile's `href`.
- `AsOfChip` `{ asOf?; source?; cadence?: "daily"|"monthly"|"file"; label?; sourceName?; showStatus?; state? }` — "as of 30 Sep · ERP". Green fresh / amber getting old / red out of date / grey "no data yet"; the icon and screen-reader text repeat the state. `cadence` sets the thresholds: `daily` fresh ≤2 d, stale >7 d; `monthly` fresh ≤45 d, stale >75 d; `file` fresh ≤30 d, stale >90 d. A server-supplied `state` always wins, so a card and the page's freshness strip can never disagree.
- `HelpTip` — a `?` that explains a number. Mouse hover shows it while the pointer stays; click/tap/Enter pins it until Escape or a second press. Nudged back inside the viewport near an edge. Its click never reaches a clickable row behind it.
- `Money / Units / Weeks / Pct` — formatter spans that render `—` with a "No data yet" tooltip for `null`.

**Tables and lists**
- `DataTable<T>` `{ caption; columns: Column<T>[]; rows?; rowKey; loading; refreshing; error; onRetry; rowHref?; empty?: {title, description}; pageSize?; maxHeight? }`. Desktop: a real `<table>` in its own scroll box (default 70 vh) with a sticky header; sortable headers are buttons with `aria-sort`; numbers right-aligned and tabular. Phone: **one card per row**, laid out by `column.priority`, with a "Sort by" select when any column sorts. The table and its scroll box are `position: relative; overflow: hidden` so screen-reader-only text can never make the page scroll sideways.
- `StatusPill` `{ kind?; status?; tone?; label? }` — `<StatusPill kind="stock" status="low" />` looks up word + tone ("Running low", warn). Always word + icon + colour. `Badge` is the same without the lookup. `SeverityDot` uses **shape** per severity (square / triangle / circle / ring).
- `Sparkline` `{ points: (number|null)[]; label (required); tone? }` — nulls leave gaps; <2 points renders `—`.
- `ProgressBar` `{ value: number|null; label; valueLabel?; tone? }`.
- `Timeline` `{ events: {id, at, actor?, title, detail?, tone?, icon?}[]; max? = 8 }` — "Show N more" past `max`.
- `KeyValueList` / `KeyValueRow` `{ label; help?; mono?; action? }` — label left, value right on desktop, stacked on phones.

**Controls**
- `Button` `{ variant: "primary"|"secondary"|"ghost"|"danger"; size: "sm"|"md"|"lg"; icon?; iconRight?; loading?; full?; href? }`. Primary = `--primary` fill, white text. Secondary = surface + `line-strong` border. Ghost = gold text. **One primary button per screen.** Every size ≥ 44 px tall on phones. Export `buttonClass()` and `toggleClass(on, size)` for hand-rolled elements.
- `TextField`, `SelectField` (native picker on phones), `Field` (wraps your own control), `NumberField` (accepts `1.5` and `1,5`, keeps `1.` as typed, arrow keys step, unit sits inside the box, `null` when empty → "fix before saving", decimal keypad on phones), `Toggle` (`role="switch"`, state also written as "On"/"Off", whole row is the target), `ColorField` (hex + swatch + live contrast readout), `SecretField` (`hasValue` from the server; `undefined` = leave alone, `""` = remove on save, text = replace; shows "Saved (hidden for safety)" with Replace / Clear).
- `Segmented` `{ options: {value,label,icon?,count?}[]; value; onChange; ariaLabel; size? }` — arrow-key roving focus; selected pill is `--primary` with white text.
- `SearchBox` `{ onSearch; defaultValue?; delay = 300 }` — debounced, Enter searches immediately, Escape and X clear.
- `FilterBar` `{ children; onReset? }` — the filter card. One wrapping row, stacked on phones. `onReset` adds "Clear filters" **only when something is filtered**. Never nested inside another card.
- `Tabs` `{ tabs: {key,label,count?,icon?,hidden?}[]; ariaLabel; param = "tab"; children: (active) => ReactNode }` — **the active tab lives in the URL** so refresh, back and shared links work; the default tab writes no param. On phones the strip scrolls sideways, the page does not.
- `ReorderList` — Up/Down buttons on every row (no dragging required), focus stays on the button just used, each move is announced ("Air freight moved to position 1 of 3"); optional mouse drag by a handle, hidden on touch.
- `CopyButton` — clipboard API with a legacy fallback, becomes a tick for 2 s, and if both fail says so and tells the person to copy by hand.

**States**
- `EmptyState` `{ icon?; title; description?; action?; secondaryAction?; compact? }` — say what it means **and** what to do next. Distinguish "needs data" (a `null` figure) from "no results for these filters".
- `ErrorState` `{ title?; message?; onRetry?; retrying? }` — message comes from `SxError.message` (already plain). Auto-retry every 30 s behind the button.
- `Skeleton` / `SkeletonLines`.
- `RequirePermission` `{ perm; children }` — a "You don't have access" empty state for people without it, a skeleton while access loads.

**Overlays**
- `Drawer` `{ open; onClose; title; description?; footer?; wide? }` — record details and long forms. Right panel on desktop, bottom sheet (≤92 vh, scrolls inside, footer buttons stacked and padded for the home indicator) on phones.
- `Modal` — short decisions and small forms only.
- `ConfirmDialog` `{ title; message; confirmLabel; tone?: "default"|"danger"; onConfirm (may be async) }` — the button **names the action** ("Delete customer"), shows a spinner while running, and shows a failure inside the dialog.
- `ConfirmTextDialog` — for the genuinely destructive: the button stays disabled until the person types the word (default `DELETE`, case-insensitive).
- `ToastHost` mounted once in the root layout; `toast.success/error/info(msg, { action? })`. Toasts are for confirmations and for failures that need no decision. **Anything the person must act on is inline** (`ErrorState`, a field error) or a `ConfirmDialog`.

**Charts**
- `ChartCard` `{ title; subtitle?; asOf?; source?; actions?; legend?; legendKind?: "line"|"swatch"; table?; summary?; loading?; error?; onRetry?; empty?; height = 280; children }`. A legend is **always** drawn for ≥2 series. `table` adds the **Show as table** toggle (build it with `tableFromSeries(...)`). `summary` is one sentence for screen readers ("Counter sales fell 12% in September"). The chart sits at the bottom of the card so two cards side by side share an x-axis baseline.
- `SxLineChart` / `SxBarChart` / `SxAreaChart` `{ data; xKey; series: {key,label,color?,dash?,marker?}[]; format?; xFormat?; stacked? }`.
- **Palette:** one series = `--primary`. Several = a fixed 8-slot earth-tone palette (green, gold, slate blue, teal, terracotta, rose, lavender, plum) validated for colour-blind readers (neighbours ΔE ≥ 13 under protanopia/deuteranopia, ≥ 15 with full colour vision, every slot ≥ 3:1 on surface and paper). **Fixed order: an entity keeps the same slot in every chart on every page.** Max 8; fold the rest into "Other". Line series also take dash patterns by position.
- `null` points leave gaps — never connect through missing data.
- One tick format per axis: once the axis can reach 10,000, **every** tick is compact ("5K", "10K"), never "5,000" beside "10K".
- Tooltips open on **tap** on touch screens, hover on a mouse.
- For anything bespoke, write Recharts inside `<ChartFrame height={280}>` using the shared `AXIS_PROPS`, `GRID_PROPS`, `CHART_MARGIN`, `SxTooltip`, `seriesColor(i)`, `DASHES`.

**Files**
- `FileDropzone` `{ onFile; accept = [".csv",".xlsx",".xls"]; maxSizeMB = 20; busy? }` — drag-drop on desktop, "Tap to choose a file" on phones; validates type, size and emptiness **before** calling `onFile`, and says what is wrong in plain words.
- `UploadStepper` / `Stepper` `{ steps; current }` — numbered on desktop, "Step 2 of 4: Check" with a bar on phones.

### 3.5 The page recipe — every page is written this way

```tsx
"use client";
export default function Page() {
  return <RequirePermission perm="stock.view"><Inner /></RequirePermission>;
}

function Inner() {
  const { can, scoped, scopeLabel } = useAccess();      // who am I, what may I see
  const sp = useSearchParams();                          // ALL filters live in the URL
  const router = useRouter(); const pathname = usePathname();
  const q = sp.get("q") ?? "";
  const { data, error, loading, refreshing, refresh } =
    useSx<Resp>("stock/search", { q, limit: 50 }, { poll: 30_000 });

  const setParam = (k: string, v: string) => { /* router.replace, scroll:false */ };

  return (
    <>
      <PageHeader title="Where is my stock"
        subtitle={scoped ? `Showing: ${scopeLabel}` : "Every part, everywhere."}
        meta={<AsOfChip asOf={data?.asOf} source="erp" />} />
      <FilterBar onReset={q ? () => setParam("q", "") : undefined}>
        <SearchBox defaultValue={q} onSearch={(v) => setParam("q", v)}
          placeholder="Search by part number, name, barcode or vehicle" />
      </FilterBar>
      <DataTable caption="Parts" columns={cols} rows={data?.rows} rowKey={(r) => r.code}
        loading={loading} refreshing={refreshing} error={error} onRetry={() => void refresh()}
        rowHref={(r) => sxHref.stock({ sku: r.code })}
        empty={{ title: "No parts match", description: "Try a shorter search, or clear the filters." }}
        pageSize={25} />
    </>
  );
}
```

**Filters live in the URL.** Query names are a contract between pages, declared once in `lib/sx/links.ts`: `/stock?sku=`, `/shipments?ref=` (opens that shipment's drawer), `/tasks?id=` (opens that task's drawer), `/priority?list=`, `/data?tab=`, `/customers/<code>`, `/compare?dimension=&a=&b=`, `/trends?metric=&by=&from=&to=`, `/fitment?make=&model=&year=&engine=`. Server rows carry `link: { kind, ref, label, href }`; render with `safeHref(row.link)` which accepts **only same-site paths**.

**Polling:** `{ poll: 30_000 }` re-fetches every 30 s while the tab is visible and immediately when it becomes visible again. Use it for Today, tasks, shipments, counter lists. **Never poll heavy reports.**

**Writes:**
```tsx
const complete = async () => {
  setBusy(true);
  try { await sxSend("PUT", "tasks", { id, action: "complete", note });
        toast.success("Task completed"); mutateSx("tasks"); onClose(); }
  catch (e) { toast.error(errorMessage(e)); }
  finally { setBusy(false); }
};
```

**Formatters** (`lib/sx/format.ts`, all return `—` for `null`/`undefined`/`NaN`): `formatUnits` (`12,345`, compact `12.3K`), `formatNumber`, `formatMoney` (currency-aware decimals: 3 for KWD/BHD/OMR, 0 for JPY, else 2), `formatPct`, `formatWeeks` (`3.2 weeks`, `1 week`, `52+ weeks`), `formatDateShort` (`30 Sep`, adds the year if not this year), `formatDate`, `formatMonth`, `relativeTime` (`just now`, `5 min ago`, `3 h ago`, `yesterday`, `4 days ago`, then the date), `daysFromNow`, `formatBytes`, `freshness(asOf, source, cadence)`, `asOfLabel`, `sourceLabel`.

### 3.6 Accessibility floor (not optional)

- Every interactive element reachable and operable by keyboard, with the `.sx-focus` ring visible.
- One `h1` per page; headings never skip a level.
- Every chart has a text alternative (`summary`) **and** a "Show as table" toggle.
- Status is word + icon + colour; severity also varies by shape.
- `aria-live="polite"` for toasts, row-count changes after a filter, and step changes in a wizard.
- Skip-to-content link in the shell.
- `prefers-reduced-motion` honoured.
- Minimum contrast enforced by `scripts/check-contrast.mjs` in CI.

---

## 4. The shell — `app/dashboard/layout.tsx`

**Sidebar** (desktop, `.sx-sidebar`, 240 px; 68 px icon rail on tablets 768–1023 px and whenever the person collapses it)
- Six collapsible sections: **Overview · Stock · Customers · Insights · Data · Admin** (Admin collapsed by default).
- Items the person's role cannot use are **hidden**, not disabled. The menu is built from `lib/nav.ts` by filtering on permissions.
- Active item: `bg-gold-light` + semibold ink. Inactive icons: `text-gold-pale`. Rows ≥ 38 px, 13 px label, 17 px icon at stroke 1.8.
- On the icon rail, hovering or focusing an icon shows a tooltip drawn **outside** the scrolling list (fixed-position, at the icon's height) so it is never clipped.
- Section headers are `<button aria-expanded aria-controls>`; open state persists per person.
- Loading shows 7 skeleton rows; a failure shows "We couldn't load your menu" + Try again (an icon with a tooltip on the rail).

**Phone navigation** — a bottom bar with **Today · Tasks · Stock · Customers**, plus **More**, which opens a sheet with every section, My account, Install the app and Sign out. Safe-area padding at the bottom.

**Top bar** (`.sx-header-wash`, 72 px) — company name + product name, a notice when a background refresh failed ("Showing saved data. Retry"), the notifications bell, and the account menu.

**Notifications bell** — unread count, polls every 30 s. Kinds: assigned, reassigned, comment, completed, due soon, overdue, KPI, order approved. Tapping one opens the linked record via `safeHref`. "Mark all read".

**Account menu** — name, role, "Showing: <scope>", My account, Install the app, Sign out. Signing out clears the `useSx` cache, permissions and live snapshot.

**Ask AI** — a floating button that opens a chat with an in-app analyst.
- It reads data **with the signed-in person's own access and scope** and **never changes anything**.
- Each data look-up is shown live while it runs.
- Answers are formatted, with tables and lists.
- Every answer footer shows the model, the estimated cost, the number of look-ups and the elapsed time.
- Starter questions are offered; "Use this page as context" lets it answer about the page you are on.
- Recent chats are private to the person and deletable.
- With no API key configured it shows admins a pointer to Settings → AI assistant; everyone else sees "Not set up yet".
- **For the demo:** build the full UI, the tool-call protocol and the audit trail, and ship a deterministic **offline answerer** that runs the same read-only tools against the seeded data for a fixed set of starter questions. Swapping in a real model must be a config change, not a rewrite.

**AI insights strip** — under the title of every page: 3–5 suggested actions for that page **and its current filters**. Saved insights show instantly and cost nothing; Generate / Refresh / Ask a follow-up. Shared only between people with identical access.

**Everywhere else** — loading skeletons shaped like the final layout, error screens with Retry (auto-retrying every 30 s), an offline page, installable as a PWA (manifest + service worker + "Add to home screen" help card), a two-step-required mode where only the Account page opens until it is set up, and a **"Demo data"** banner whenever the company name starts with `DEMO`.

---

## 5. The domain — spare parts

### 5.1 The translation table (source product → this one)

| Source product | PartsControl | Note |
|---|---|---|
| Product (SKU) | **Part** | identified by part number, not just a code |
| Product group | **Part group** (Filters, Brakes, Engine, Electrical, Suspension…) | §5.3 |
| Product family | **Brand / line** (OEM, OES, aftermarket brand) | |
| Retailer | **Customer account** (workshop, garage, fleet, dealer, retail chain) | |
| Retailer branch | **Customer site** *and* **own branch counter** — two distinct entities now | §5.2 |
| Main warehouse (hub) | **Central distribution centre (CDC)** | |
| Country warehouse | **Regional depot** | |
| Sell-in (to retailer) | **Sales to trade accounts** (invoiced) | |
| Sell-out (to shopper) | **Counter / workshop sales** (what actually left the shelf) | |
| Sell-through % | **Stock turn / sell-through** | |
| NISR (retailer in-stock rate) | **Fill rate** — off-the-shelf availability, first-pick | the headline KPI |
| MPQ (display minimum) | **Minimum shelf stock / Mandatory stocking list (MSL)** | |
| Product grade A*/A/B/C/D | **Movement class** A/B/C/D/N by demand hits | §5.5 |
| Lifecycle: new/active/discontinued | **Supersession status**: current · superseded · obsolete · NLA (no longer available) | §5.4 |
| Air freight | **VOR / emergency order** (vehicle-off-road) | same decision logic, new name |
| Missed sales (estimated) | **Lost sales** — both *estimated* (as before) **and** *recorded at the counter* | §5.6, new |
| Dead stock / ageing | **Excess & obsolete (E&O)** with a provision value | |
| Returns | **Returns, split three ways**: wrong-part return · warranty claim · **core return** (surchargeable unit) | §5.7, new |
| Branch map | **Network map**: depots, branches, customer sites | |
| Expected orders | **Expected reorders** from trade accounts | |
| Tally connector | **ERP connector** (vendor TBC) | §11 |
| SNS retailer reports | **Wisdom CRM connector** + CSV/Excel import | §11 |

### 5.2 Entities

```
Part            partNo, name, group, subGroup, brand, oemRefs[], barcode, unit (EA/SET/L/KG),
                pack (inner/outer), weightKg, volumeM3, hazmat?, supplierCode,
                listPrice, tradePrice, cost?, coreCharge?, status (§5.4), supersededBy?, supersedes[],
                movementClass (§5.5), launchedOn?, obsoletedOn?, productionDays?, imageUrl?
Fitment         partNo × vehicle (make, model, variant, yearFrom, yearTo, engineCode, bodyType)
Vehicle         make, model, variant, yearFrom, yearTo, engineCode, fuel, parcCount? (local population)
Supplier        code, name, country, usualMode, leadTimes per mode, terms, minOrderValue, contacts
Location        kind: cdc | depot | branch | van | internal(damage|core|warranty|packing)
                code, name, region, city, lat/lng, currency, timezone, isHub, trackedBalance
Customer        code, name, type (workshop|garage|fleet|dealer|retail_chain|counter_cash),
                tier (A/B/C), region, owner (account manager), creditLimit?, creditUsed?, terms,
                status, contacts[], sites[], crmId?, erpId?
Movement        date, partNo, location, kind (receipt|issue|sale|return|transfer|adjust|core|warranty),
                qty (signed), value?, customer?, ref, source (erp|crm|file|manual)
StockLine       partNo × location: onHand, onOrder, allocated, countedOn, minShelf?, maxShelf?
Order/Shipment  ref, supplier, mode, stage, orderedOn, shipOn, eta, receivedOn, lines[], freight?
LostSale        date, partNo (or free-text request), location, qtyRequested, reason
                (no_stock | not_stocked | no_fitment_match | price | lead_time), customer?, capturedBy
Task / KPI      as in the source product
```

**Important modelling note.** Unlike the source product, this company **owns its branches**. So:
- Own locations (CDC, depots, branches, vans) hold **our** stock and are what fill rate, ageing and replenishment are measured on.
- Customers **buy**; we track what they bought, when, how often, their credit and their expected next order. We do **not** hold stock at a customer unless a consignment flag is set on that customer (support the flag; default off).
- Keep both paths in the data model: a `Location` of kind `branch` and a `Customer` of type `retail_chain` with consignment on behave the same way for stock purposes. One code path, two configurations.

### 5.3 Part groups (seed these 18; rules match on name + OEM prefix, first match wins)

Filters · Brakes · Suspension & Steering · Engine & Timing · Transmission & Clutch · Cooling & Heating · Electrical & Sensors · Batteries · Ignition & Glow · Fuel System · Exhaust & Emissions · Body & Trim · Glass & Mirrors · Lighting · Wipers & Washers · Lubricants & Fluids · Tyres & Wheels · Consumables & Workshop

Each group carries its own production and transit days, its own default service level and its own ageing threshold — a brake disc and a litre of coolant do not age the same way.

### 5.4 Supersession status (replaces "lifecycle")

| Status | Rule |
|---|---|
| Current | the part to sell today |
| Superseded | replaced by `supersededBy`; stock still sellable; **demand and stock pool across the whole chain** |
| Obsolete | supplier has stopped it; sell down only |
| NLA | no longer available from anyone; stock is finite, price often rises |
| Upcoming | `launchedOn` in the future |

**Supersession chains are a first-class feature.** A part's availability, demand history, reorder quantity and fill rate must **follow the chain**: if A→B→C, then demand for A counts toward C, and stock of A, B and C is shown together with a clear "includes superseded" note. Every page that shows a part must show its chain and let you jump along it. Never silently merge — always label.

### 5.5 Movement class (replaces grades)

Classed on **demand hits** (number of separate demand lines), not units — this is the spare-parts way; one fleet order of 500 filters does not make a part fast-moving.

| Class | Rule (default, per location, last 12 months) |
|---|---|
| A | ≥ 12 hits/yr **and** in the top 50% of hits |
| B | ≥ 6 hits/yr |
| C | ≥ 2 hits/yr |
| D | 1 hit/yr |
| N | no demand (candidate for E&O) |

Thresholds and the window are settings. The **suggested** class sits beside the **typed** class; "Use suggested classes" copies them over, preview first, every run audited.

### 5.6 Lost sales — the spare-parts-specific addition

Two independent sources, always shown separately and never added together without a label:

1. **Recorded** — a counter person logs a request that could not be filled: part (or free text), quantity, reason, customer. This is a first-class entry screen (fast, phone-friendly, 3 fields and a save) and the single highest-value piece of data in the product.
2. **Estimated** — the statistical method from the source product: a part's expected demand at a location = that part's share of demand at comparable locations × this location's total demand; **lost = expected − actual** on lines that were out of stock or nearly out. With fewer than 2 comparable locations it reads **"Cannot be measured"**, never 0.

### 5.7 Returns — three kinds, never merged

| Kind | Meaning | Tracked |
|---|---|---|
| Wrong part / unwanted | customer returns a sellable part | restocking fee %, back to sellable stock |
| Warranty claim | part failed; claim raised on the supplier | claim status, credit expected, days open |
| Core return | the old unit returned against a surchargeable reman part | core charge, core due, core outstanding per customer |

"Core outstanding" (cores we are owed, by customer and by part) is its own report and its own priority list.

---

## 6. Every page

The sidebar order. Each heading gives the route and the permission(s) that reveal it. **Every page**: `PageHeader` with a `?` explainer, breadcrumbs, filters in the URL, the five states, an AI insights strip, and scope-limited data.

### Overview

#### `/dashboard` — **Today** · `dashboard.view`
Home. Refreshes every 30 s.
- **Header:** greeting, role, "Showing: <scope>", and a **data-freshness chip row** — one chip per source (ERP, CRM, Counter sales, Plan, Shipments) with its status and as-of date.
- **Customise:** each person turns panels on/off for themselves.
- **Filters:** Region · Branch · Customer.
- **Key figures:** 1–12 `Stat` cards, chosen per role in Settings → Dashboard. Each has a change vs last month, an as-of chip, "See details" and a `?`. Available figures:

| Group | Figures |
|---|---|
| Value | stock value *(needs cost.view)*, E&O provision *(cost.view)* |
| Selling | counter sales (hero card, with sparkline), sales to trade accounts, stock turn, returns rate, core outstanding |
| Availability | **fill rate** (the headline), lines lost today, parts below minimum shelf stock |
| Customers | customers with no order this month, customers needing attention, customers over credit limit |
| Reordering | parts at risk, reorder now, orders needing VOR, orders waiting for approval |
| Shipments | late shipments, arriving this week, units to receive |
| Tasks | overdue, my open, my overdue, due today |
| Data | data quality score (a ring) |

- **Panels:** sales by region (share / trend / table) · top customers (table / trends) · stock health by depot · returns vs sales · needs attention (priority lists) · my tasks (start, complete, reopen, assign) · in short (highlights) · received vs sold · where the stock is · shipments by stage · **lost sales today** · **fill rate by branch**.

#### `/dashboard/priority` — **Priority lists** · `dashboard.view` (+ each list's own permission)
Recalculated whenever data arrives. Each list: severity, search, 25 per page, and **Create task** which pre-fills the person, urgency and due date (urgent 1 day, high 3, normal 7, low 14) and **refuses to create a duplicate**.

| List | Columns | Permission |
|---|---|---|
| Reorder now | part, location, on hand, on order, suggested, runs out vs arrival by each mode, what to do | `replenishment.view` |
| Branch stock-out risk | branch, parts at risk, demand/month, worst parts | `sales.view` |
| Lost sales (recorded) | part, branch, requests, units, reason, repeat count | `sales.view` |
| Overstock & slow movers | part, where, weeks left, units, excess over need | `sales.view` / `replenishment.view` |
| E&O candidates | part, location, age, last demand, value at risk | `stock.view` |
| Late shipments | shipment, supplier, was due, days late, stage | `shipments.view` |
| Cores outstanding | customer, part, cores due, days outstanding, value | `sales.view` |
| Warranty claims open | claim, supplier, part, days open, credit expected | `sales.view` |
| Customers over credit | customer, limit, exposure, overdue, owner | `sales.view` |
| Unmatched items | source, items to match, units not counted | `data.manage` / `data.upload` |
| Overdue tasks | task, person, days overdue | `tasks.work` / `tasks.viewall` |

#### `/dashboard/tasks` — **Tasks** · `tasks.work` / `tasks.assign` / `tasks.viewall`
Tabs: My tasks · Assigned by me · Team · All · Recurring · KPIs · KPI overview.
- Count tiles (to do, in progress, overdue, due today, done this week), filters, table.
- **New task:** title, why, details, priority, due date, person; linkable to a part, a customer, a branch, a shipment, an import or any dashboard URL.
- **Task drawer:** status, edit, reassign, history, comments.
- **Recurring:** weekly or monthly, Pause / Run now / Delete; one task per rule per period (deduped).
- **KPIs as tasks:** give a person a KPI with a target; each shows now vs target, status, sparkline and a 180-day chart. "Give everyone their standard KPIs". A KPI overview across people and numbers.

#### `/dashboard/help` — **What the words mean** · `dashboard.view`
~80 terms in 6 groups, each with a meaning, an example and where you see it. Every `?` tooltip in the app links here. Spare-parts terms must be covered: fill rate, first pick, supersession, core charge, VOR, MSL, movement class, E&O, parc, hits.

### Stock

#### `/dashboard/stock` — **Where is my stock** · `stock.view`
| Tab | Contents |
|---|---|
| All parts | Worst first. Availability status, running out, our locations, ordered, on the way, at branches. |
| Find a part | One part everywhere: each depot, each branch, each shipment carrying it, each consignment site — **plus its supersession chain** and **stock at sister branches** (the stock locator). |
| Overview | Totals by stage (at CDC, at depots, at branches, approved, ordered, on the way, arriving, received), a health donut, splits by region, group and brand. |
| By branch | One branch, every part: stock, demand/month, weeks left, minimum shelf stock, below-minimum flag. |

#### `/dashboard/fitment` — **Vehicle fitment** · `stock.view` *(new, spare-parts specific)*
- **Find parts by vehicle:** make → model → year → engine, cascading selects; results are the parts that fit, with availability at the person's branch and at the nearest branches.
- **Find vehicles by part:** every vehicle a part fits, grouped by make.
- **VIN box:** accepts a VIN, decodes what it can **offline** (WMI → make/region, year character) and says plainly what it cannot determine without a decoder service. Never guess a model from a VIN.
- **Coverage gaps:** vehicles in the local parc with no part we stock in a group — feeds range gaps.
- Every result row links to the part and shows the supersession chain.

#### `/dashboard/shipments` — **Shipments** · `shipments.view`
- **Board** (one column per stage) and **List** (filters: mode, supplier, late only).
- **Order tracker:** where every open order is now, by days since ordering. Per order: a horizontal timeline (order processing → in production → in transit → customs → arriving) with Today and ETA markers; the stage the days imply, day X of Y, % through, expected arrival, days late; the stage a person set; and a **warning when the two disagree** with a plain explanation (not marked received / stage not updated / marked ahead).
  - Every day-derived stage is labelled **"Estimated from days since the order, not confirmed"**. An order with no order date, or a mode with no lead time, says **"Cannot be told"** and why.
  - Tiles: in production · in transit · arriving in 7 days · late. Filters: supplier, destination, stage, late-or-disagreeing, group by supplier.
  - Detail drawer: each stage's dates, each part's own days (the slowest sets the order's), why the warning shows, **Create task**.
- **Lead times:** promised vs actual per supplier and mode.
- **Shipment drawer:** edit stage, mode, dates, container, carrier, tracking, freight; **receive by line**; **undo receipt**.
- **New shipment**, or **from an approved order** (which can split the order across modes).

#### `/dashboard/pipeline` — **Supply pipeline** · `stock.view` / `replenishment.view` / `shipments.view`
- **Pipeline tab:** one bar per shipping mode made of order → production → sea/air to the CDC → road/air to the region. Each step shows its days and **where the number came from**. Defaults: production 45 d, then sea 20 d or air 5 d to the CDC, then 1–4 d to each region.
- **CDC → depot table:** per depot and part — stock, units out per month, days of stock, branch **fill rate**, units to send. **Send by road or VOR/air with the reason given**: air when branch fill rate is below target (85%) or road would arrive too late. Arrival date and CDC stock; CDC stock shows **unknown** when the hub balance is not tracked in the ERP.
- **Lead times by group:** production and transit days per part group; saving updates the reorder plan.
- **Buffer stock tab:** each location's safety stock against stock on hand — below / within / above / unknown, days of buffer, service level, with the formula explained in words.
- **Locations tab:** each depot's month-end stock and units out over 12 months, days of stock, and whether its balance is tracked.

#### `/dashboard/suppliers` — **Suppliers** · `shipments.view` / `shipments.edit` / `settings.manage`
- Each supplier with its usual mode and per-mode times; **the source of each time is shown** (configured / observed / part / group).
- **Lead times by mode:** standard, group, supplier and part levels; "Apply to the reorder plan" with a preview first.
- **Supplier drawer:** contacts, terms, minimum order value, production and transit days per mode, real observed times, linked parts, warranty-claim performance.

#### `/dashboard/parts` — **Parts** · `stock.view` (editing needs `data.manage` / `data.upload`)
- **Tabs:** Current · Superseded · Obsolete / NLA · No movement (12 months).
- **Columns:** part number, name, group, brand, **movement class + suggested class**, supplier, barcode, list price, trade price, **core charge**, stock, last demand, **fits N vehicles**.
- **Filters:** group, brand, class, suggested class, supplier, status, **vehicle make**.
- **Use suggested classes:** preview, then apply to all or only to parts with no class. Audited.
- **Part drawer:** supersession chain (walkable) · details (production time, class, pack, weight, hazmat, core charge) · lead time per mode with its source · stock everywhere · **fitment list** · **prices by customer tier** (trade price, net after deductions, **margin % only for `cost.view`** — the server strips it for everyone else) · demand history · open orders timeline · returns and warranty history.

#### `/dashboard/reorder` — **Reorder sheet** · `replenishment.view`
- One order grid per supplier. Columns: on hand, incoming, monthly demand, days of cover, suggested, order quantity. Warns when a quantity is not a whole pack, is below target cover, or is below the supplier's minimum order value.
- Totals: units, cartons, m³, kg, cost *(cost-gated)*.
- Autosaves as a draft.
- Actions: **Use plan suggestions** · **Fill to target cover (90 days)** · **Approve order** · **Download .xlsx**.
- **Fit to budget:** enter a units budget (a money budget needs costs); it fills the most urgent lines in whole packs until the budget is used and sets the rest to 0. Preview first. Also shows the budget the *full* recommendation would need, and says plainly "unknown" when a unit cost is missing.
- **Why each line is needed:** a plain-words reason on every row ("stock lasts 34 days, a new order takes 65", "raised to the supplier minimum", "rounded up to a whole pack of 12", "never let this part go out of stock").
- **Branch demand included:** a depot's demand is its own issues **plus** the counter sales of the branches it supplies (a setting can use the larger of the two, or depot issues only).
- **Network netting:** the order to a supplier is sized once for the whole network, so stock held in one depot cancels a shortfall in another before anything is ordered. Switchable off.
- **By region and by customer:** two tabs with units needed and what to order, adding to the same grand total. Customer shares follow counter sell-out; need with no customer demand behind it is shown apart.
- **Select, amend, approve:** tick lines to approve only those. A quantity that differs from the plan **asks for a reason**, kept with who, when and both figures. Approving twice is impossible. People who arrange shipping are notified.
- **Create task** from a row or the sheet header, linked back to the exact sheet and part.
- **After approval:** create the shipment, and email the order to the supplier with an exact preview.

#### `/dashboard/fill-rate` — **Fill rate** · `stock.view` *(the NISR analogue; the headline availability page)*
| Tab | Contents |
|---|---|
| Overview | Fill rate at branches and at depots over time, against target (90%). By branch, by region, by part group, by movement class. All parts, searchable. Weakest parts. |
| First pick | Lines filled from the shelf at first ask ÷ lines requested — the number the counter feels. Split by branch and by class. |
| New lines | Fill rate of each newly ranged part since its launch date, against target. |
| Part | One part's fill rate over time, by branch (expanding), by region, with its supersession chain included and labelled. |

**Definition (state it on the page):** a location "carries" a part if it held or sold it in the last 6 months. Fill rate = locations that carry it **and** have it in stock ÷ locations that carry it. Locations that did not report are **listed, never counted as out**. Negative balances count as out.

#### `/dashboard/msl` — **Minimum shelf stock (MSL)** · `stock.view` (rules need `data.manage` / `settings.manage`)
- **Rules** by region, branch, customer, part group, movement class or part. **The most specific rule wins and the page shows the precedence order explicitly.**
- **Below minimum:** every location × part under its minimum — units short, the rule used, totals by region, branch and group. Negative stock counts as 0 and is flagged.
- **Suggest from the parc:** propose an MSL per branch from the local vehicle parc × fitment × class, where parc data exists; where it does not, say so rather than guessing.
- Rules importable from CSV.

#### `/dashboard/ageing` — **Cover, ageing and E&O** · `stock.view`
| Tab | Contents |
|---|---|
| Overview | Depot and branch units, days of cover, units older than 180 days, age buckets, **E&O provision value** *(cost.view)*. |
| Days of cover | One row per part. |
| Ageing | Units by age bucket to 365+ days. |
| E&O | Excess and obsolete candidates with a proposed action: return to vendor · transfer to a branch that sells it · discount · scrap. Each with its value and its reason. |

- Filters: region, depot, branch, customer, group, brand, supplier, class. Group by part, location, branch, region, group or supplier.
- **Sold in the last 3 months, months to sell, and a movement verdict:** selling normally · slow-moving · excess · not selling. The limits (6 and 12 months) are settings; **no demand means "can't tell", never a guess.**
- **How we know the age** is always shown above the figures: exact from receipt history (FIFO) or an estimate. Ageing reads **unavailable**, with the reason, when a location has fewer receipts or less history than the settings require (default: 3 receipts over 2 months).
- Row actions: review replenishment · request a transfer · create a task.
- Download .xlsx.

#### `/dashboard/replenishment` — **Replenishment** · `replenishment.view`
- **Review lines:** at risk · needs a faster mode (VOR) · verify stock · covered.
- **Advice per mode:** arrival date, late or in time, order-by date, sales at risk, freight difference.
- **"Why this quantity?"** step by step, with demand and forecast charts.
- **Approve:** a reason is required when the quantity differs from the suggestion; double approval is impossible. **By supplier:** approve all of a supplier's lines.
- After approval: create the shipment and email the order.

#### `/dashboard/transfers` — **Transfers & stock locator** · `stock.view` / `shipments.edit` *(new, spare-parts specific)*
- **Locate:** type a part number — see on-hand at every branch and depot, ranked by distance, with "Request transfer" on each row.
- **Transfer lifecycle:** requested → agreed → picked → on its way → received, each with who and when; part-level receive and undo.
- **Suggested transfers:** branches with excess of a part that another branch is losing sales on. Each suggestion shows both sides' figures and a one-line reason.

### Customers

#### `/dashboard/accounts` — **Accounts** · `sales.view`
Each customer as a relationship: status, owner, type, tier, contacts, last contact, next follow-up, open tasks, **credit limit, exposure and overdue** (from the ERP/CRM; `null` + "not connected" when absent). Your follow-ups list.

#### `/dashboard/customers` — **Customers** · `sales.view`
- **Scorecard columns:** invoiced sales, counter/workshop sales, stock turn, ABC class, lines bought, parts not bought that peers buy, price vs list, 12-month trend, lost-sale count, core outstanding.
- **Customer detail → Figures:** KPIs and a 24-month chart; sites; **correct a figure** (reason, review step, undo); best and slowest lines; **what they buy that we don't stock** and **what peers buy that they don't**.
- **Customer detail → Account:** the account, contacts, timeline, log activity, email, WhatsApp, the scorecard email, credit status, terms.

#### `/dashboard/expected` — **Expected reorders** · `sales.view`
Which customers are likely to order next, what, how many units, roughly when — from each customer's own order history and interval.
- Key figures: expected orders · due now · expected demand next month · parts to order.
- **By customer:** expected order, likely date, next month's demand and trend, their own stock (if consignment), our sales to them, confidence.
- **By part.**
- A card explaining exactly how it is worked out.

#### `/dashboard/compare` — **Compare** · `sales.view`
Compare customers, regions, branches, part groups, parts, brands, suppliers or time periods. A month against the previous month or the same month last year. Best and worst marks. Download CSV.

#### `/dashboard/prices` — **Prices** · `sales.view`
- Columns: list price, trade price, net after deductions, customer price, gap vs list, **core charge**, **margin %** *(cost-gated, striped server-side)*.
- **Customer deductions:** rebates, settlement discount and commission %, per customer.
- **Price matrix:** tier × group discount grid, with overrides per customer and per part, and the precedence order shown.
- Add a price. Price history per part.

#### `/dashboard/budgets` — **Budgets** · `sales.view` / `budgets.edit`
Budget vs actual by month, region, customer, group or supplier, with "On pace". Edit inline or upload an Excel template. **Suggest from data:** builds a units budget from recent demand or invoiced sales, or from the reorder need, with an optional growth %. Preview first.

### Insights

#### `/dashboard/lost-sales` — **Lost sales** · `sales.view` *(new, the spare-parts headline insight)*
- **Capture:** a fast, phone-first form — part (search or free text), quantity, reason, customer (optional), branch (defaults to yours). Three taps and save. Available from the top bar everywhere for counter roles.
- **Key figures:** lines lost this month · units lost · value at list *(cost-free; value only with `sales.view`)* · repeat requests for parts we don't range.
- **Recorded tab:** every logged request, filterable by reason, branch, group, customer; "same part asked N times" roll-up.
- **Estimated tab:** the statistical method (§5.6), with since-first-month, average per month and latest month, a 12-month chart with a running total, split by group, region, branch and part. Where nothing can be compared it reads **"Cannot be measured"**, never 0.
- **Range gaps:** parts repeatedly requested that we do not stock — with the vehicles they fit and the parc behind them. **This is the page that makes the company money; give it the most care.**

#### `/dashboard/opportunities` — **Opportunities** · `sales.view`
Tabs: Move stock (request a transfer) · Range gaps · E&O · Returns · Returns reduction · Depot excess · Range gaps by region · Transfers (agreed / on its way / received).

#### `/dashboard/returns` — **Returns, warranty & cores** · `sales.view` *(new)*
| Tab | Contents |
|---|---|
| Returns | Wrong-part and unwanted returns: rate vs sales, by customer, by part, by reason; restocking fees; parts with an abnormal return rate (a candidate for a fitment-data error). |
| Warranty | Claims open and closed, days open, credit expected vs received, by supplier and by part; claim ageing. |
| Cores | Cores outstanding by customer and by part, days outstanding, value at risk, core return rate per reman part. |

#### `/dashboard/supply-chain` — **Supply chain** · `stock.view`
Flow by region: at depots, at branches, sold per month, leaks. Internal locations: damage, core store, warranty hold, packing.

#### `/dashboard/map` — **Network map** · `stock.view`
A gold dotted globe: gold dots for land, thin gold lines from the CDC to every location, boxed labels with counts ("NORTH · 12"). Views: Region (default) and World; drag to turn, +/− to zoom, tapping a cluster zooms in; depots are squares, branches circles, customer sites small dots. Point size = stock, sales or lost sales; a ring shows the stock status. Locations whose record places them in the wrong region are **placed where their name says** and flagged. Panel per location: stock, sales, parts out, lost units, and how it was placed. **No outside map or geocoding service** — a built-in land outline and a city table only.

#### `/dashboard/trends` — **Trends** · `sales.view`
**Explore:** pick a measure, split it, choose a period, compare it, chart it. **Gallery:** 12 ready-made charts.

#### `/dashboard/sales` — **Sales summary** · `sales.view`
Counter sales and invoiced sales and stock turn, each against last month and last year. By customer and by region. Top 5 parts rising and falling. Top 5 vehicle models driving demand.

### Data

#### `/dashboard/data` — **Data Centre** · `data.upload` / `data.manage` / `export`
- **Feeds tab:** a calendar of every source × 24 months. Cell states: received · late · missing · not due · not started · received (bulk load) · no activity.
- **Upload tab:** (1) a customer/branch sales & stock report — check, confirm, undo; (2) the combined workbook or raw per-region ERP files; (3) other data files: parts, **fitment**, shipments, prices, **MSL rules**, customers, sites, invoiced sales, stock counts, **lost sales**, **core balances**.
- **ERP tab:** connection status and set-up guide, what has arrived and whether it matches the ERP, import an ERP file, names to link, pieces per box.
- **Unmatched items:** match incoming item codes to parts, one at a time or in bulk, with a confidence score and an exact-match-only auto rule.
- **History:** every import and correction, each with undo and the file's fingerprint.
- **Export:** everything as JSON; CSV for ~18 datasets.

#### `/dashboard/quality` — **Data quality** · `dashboard.view`
- **"What's missing and why":** every gap counted live, grouped as *in the source data* · *never collected* · *how it was loaded*. Each gap says what is missing, why, **who can fix it** and **where**.
- **Score** out of 100 with "What to do first" and a score per area (8 areas).
- **All ~36 checks**, each showing **What / Why / How to fix / Who**. Mark a check as known, or correct a figure.
- **Months loaded per region**, regions with no data and why locations stopped reporting.

**The checks (8 areas, weights in brackets).** Reports (20): feeds missing · feeds late · months missing from a location's history · locations that never reported. Matching (10): sales on unmatched items · sources without a saved layout · ERP names not matched. Stock (15): negative branch stock · out-of-date branch stock · stock jumps · out-of-date depot counts · negative depot stock. Sales (15): sales jumps · negative sales · sales without a value* · ERP sales without a value*. Prices (10): trade price far from list* · months with no exchange rate*. Shipments (10): past their date · no lines · no date · no mode. ERP (10): ERP data is old · months that do not match the ERP. Records (10): barcode missing / duplicate / invalid · list price missing* · cost missing* · supplier missing · weight missing · location details incomplete · branch with no city · location in the wrong region · **part with no fitment rows** · **supersession chain that loops** · **core charge missing on a reman part**.
`*` Money checks read **"Not collected"** and leave the score alone when the data has no money values.

### Admin

#### `/dashboard/team` — **Team & access** · `users.manage`
- **People:** add, set role and scope (regions, branches, customers), invite, unlock, reset two-step, sign out everywhere, switch off.
- **Roles:** a permission grid, custom roles, and a confirmation that spells out what each change **gives and takes away**.
- **AI assistants:** who may connect an external assistant (password required to switch someone on), live connections with Disconnect, and how to connect.

#### `/dashboard/locations` — **Locations** · `settings.manage`
Depots, branches, vans and customer sites by region, with code, currency, report day, city, area, coordinates and opening date. Bulk CSV import. **Source of truth per customer/branch:** three rules (stock, sales, returns: CRM, ERP, file import, or the company default), terms, and "Allow a labelled fallback", with what is used now, the reason for anything missing, and a change log. A **Source rules** action per region sets them for every location there (preview first). **Every page, export and AI answer follows these rules, and every figure shows which source it used.**

#### `/dashboard/settings` — **Settings** · `settings.manage`
One Save bar for all sections. Every field has **Reset to standard** and a **history of changes**. Secrets are encrypted (AES-256-GCM) and never sent back to the browser. §8 lists the groups.
Integrations live under Settings → Integrations: **ERP**, **Wisdom CRM**, **Excel / CSV imports** — one page each (§11).

#### `/dashboard/admin` — **System status** · `audit.view` (AI usage also `settings.manage`)
Tabs: Status (engine, jobs, data, backups, sign-in, email, errors, Run self-check) · Uploads (mark verified / flagged) · Errors (last 72 h) · Activity log · **AI usage** (runs, estimated cost against the cap, tokens by person and model, recent runs with full transcripts) · Engine details · Backups (owner only).

#### `/dashboard/security` — **Security and audit** · `audit.view` / `users.manage` / owner
Activity log with CSV export · locked accounts · backups (make now, restore steps, off-site test, readable daily spreadsheet) · operations health.

#### `/dashboard/account` — **Your account** · everyone
Change password (signs out other devices) · two-step sign-in with QR and recovery codes · devices signed in with per-device sign-out · connected AI apps · notification choices (email / in-app per event, plus a daily summary).

### Sign-in pages
`/login` (email + password, then a 6-digit two-step code or a recovery code; "Forgot your password?"; demo shortcuts **only** in demo mode) · `/forgot-password` · `/set-password` (invitations and resets) · `/oauth/authorize` (the consent page when an external AI assistant asks to act as you: what it can and cannot do, and a warning when the app is not recognised).

---

## 7. People, roles and permissions

### Sign-in and account security
Password ≥ 10 characters · lockout after 5 wrong attempts for 15 minutes · 10 sign-in attempts per minute per address (only **wrong** passwords count, so a shared office can sign in together) · two-step with an authenticator app and recovery codes, requireable per role · server-side sessions (12 h), each individually endable, plus sign out everywhere · password reset and invitations by email · a break-glass admin login from env.

### Scope
An account can be limited to some **regions**, **branches/depots** and **customers**. Every page, figure, export, AI answer and AI tool call then shows only that part of the business. **Nobody can grant more access than they have, or change their own access.**

### The 20 permissions × 8 built-in roles

Ow = Owner · Ops = Supply-chain manager · WH = Depot manager · Br = Branch manager · Sal = Sales manager · Fin = Finance · Stf = Counter staff · Vw = Viewer

| Permission | Allows | Ow | Ops | WH | Br | Sal | Fin | Stf | Vw |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `dashboard.view` | Today and overview | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `stock.view` | See stock levels | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `replenishment.view` | See reorder suggestions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `replenishment.approve` | Approve orders | ✓ | ✓ | | | | | | |
| `shipments.view` | See shipments | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `shipments.edit` | Add and update shipments, transfers | ✓ | ✓ | ✓ | ✓ | | | | |
| `sales.view` | See sales and customer figures | ✓ | ✓ | | ✓ | ✓ | ✓ | | ✓ |
| `cost.view` | See costs, margins, stock value, E&O provision | ✓ | ✓ | | | | ✓ | | |
| `export` | Download figures as files | ✓ | ✓ | | ✓ | ✓ | ✓ | | |
| `budgets.edit` | Set and change budgets | ✓ | ✓ | | | | ✓ | | |
| `crm.edit` | Keep customer accounts | ✓ | ✓ | | ✓ | ✓ | | | |
| `lostsale.capture` | Log a lost sale at the counter | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ | |
| `data.upload` | Upload sales and stock files | ✓ | ✓ | | | | | | |
| `data.manage` | Match items, fix and undo imports | ✓ | ✓ | | | | | | |
| `tasks.work` | Work on their own tasks | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `tasks.assign` | Create and assign tasks | ✓ | ✓ | ✓ | ✓ | ✓ | | | |
| `tasks.viewall` | See everyone's tasks | ✓ | ✓ | | | | | | |
| `users.manage` | Manage people and roles | ✓ | | | | | | | |
| `settings.manage` | Change company settings and locations | ✓ | | | | | | | |
| `audit.view` | See the activity log | ✓ | ✓ | | | | | | |
| `ai.use` | Use the AI analyst | ✓ | ✓ | | ✓ | ✓ | | | |

- **Sensitive permissions**, marked in the role editor: `cost.view`, `users.manage`, `settings.manage`.
- **Custom roles** can be created in Team & access → Roles.
- **Cost hiding is server-side.** Anyone without `cost.view` never *receives* cost, margin, stock-value or provision fields — the response strips them. Hiding them in the UI is not enough and will be treated as a bug.
- External-AI-assistant access is a **separate per-person switch**, not a role permission.

### KPIs that can be assigned to a person (11)

| KPI | Unit | Better when |
|---|---|---|
| Branch fill rate | % | higher |
| First-pick rate | % | higher |
| Depot fill rate | % | higher |
| Depot days of cover | days | higher |
| Share of stock that is ageing | % | lower |
| E&O value | money | lower |
| Counter sales vs budget | % | higher |
| Invoiced sales vs budget (on pace) | % | higher |
| Lines lost per month | count | lower |
| Cores outstanding | count | lower |
| My overdue tasks | count | lower |

Standard KPI sets per role: Owner → the three availability rates, invoiced vs budget, ageing. Supply-chain → depot fill rate, cover, ageing, lead-time accuracy, overdue tasks. Depot manager → depot fill rate, cover, ageing, overdue tasks. Branch manager → branch fill rate, first pick, lines lost, counter vs budget, overdue tasks. Sales → branch fill rate, both budgets, cores outstanding, overdue tasks. Finance → invoiced vs budget, E&O value, ageing, overdue tasks. Counter staff → lines lost, overdue tasks. Viewer → none.

---

## 8. Settings (18 groups)

Build the whole settings surface. Every setting is read by the code that it claims to govern — **a setting that nothing reads is a bug**.

**General** — reporting currency; ERP counts as disconnected after 36 h; warn when an ERP sync removes more than 20%; largest ERP file 100 MB; connector snapshot retention and rate limits; which connector may write back (default: none).

**Shipping and lead times** — usual mode (sea); production and packing time 45 d; days from approval to supplier order 0; days before a shipment counts as late 0; use real delivery times when ≥5 observed (off); suggest VOR/air when sea would arrive too late (on); mode preference order (sea, air, road); per-mode transit and freight per kg; shipment stages; the hub location; hub→region road/air days; **send by VOR when branch fill rate is below 85%**; order-tracker stage mode (days vs confirmed), customs days 0, arriving days 0, days of grace before a disagreement is flagged 3.

**Parts and classes** — months of demand for classes 12; class thresholds (hits/yr 12 / 6 / 2); part images max 2 MB; which group each brand belongs to; **supersession: follow the chain when pooling demand (on)**; **supersession: show superseded stock in availability (on, always labelled)**.

**Stock levels** — depot balance not reliable when ≥25% of lines are ≤0; critical / low / overstock at 2 / 4 / 26 weeks; months of demand averaged 3; weeks in a month 4.345; key parts flagged urgent from "low"; store stock older than N days is unreliable (0 = off); **fill-rate target 90%**; **first-pick target 85%**; new-line window 6 months; no-movement after 12 months; a location "carries" a part if it sold or held it in the last 6 months.

**Branch replenishment** — weeks of demand to keep at a branch 6; days between reviews 7; floor for key parts 6 units; when a depot runs short, serve the emptiest shelves first; company-wide minimum shelf stock 0 (off); buffer safety factor 0.5; days to restock a branch (0 = the part's own lead time).

**Reorder and budget** — target cover 90 days; branch demand added to depot demand; net stock across the network (on); order budget counts in units by default.

**Ageing and E&O** — days of demand for cover 90; stock counts as ageing after 180 days; months of recent demand behind the pace 3; slow-moving / excess from 6 / 12 months to sell; ageing from receipts needs 3 receipts over 2 months; **E&O provision bands** (e.g. 25% at 180 d, 50% at 365 d, 100% at 730 d or NLA).

**Feeds and reports** — grace days 0; report day for new sources 7; source of truth when none is chosen; largest file 50 MB; months back/forward accepted 36 / 0; number format auto; duplicate rows add up; add unknown locations off; largest believable quantity 100,000; file read timeout 300 s.

**Priority lists** (~35 settings) — critical/high day and % thresholds per list, minimum demand, report-overdue days, unmatched counts, task days; the lost-sale rules (3 months of history, ≥2 comparable locations, ≥2 expected units, dead after 3 months, a returns warning at 25%).

**Data quality** — unusual jump factor 3×; minimum units for a jump 20; price deviation 25%; stale stock after 45 days; ERP stale after 3 days; quality window 6 months; warn/critical share 5 / 20%; good/warning score 90 / 70; area weights (20/10/15/15/10/10/10/10).

**Tasks and notifications** — automatic tasks from priority lists (off); minimum severity (critical); days before the same issue gets another automatic task 7; default priority normal; due-in days by urgency (1 / 3 / 7 / none); defaults for people who have not chosen (bell on, email on); KPI "at risk" margin 10%.

**Email** (~24) — on/off; SMTP or OAuth mail; host/port/security/user/password; sender name, address, reply-to, app address; daily digest (on, 07:00); limits 120/h, 5 tries, 30 s timeout; retry backoff 1/5/15/60/240 minutes; tasks listed in the digest 15; purchase-order CC and signature.

**Customer outreach** — monthly scorecard (off, day 5); follow-up reminders (on); WhatsApp (off) with phone number ID, token, template, language.

**Security** — password length 10; lockout 5 / 15 min; session 12 h; roles that must use two-step; daily backup (off, 02:00, keep 14); off-site copies (off): endpoint, region, bucket, folder, keys, keep 60, daily export.

**Dashboard** — Today figures per role; thresholds (customer drop 15%, demand drop 10%, shipments fresh for 14 days, plan fresh for 36 h).

**Regions and currencies** — extra regions and currencies; regions always listed on Locations.

**Branding** — company name, product name, brand colour (with a live contrast readout), hide vendor name, logo and app icon.

**AI assistant** — on/off; API key (encrypted); model for questions and for insights; effort for each; most look-ups per answer 30; monthly cap in USD (0 = none); keep page insights 12 h; fallback model; custom model id; API address.

**Planning** — review cycle 7 days; default lead time kept in step with production + usual transit; **service targets by movement class A/B/C/D 98 / 95 / 90 / 85%**; history months (all).

---

## 9. How the numbers are worked out

Put every one of these in `lib/domain/` as a **pure, unit-tested function**. Each one must be explainable on screen in plain words ("Why this quantity?") — the explanation is generated from the same function, never hand-written.

**Forecast.** A monthly forecast per part per location on the real calendar. Seasonality as a ratio to a 12-month average, pulled toward the part group's pattern when the part's own history is thin or noisy. Methods picked per part: level average · seasonal average · damped trend · exponential smoothing · same month last year × growth · **Croston (for intermittent demand — this is the majority of a parts catalogue, treat it as the default candidate, not an exception)** · a blend. A challenger method replaces the default **only when it clearly beats it on that part's own history**. Spikes and stock-out dips are cleaned; new lines are told apart from slow movers. **Honest score:** the forecast is re-run as of 1, 2 and 3 months ago and compared with what actually sold; show that score.

**Safety stock and order quantity.** Target (order-up-to) covers demand over lead time + review period at the part's service level by movement class (A 98%, B 95%, C 90%, D 85%). The target allows for demand noise, forecast error **and** lead-time variation. Buffer = target − expected demand over that window. Order = target − (on hand + on order − commitments), rounded to packs only when that makes sense, raised to the minimum order quantity only when needed. A same-day re-plan keeps the earlier quantity unless it moved by more than a pack **and** 10%.

**Lead time** (first rule that applies wins; production and transit resolve separately): (1) the part's own total for that mode, (2) the part's production days + the mode's transit, (3) its group's days, (4) its supplier's days, (5) the standard: 45 days production + the mode's transit. Observed times replace rules 3–5 when enabled and ≥5 deliveries exist. **Saving any of these updates the reorder plan.** Mode advice = the cheapest mode that arrives before stock runs out, else the fastest.

**Reorder sheet.** "Suggested" is the plan's own quantity. "Fill to target cover" = (daily demand × (lead time + 90 days) − on hand − incoming), rounded up to whole packs. "Fit to budget" = the most urgent lines first (days of cover minus lead time), in whole packs, until the budget is used.

**Fill rate.** A location "carries" a part if it held or sold it in the last 6 months. Fill rate = locations carrying it **and** holding stock ÷ locations carrying it. Non-reporting locations are listed, never counted as out. Negative balances count as out. **First-pick rate** = demand lines satisfied from the shelf at first ask ÷ demand lines requested (needs recorded lost sales to be meaningful — say so on the page when they are absent).

**Lost sales (estimated).** Expected demand at a location = the part's share of demand at comparable locations in the same region that stock it × this location's total demand. Lost = expected − actual on lines out of or nearly out of stock. A part a location omitted from a month it otherwise reported counts as an empty bin. **With fewer than 2 comparable locations it reads "Cannot be measured".**

**Expected reorders.** Next month's demand = recent monthly average × trend (clamped 0.5–1.5). Expected order = what the customer needs to hold their target cover (2 months) minus their stock. Likely date = when their cover falls below 4 weeks. Confidence comes from months of history.

**CDC → depot, road or VOR.** VOR when the region's branch fill rate for that part is below 85%, or the depot runs out before road would arrive. Otherwise road. Units to send = daily demand × (90 days + road days) − stock.

**Weeks of stock** = stock ÷ (average monthly demand of the last 3 reported months ÷ 4.345). Never negative.

**Movement class**: §5.5. **E&O provision** = units × cost × the band for the age (and 100% for NLA), **only shown with `cost.view`**.

**Data-quality score.** Each check scores `100 × (1 − share of bad items ÷ 20%)`. Areas average their checks; the total weights the areas.

---

## 10. Background jobs and audit

**Jobs** — every 30 s: send the email queue. 1 min: health checks and alerts. 2 min: keep plan lead times in step. 5 min: daily-digest check. 10 min: backup check. 15 min: follow-up reminders, recurring task rules. 30 min: due-soon tasks, overdue tasks, automatic tasks, error retention. 1 h: account clean-up, KPI snapshot, monthly scorecard, feed clean-up, upload clean-up. 6 h: prune plan lines. Daily: prune audit rows older than 730 days, integrity check. Plan re-run 20 s after new data arrives, and on a 60-minute schedule.

**Audit** — every write route has a named action. Each row records **who, their role (including "<role> via <app>" for an external assistant), from where, what changed and the target**. Also recorded: refused sign-ins, lockouts, two-step and recovery-code sign-ins, password sets. Import rows link to the import with its file fingerprint and row counts. Every AI question is audited and its full run kept.

---

## 11. Integrations — Wisdom CRM and the ERP

**The customer uses "Wisdom CRM" and an ERP whose vendor and API are not yet confirmed.** Do not guess either API. Build the **adapter pattern** and make the demo work without them.

### 11.1 The rule

Every external system is a **source adapter** behind one interface. The product never calls a vendor API directly from a page or a module.

```ts
// server/connectors/types.ts
export interface SourceAdapter {
  key: string;                       // "wisdom-crm" | "erp" | "file"
  label: string;
  capabilities: Capability[];        // declared, never assumed — see below
  status(): Promise<{ connected: boolean; lastRunAt: number | null; reason?: string }>;
  pull(kind: DataKind, since: string): Promise<PullResult>;   // read-only
  // write() exists ONLY if a capability declares it AND a setting enables it. Default: absent.
}
type DataKind = "customers" | "contacts" | "activities" | "credit"
              | "parts" | "fitment" | "stock" | "sales" | "invoices"
              | "purchase_orders" | "receipts" | "returns" | "warranty" | "cores" | "prices";
type Capability = { kind: DataKind; direction: "in" | "out"; history?: string; granularity?: string; confirmed: boolean };
```

**Rules that keep this honest:**
- **Read-only by default.** `PartsControl` never writes to the CRM or the ERP unless a capability says it can **and** an owner switches it on in Settings with a reference.
- **Capabilities are "Not known yet" until the vendor confirms them.** A connector page that shows guessed capabilities is a bug. Print `Not known yet — vendor API documentation not received` on every unconfirmed row.
- **A connector that is not configured is never called.** It records the sign-in method it will use (secrets encrypted, never shown again) and nothing else.
- **Every imported row carries its source**, and every figure on screen says which source it came from (§6, Locations → Source of truth).
- **Idempotency:** a re-pull of the same window must not double-count. Key on (source, kind, external id, period) and show "already imported" rather than silently skipping.

### 11.2 Wisdom CRM adapter — `server/connectors/wisdom/`

Expected to supply: customers, contacts, activities and follow-ups, opportunities/quotes, credit status and terms, and (if available) counter lost-sale logs.

Ship it as a **stub with a documented contract**: an `OpenAPI`-shaped `contract.md` listing exactly the fields PartsControl needs per `DataKind`, the field names it will map from, the auth method placeholder, and a "questions for the vendor" list. Add a **mapping screen** so an admin can point any CRM field at a PartsControl field once the real schema is known. Until then the same data comes from the **file adapter** (§11.4), which works today.

### 11.3 ERP adapter — `server/connectors/erp/`

Expected to supply: part master, stock by location, goods receipts, issues, invoiced sales lines, purchase orders, returns, credit notes, price lists.

Same treatment: stub + contract + mapping screen + file fallback. Add the operational guards the source product learned the hard way:
- a **snapshot** model (a pull is staged, reconciled against the live figures, then **published** with a rollback target) — never write straight into live data;
- a **reconcile gate**: refuse to publish when the staged totals differ from the live totals by more than a configured % (default 0.5%);
- **"warn when a sync removes more than 20% of rows"**;
- a connector health page: last run, rows in, rows rejected, coverage per month, and whether the data matches.

### 11.4 Files that work today — `Settings → Integrations → Excel / CSV imports`

This is what makes the demo and the first real deployment possible without any vendor API.

- Import **sales, returns, stock snapshots, lost sales, core balances, fitment** from CSV or Excel, one transaction line per row.
- **Steps:** choose the columns (saved as a **template per source**) → choose how dates are written (**never guessed**) → map unknown customers, locations and parts (**only exact codes and barcodes match automatically; everything else is a suggestion a person approves**) → preview exactly what will change → import.
- Already-imported records are recognised (same file fingerprint, or same transaction + line); changed ones show before and after; cancelled lines are kept but not counted; negative stock is kept and flagged.
- **History** with who, when and the file fingerprint; **roll back** any import; an interrupted import **resumes**; **rejected rows** downloadable with sensitive values redacted.
- **Reconcile:** the file's own totals vs what was imported vs what is live now, plus a review list of rows that share a reference with the ERP.

---

## 12. The demo dataset — `seed/`

A **made-up company**, `DEMO - PartsControl`, generated deterministically from a fixed seed. No real customer, supplier or person. A "Demo data" banner shows in the shell.

Generate **24 months** ending at the current month:

| Thing | Target (full profile) | `--small` |
|---|---|---|
| Parts | 3,500 across 18 groups and ~14 brands | 400 |
| Vehicles | ~180 model/engine variants across 12 makes | 30 |
| Fitment rows | ~45,000 (power-law: a few parts fit hundreds of vehicles, most fit 1–3) | 4,000 |
| Supersession chains | ~400 chains, depth 1–4, a few that **loop** (so the quality check has something to catch) | 60 |
| Locations | 1 CDC, 4 depots, 14 branches, 6 vans, 4 internal (damage, core, warranty, packing) | 1 + 2 + 4 |
| Customers | 260 (workshops 150, garages 60, fleets 20, dealers 20, retail chains 10) with 340 sites | 40 |
| Suppliers | 22, 3 shipping modes | 8 |
| Movements | ~900,000 demand lines over 24 months | ~60,000 |
| People | 14 users covering all 8 roles, some scope-limited | 8 |

**Demand must look like spare parts, not like electronics:**
- **Intermittent by design.** ~60% of parts get fewer than 1 demand line per month; ~8% of parts carry ~50% of the lines. Generate hits with a Poisson process per part, quantity per hit from a small geometric distribution; fleet customers occasionally place one large multi-line order.
- **Seasonality** per group: batteries and cooling peak in summer, wipers and lighting in winter, brakes and filters follow service intervals.
- **Demand follows the vehicle parc**: a part's base rate ∝ Σ(parc of the vehicles it fits) × a group service-frequency factor. This makes the parc, fitment and MSL features meaningful instead of decorative.
- **Supersession events** mid-history, so chains have demand on both sides.
- **Stock-outs are real**: run a simple inventory simulation so stock genuinely goes to zero sometimes, which is what makes fill rate, lost sales and reorder urgency non-trivial.
- **Returns**: ~4% wrong-part, ~1.2% warranty, and core returns on the ~180 reman parts at a 70% return rate with a tail of outstanding cores.
- **Recorded lost sales**: ~12 per branch per month, with reasons weighted (no_stock 55%, not_stocked 25%, no_fitment_match 10%, lead_time 7%, price 3%).
- **Deliberate, labelled data gaps** so every "What's missing and why" row has something to show: one depot whose balance is not tracked · two branches that stopped reporting in month 18 · ~6% of parts with no weight or supplier · a handful of duplicate and invalid barcodes · one region with no data at all · some negative stock lines · a few locations whose name says one region and whose record says another · ~300 parts with no fitment rows · three looping supersession chains · no cost on ~15% of parts (so the cost-gated figures have a genuine "unknown" path).

**Money:** generate list, trade and cost prices, with a cost gap on some parts, so `cost.view` gating and the "Not collected" quality checks both have real behaviour to show.

**People:** one account per role, scope-limited examples (a branch manager limited to 2 branches, a regional sales manager limited to one region), one owner. One shared demo password, printed only by the launcher, never committed.

---

## 13. Build order

Work in this order; do not start a milestone until the previous one is demonstrably done.

1. **M1 — Foundations.** Repo, tokens, `globals.css`, `scripts/check-contrast.mjs` wired into CI, the full `components/sx` kit, the `/dashboard/_ui-kit` page showing every component in every state at 390 px and at 1440 px. *Gate: the kit page is complete and the contrast script passes.*
2. **M2 — Data spine.** `schema.sql`, `server/db.ts`, `server/rbac.ts` (permission + scope + cost redaction), `server/audit.ts`, the `/api/data/[...path]` gateway, `lib/sx/*`, and the seed generator producing the full dataset. *Gate: `npm run demo` builds the dataset and `GET /api/data/me` returns the right permissions for each of the 8 roles.*
3. **M3 — Shell + Today + Tasks + Priority lists.** Sidebar, topbar, mobile nav, notifications, account menu, the five states, the glossary. *Gate: sign in as each of the 8 roles and see a correct, differently-populated Today.*
4. **M4 — Stock spine.** Parts, Where is my stock, Fitment, Fill rate, MSL, Ageing/E&O, Transfers & stock locator.
5. **M5 — Supply spine.** Suppliers, Shipments + order tracker, Pipeline, Reorder sheet, Replenishment, plus all of `lib/domain/` with unit tests.
6. **M6 — Customer spine.** Accounts, Customers, Expected reorders, Compare, Prices, Budgets.
7. **M7 — Insights.** Lost sales (capture + recorded + estimated + range gaps), Opportunities, Returns/warranty/cores, Supply chain, Network map, Trends, Sales summary.
8. **M8 — Data & Admin.** Data Centre, Data quality (all checks + the gaps panel), Team & access, Locations + source rules, the full Settings surface, System status, Security & audit, Account.
9. **M9 — Integrations.** The adapter interface, the Wisdom CRM stub + contract + mapping screen, the ERP stub + staging/reconcile/publish/rollback, the file importer end to end.
10. **M10 — AI.** Ask AI (tool protocol, scope-respecting reads, audit, usage page) with the deterministic offline answerer; the per-page insights strip.
11. **M11 — Polish & proof.** PWA, offline page, install help, a11y sweep, performance pass, and the acceptance checklist in §14.

---

## 14. Definition of done

Do not report the build complete until **every** line below is true and you have the tool output to prove it.

**Correctness**
- [ ] No page anywhere renders `0` for an unknown value. Grep for defaulting (`?? 0`, `|| 0`) in render paths and justify every remaining one in the build report.
- [ ] Every figure that can age shows an as-of chip with the right cadence.
- [ ] Signing in as each of the 8 roles shows a correct menu, correct pages, and correct refusals. A `cost.view`-less role **never receives** a cost field in any JSON response (prove it with a test that inspects the payload, not the DOM).
- [ ] A scope-limited account cannot see out-of-scope data on **any** page, export or AI answer. One automated test per module asserts no scope leak.
- [ ] Every write route is audited, and creates are idempotent under a retried request.
- [ ] `lib/domain/` has unit tests for every formula in §9, including the "cannot be measured" and "needs data" branches.
- [ ] The guard test of §16.3 passes: no route handler without a permission check, no scoped query without the scope helper, no write without an audit action.
- [ ] `server/standalone.ts` boots and serves every module on `/api/sx/*` with Next.js absent — the proof that the engine split is real.

**Design**
- [ ] `scripts/check-contrast.mjs` passes; no white-on-gold anywhere.
- [ ] Every page passes at 390 px with no horizontal page scroll and ≥44 px targets.
- [ ] Every page shows all five states correctly (force them with a dev flag and screenshot each).
- [ ] No hard-coded hex in any component or page — tokens only. Grep proves it.
- [ ] No panel is built from raw utility classes instead of `Card`/`ChartCard`/`.sx-card`.
- [ ] Every chart has a legend (≥2 series), a "Show as table" toggle, a screen-reader summary, gaps at `null`, and a consistent per-entity colour across pages.

**Demo**
- [ ] `npm run demo -- --reset` on a clean machine produces a fully populated app in under 3 minutes.
- [ ] Every page in §6 has meaningful data; none is empty or obviously synthetic-looking.
- [ ] The "Demo data" banner shows; no real company, customer or person name appears anywhere.
- [ ] Every "What's missing and why" gap kind has at least one real row behind it.
- [ ] Every priority list has items.

**Verification discipline**
- [ ] You ran the app, opened each page in a real browser, and looked at it. A type-check passing is **not** verification of a rendered page.
- [ ] Your build report lists: what you built, what you deliberately did not build and why, every assumption you made, every place where the spare-parts domain forced a decision this brief did not cover, and the exact commands you ran with their output.

---

## 15. Things you must not do

- Do not invent a Wisdom CRM or ERP API shape and code against it. Build the adapter, the contract and the file fallback.
- Do not fabricate numbers to make a page look full. An empty state with a reason is correct; a plausible-looking fake number is a defect that will survive into production.
- Do not add a UI library, a CSS framework beyond Tailwind, or a second chart library.
- Do not put business logic in a component. It goes in `lib/domain/` (pure) or `server/modules/` (data access + permission), and is unit tested.
- Do not enforce permissions only in the UI.
- Do not merge superseded parts' figures without labelling it, or add recorded and estimated lost sales into one number.
- Do not skip the glossary, the `?` tooltips, or the "Why this quantity?" explanations. In this product, the explanation **is** the feature.

---

## 16. The engine — the second half of the product

Everything above describes the **dashboard**. The source product is two halves, and so is this one. Read this section before writing `server/`.

### 16.1 The shape

```
Browser  ──HTTPS──►  Dashboard (Next.js)  ──private network──►  Engine (Node)  ──►  one SQLite file per company
         signed cookie                     /api/pf proxy                            /data volume
```

- **The browser never talks to the engine.** Not once. It talks to the dashboard, which proxies to the engine over a private network with a shared key. The engine has **no public address**.
- The dashboard holds the session cookie and the security headers; the engine holds the data, the permissions and the maths.
- **The engine is the authority on permissions, scope and cost redaction.** The dashboard hides things for tidiness; the engine refuses them for safety. Every one of its route handlers starts with a permission check.

### 16.2 Two ways to build it, and which to choose

| | A — One process (recommended for the demo) | B — Two services (what the source product runs) |
|---|---|---|
| How | `server/modules/*` are plain TS modules called by the `/api/data/*` gateway in the same Next.js process | A separate Node service; the dashboard proxies to it at `/api/pf/*` |
| Pros | One command, one deploy, no network hop, fastest to demo | True isolation, the engine can be scaled, restarted and backed up on its own; matches production |
| Cons | The engine is not independently deployable yet | Two processes to run locally |

**Build A, but write every module so B is a config change.** That means:
- A module **never** imports from `app/`, `components/` or `lib/sx/`. It is handed a `ctx` and returns JSON. It must be runnable from a plain Node script with no Next.js present — write one test that does exactly that, so the boundary cannot rot.
- The gateway's dispatch table is the only thing that knows modules exist. Swapping it for an HTTP proxy to a real engine is one file.
- Ship `server/standalone.ts` from M2 onward: a ~60-line `node:http` server that mounts the same modules on `/api/sx/*` and listens on `PF_PORT`. It must boot and serve. That is the proof that the split is real rather than aspirational.

### 16.3 Engine rules (apply whichever option you build)

1. **Dependency-free.** Node ≥ 22.13 and the standard library only — `node:sqlite`, `node:http`, `node:crypto`, `node:zlib`. **No ORM, no query builder, no migration framework, no express, no zod.** If you think you need a dependency in the engine, write the ~40 lines instead and say so in your report.
2. **One SQLite file per company**, under a `/data` volume. Never one shared database with a tenant column.
3. **Routes are exact**: `METHOD /api/sx/<path>`. **No path parameters** — use `?id=`, `?code=`, `?partNo=`. A handler is `(req, res, q)` and returns a JSON object, or `{ raw, headers }` for a download. Errors are thrown as `bad('plain sentence', 4xx)`.
4. **The first line of every handler is the permission check.** Then scope, then the query, then redaction. Write a guard test (`test-zz-guard`) that **parses every module file** and fails the build if any route handler lacks a `need(...)`, any scoped query lacks the scope helper, or any write route lacks an `action` name. The source product has exactly this test and it is the single highest-value piece of its test suite — copy the idea.
5. **The schema is frozen once written.** Need a column? Add a migration file and say so in your report; never edit an existing one in place.
6. **Every write is audited**: an `action` name and a `target` string. 100+ distinct actions is normal and correct.
7. Dates are ISO text (`YYYY-MM-DD`), months `YYYY-MM`, timestamps epoch ms. Signed quantities for returns (negative). "Active" rows are `superseded_by IS NULL`.
8. **Never log a secret.** Keys and tokens are encrypted at rest (AES-256-GCM) and never sent to the browser.

### 16.4 The module contract

```ts
// server/modules/<name>.ts
export default (ctx: Ctx) => ({
  routes: {
    'GET fill-rate':        (req, res, q) => { ... },
    'POST fill-rate/target':(req, res, q) => { ... },
  },
  action: 'fillrate',          // audit prefix for writes in this module
  idem?: ['POST fill-rate/target'],   // routes that honour an idempotency key
  jobs?: [{ every: '30m', run: () => {...} }],
  api?: { ... },               // what OTHER modules may call (resolved lazily, never at import)
});
```

`ctx` gives you: `store` (`store.db` = `node:sqlite` `DatabaseSync`, `store.tx(fn)`, `store.setting/setSetting`, `store.partId(partNo, name, group)`, `store.locationId(code, name)`), `json(req, limit)`, `readBody`, `bad(msg, status)`, `markDirty()`, `runPlan()`, `getPlan()`, `todayIso()`, `CFG`, `FILES`, `util`, and `mod.<name>` for another module's `api` — **resolved at call time, never at load time**, so modules can reference each other without an import cycle.

`util` (`u`) carries the cross-cutting rules so no module reimplements them:
`u.need(req, perm)` / `u.needAny` / `u.can` · `u.scopeOf(req)` / `u.locationScope(req)` / `u.customerVisible` / `u.depotVisible` · **`u.redact(req, out)`** (strips `cost`, `margin`, `netMargin`, `stockValue`, `provision` for anyone without `cost.view`) · `u.settings()` · `u.link(kind, ref, label)` · `u.fx(from, to, month)` · date helpers · `u.int/page/str/hash` · `u.partByNo` / `u.customerByCode`.

### 16.5 Engine modules — one per domain area

Mirror the pages. Expect roughly these 40:

`account` (passwords, lockout, sessions, two-step, backups) · `admin` (status board, upload ledger, errors) · `ageing` (cover, ageing, **E&O provision**, export) · `ai` (external-assistant OAuth and remote tool access) · `analytics` (+ `analytics-data`, `analytics-priority`: Today, priority lists, scorecard, compare, trends, top, returns, stock health) · `assistant` (the in-app analyst) · `audit` · `budgets` · `config` / `configdefs` (settings, history, branding) · `connectors` · `cores` **(new)** · `coverage` (months loaded, quiet locations) · `crm` (accounts, contacts, activities, follow-ups) · `csvimport` · `expected` (expected reorders) · `export` · `facts` (figures with their source, corrections, undo) · `fillrate` **(replaces nisr)** · `fitment` **(new: vehicles, applications, VIN, coverage gaps)** · `fx` · `insight` / `insight-flow` · `kpi` · `lifecycle` · `locations` · `lostsales` **(new: capture + estimate + range gaps)** · `mailer` · `map` · `msl` **(replaces mpq)** · `opportunity` · `ops` (health, event log, idempotency log) · `outreach` · `parts` (master, classes, prices, core charges, production days) · `pipeline` (CDC→depot, group lead times, buffer, location history) · `pricing` (prices, matrix, deductions, margin) · `quality` (checks, score, gaps, acknowledgements) · `rbac` (me, roles, people, scope) · `reorder` (sheet, drafts, fit-to-budget, xlsx) · `returns` **(new: returns, warranty claims)** · `shipments` · `stock` / `stockdef` (**one** definition of shelf stock, used by every page) · `supersession` **(new: chains, pooling, loop detection)** · `supply` (suppliers, modes, lead-time rules, plan sync, mode advice) · `sysmon` (private operations monitor) · `tasks` · `tracker` (order tracker) · `transfer` (stock locator, transfers).

Alongside the modules, the engine core holds: **`forecast.ts`** (the forecast methods of §9), **`replenish.ts`** (the order maths), the **plan worker**, the **upload and parsing workers**, the **.xlsx writer**, and the connectors of §11.

### 16.6 The plan worker

The reorder plan is **not** computed per request. It is a background job that writes plan lines to the database, and the pages read them.

- Re-plan **20 seconds after new data arrives** (`markDirty()` schedules it; repeated calls coalesce into one run).
- A scheduled re-plan **every 60 minutes** regardless.
- A plan run records when it started, how long it took, how many lines it wrote and what inputs it used — shown on System status.
- A same-day re-plan keeps the previous quantity unless it moved by more than a pack **and** 10%, so a buyer's screen does not twitch under them.
- Prune superseded plan lines every 6 hours.

### 16.7 Jobs

`30 s` send the email queue · `1 min` health checks and alerts · `2 min` keep plan lead times in step with the lead-time settings · `5 min` daily-digest check · `10 min` backup check · `15 min` follow-up reminders, recurring task rules · `30 min` due-soon tasks, overdue tasks, automatic tasks, error retention · `1 h` account clean-up, KPI snapshot, monthly scorecard, feed clean-up, upload clean-up · `6 h` prune plan lines · `daily` prune audit rows older than 730 days, integrity check · `15 min` connector sync · `60 s` heartbeat (only when a URL is set).

Every job is listed on System status with its last run, duration and outcome. A job that has never run shows "not started", never a fake green tick.

### 16.8 Tests — the engine's are the ones that matter

One file per module, `server/modules/<name>.test.ts`, using a test kit that boots a throwaway engine with a seeded database and gives you `kit.admin` and `kit.user({ profile, scope })`. Each file ends by printing "all N checks passed".

**Every module's test file must cover all six:**
1. the happy path;
2. **permission denial for each role that should not have it**;
3. **scope leak** — a scope-limited user must not receive a single out-of-scope row;
4. **cost redaction** — assert on the JSON payload that `cost`/`margin`/`stockValue` are absent for a user without `cost.view`;
5. bad input (plain error message, right status);
6. idempotency / replace / undo where the module writes.

Plus the global guard test of §16.3 rule 4.

### 16.9 Deployment shape (for when the demo becomes real)

- Engine: its own container from `engine/Dockerfile`, a persistent `/data` volume, a `/healthz` check, **no public port**.
- Dashboard: reaches it at an internal hostname with a shared key, and proxies browser calls through `/api/pf/*` — which enforces the 20 MB upload cap and strips anything that is not an allowed path.
- Backups: a daily dump plus a human-readable daily spreadsheet, on the volume; off-site copies to S3-compatible storage when a bucket is configured.
- Secrets live in environment variables; rotating one must not need a code change.
- Decide data residency **before** real customer data goes in, not after.
