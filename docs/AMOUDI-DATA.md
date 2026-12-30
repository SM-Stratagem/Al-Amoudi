# Al Amoudi's own figures — where they come from and what they mean

Two reports out of their ERP, both Crystal Reports exports in the old Excel
5 format, and the staff reward scheme's KPI workbook. They are **not kept in
the repository** (taken out on 2026-12-30 at the owner's request): their
figures live in the database, uploaded from the app. **Nothing loads them by
itself**: a new or cleared database stays empty until somebody uploads them.
On a developer's machine they can sit in `data/` (ignored by git); the test
fixture loads them from there when they are present, and four engine tests
are skipped when they are not.

    data/amoudi_in_out_ledger.xls          every stock movement, part by part
    data/amoudi_6_months_sales_report.xls  profit by division and salesman
    data/kpi_sales.xlsx                    the reward scheme's tracker

A newer export is loaded from the app: **Data Centre → Upload**, as someone with
`data.manage`. Drop the file in, read the preview (period, totals, shops,
anything that does not add up), then **Load it**. Order matters a little:
the sales report first, so the ledger's sales can be priced by each shop's
measured markup, then the ledger. The KPI workbook goes in the same way.

Or from the command line, which runs exactly the same code
(`server/amoudi.ts`, `server/kpitracker.ts`):

    npm run import:amoudi          # the local database
    npm run import:amoudi:neon     # the deployed one

**Loading either report first clears every other row for ALA** — shipments,
transfers, lost sales, plans, budgets, staff that did not come from a report —
so what the app shows for Al Amoudi is these two files and nothing else.
Another company's data is untouched.

The import clears Al Amoudi's two shops first and rebuilds them, so running
it twice is safe and leaves the same result.

## What each file is good for

| | In-out ledger | Profit report |
|---|---|---|
| Period | 1 Jan – 30 Jun 2026 | 1 Jan – 30 Jun 2026 |
| Catalogue | 4,942 part numbers, names, brands | — |
| Stock | opening balance and every movement | — |
| Purchases | supplier, quantity, cost | — |
| Sales quantity | yes, but partial (see below) | 23,551 units, complete |
| Sales value | **no** — the ledger never records a selling price | AED 2,237,132 |
| Margin | — | 19.30% on sales, by division and salesman |
| Salesman | **no** — never named on a line | yes, six of them |

The two overlap on nothing. Each is used where it is the only source.

## The two defects, and what was done about them

### 1. The dates were corrupt, and are now recovered exactly

Crystal wrote the ledger's date column as a number no reader can render as a
date. Every opening-stock row reads `-4.22785842282147E+185`.

It is not noise: each date is an ordinary Excel day number written **one byte
late**. Take the eight bytes of the stored float, drop the last, put `0x40`
in front, and read them again as a float: out comes an exact whole day
number (46023 is 1 January 2026). `crystalDate()` in `server/amoudi.ts` does
this, and the import refuses any date that lands outside the range the
ledger's own header states.

Decoded, the ledger runs from **1 January to 30 June 2026** — the same six
months as the sales report — with two quiet gaps exactly where the Eid
holidays fall, and Friday the quiet day of the week. An earlier recovery
ranked the numbers into days and stretched them to 31 October; that was
wrong, and every date below has been corrected to 30 June.

### 2. The ledger is truncated, and cannot be fixed here

The export stops at 16,383 rows, one short of 16,384 — Excel 5's hard limit.
It ends mid-catalogue at part code `42337957T`, with the last row cut off
in the middle of a record.

That is why the ledger's sales come to about 31% of what the profit report
says the business actually sold. **Nothing in the import scales anything up
to close that gap.** The system holds what the file really says, and the
import note on the Data page states the shortfall.

To load the rest, re-export the in-out ledger as `.xlsx`, or in date slices
small enough to stay under the limit, and run the import again.

## Judgements the import makes, and why

Each of these is a place where the files do not answer the question, and the
import does something rather than nothing. All of them are visible.

- **A sale's value** is its ledger cost times the margin the profit report
  measured for that division — 24.82% on cost at the shop, 21.28% at the
  branch. The ledger records only cost, so this is the one figure that turns
  a ledger line into money, and it is measured rather than chosen. Totals for
  January–June reconcile to the report.
- **Opening stock** carries no division in the file. It sits with the first
  division that part actually traded in, and with the main shop when it never
  traded at all.
- **Part groups** — the lead times and service levels the reorder plan needs
  — are read off the description, the same judgement a storeman makes.
  Anything unrecognised goes to "General", which is visible on screen rather
  than buried in a default.
- **No movement names a salesman**, because the ledger does not. The salesman
  page says so instead of showing six people who sold nothing. Their measured
  six-month figures are on their employee records.
- **"CASH ON HAND"** is a payment method, not a vendor. As a purchase
  counterparty it is filed as "Cash purchase — no named supplier"; as a sale
  counterparty it is the counter customer.
- **One salesman sells in both divisions.** He is recorded once, at whichever
  shop he sells more through, carrying both divisions' figures. Splitting him
  would put the same man on the payroll twice.

## What this changed in the product

A company whose ERP feed stops used to show `AED 0.00` for today and for the
month. Al Amoudi's data ends on 30 June, so every one of those figures was
a zero — and a zero and a silence are opposite stories told by the same digit.

The owner's board now carries the last day it actually holds. When that is
more than two days old the time-based figures come back `null` with the
reason attached, and the group page prints it: *"Nothing has been recorded
since 2026-10-31, 43 days ago. Today and this month read as nothing because
the figures stop there, not because nothing was sold."*

Stock in trade still shows its figure, because that one is still known.

## What a better export would give them

In rough order of what it would unlock:

1. **The whole ledger** (`.xlsx`, or sliced by date) — closes the 69% gap in
   sales and completes the catalogue past part code 42337957T.
2. **The salesman on each sale line** — turns the daily sheet, the counter
   figures and every per-person target into live numbers instead of a
   six-month average.
3. **A selling price on each line** — removes the one derived figure in the
   whole import.
4. **Customer account balances and credit limits** — the receivables and
   over-credit screens are empty for Al Amoudi without them.

## What the second pass found

The files were handed over a second time; they are byte for byte the ones
already loaded, so nothing was re-imported. What the second pass went looking
for instead was whether the figures on screen were actually Al Amoudi's.

Mostly they were not.

**The page was filtered to one company and counting five.** The dashboard said
18,294 units sold in October. Al Amoudi sold 753. Five panels and the whole
freshness strip ran queries with no scope clause, while every panel beside
them had one — so nothing failed, the numbers were simply the group's, printed
under one company's name and brand.

**The same omission was a boundary failure, not only a wrong figure.** `ops2`
is Operations, Al Amoudi only. Production was handing them Road Stars',
Mazaya's and MARS's inbound shipments with the supplier and the
freight on them, the order tracker, and a whole-database export of every
dataset. Under the customer routes there was one cause rather than many:
`customerScope` narrowed by region and by named customer and ignored a company
limit altogether. Customers carry no company of their own, so it now asks who
that company has actually traded with, which closed six routes at once.

**Three things claimed to be fresher than they were.**

- The freshness strip read `MAX(date)` across every company, so Al Amoudi was
  told its ERP was up to date because a sister company had reported that
  morning. The one strip whose job is to prevent that was telling it.
- Every tile and panel stamped itself with today's date and named the feed it
  had read. They now carry the date of the feed they were worked out from.
- The Data Centre's feed calendar came from the seeder and showed November and
  December received — months with not one movement in them. The importer now
  writes the ERP months it actually loaded.

**The reorder plan had never seen their data.** It is a background job, and
nothing told it the catalogue had been replaced. "Reorder now 77" was counted
over `WW-01873` and `EL-01370`, parts from the generated catalogue, while not
one of their 4,942 real part numbers had ever been planned. It was not going
to fix itself either: the hourly re-plan needs a process that stays up, and
the deployment is serverless. Run against their own data it gives **4,677
lines, 812 to order, 513 critical or high**.

## The one thing their data is telling them

Their catalogue holds `41-110`, `41-110.`, `41-110*` and `41-110...`. One
spark plug, four parts, four shelf balances. **225 of their parts are one of a
set like this**, across 108 part numbers.

It is not cosmetic. Each code carries its own balance, so the quantity on the
shelf is split between them: one copy reads negative while another has the
stock, and the reorder plan buys against a fraction of the demand. It is very
likely part of why 265 of their lines read below zero. The first reorder sheet
run over their real data has `19350990.` on it, trailing dot and all.

There was a check for one barcode on two parts and none for this, the version
that comes from somebody typing a trailing dot at the counter. There is now:
**Records → "One part number, several codes"**.

To fix it: keep one code, make the rest supersede it, and move their balances
across.

### It was fixed

`npm run merge:dupes:neon -- --apply` folded **119 codes into 108 part
numbers**. Two codes are the same part when they match on letters and digits
alone, and the descriptions bear that out all the way down the list:
`20765678T` and `20765678-T` are both HOSE ASM HTR, `04483443` and `04483443+`
are both GASKET TIMING, `1947405*8` and `19474058` are both the thermostat.
The cleanest code wins — fewest marks that are not a letter or a digit, then
the one the business actually moves — so `41-110` keeps the hyphen that is
part of its number and loses the trailing dots that are not.

Nothing was deleted. The codes that lost are superseded by the one that won,
so a counter hand typing the old number still lands on the right part, and
the whole mapping is in the imports log on the Uploads page.

What moved, checked against a snapshot taken immediately before:

| | before | after |
|---|---|---|
| Units on the merged codes | 874 | **874** |
| Units on hand, Al Amoudi | 8,919 | **8,919** |
| Sale units / value | 1,453,042 / AED 504,297,749 | **identical** |
| Stock lines | 5,269 | 5,156 |
| Lines reading below zero | 171 | **163** |
| `41-110` | 35 + 168 + 8 + 22 on four codes | **233 on one** |

It moves figures between codes; it does not create or lose any.

**What it was costing them.** 55 codes read empty or negative while another
spelling of the same number held stock — **351 units on the shelf, filed
under the wrong code**. `41-109.` sat on the reorder sheet as *Critical, 0 on
hand* while `41-109` had 76 of them. They were about to buy spark plugs they
already had.

The reorder plan was re-run afterwards: 5,924 lines, and the duplicate check
now reads **Clean, 0**.

## How this is kept honest from here

Two checks, because the two failures look different.

- `server/engine.test.ts` **13** sweeps every read as a person held to one
  company and fails on any location outside it. **13b** catches the kind that
  carries no location at all — a total silently counted over the group.
- `npm run check:scope:prod` runs the same sweep against the deployment.
  Before: 96 reads answered, three crossed. After: **none**.

Reads that are group-wide on purpose — the parts master, prices, suppliers,
minimum-shelf rules — are named in the test with the reason, so the next
person changes one deliberately rather than by forgetting a clause.


## Going deeper: the pages that were missing, and three figures that were wrong

A later pass went looking for depth — click-through, per-company boards, credit,
uploads — and found that most of the machinery already existed and had never
been connected to anything a person could open.

**A part could only be seen through a drawer.** `GET parts/one` already returned
24 months of demand, stock by location, fitment, the whole supersession chain,
open orders and returns. A drawer cannot be linked, opened in a tab, or made
big enough for any of it. `/dashboard/parts/[partNo]` is that page, and
`u.link("part", ...)` now lands there, so every part link in the product goes
somewhere worth going. `41-110` opens on 233 units and a year of movements that
used to be split across four codes.

**`GET companies/one` had been written and nothing ever called it.**
`/dashboard/companies/[code]` is the per-company board it was for: trade month
by month, counter against trade, bought against sold, stock and ageing, the
register, who they buy from and sell to, availability. Its subtitle is the whole
discipline of this codebase in one line — *"Twenty-four months. 10 of them carry
a figure; the rest are gaps in the feed, not empty months."*

**Credit existed one customer at a time and nowhere as a book.**
`/dashboard/credit` is exposure against limits, who is past theirs, how old the
money is, by tier and by band. It counts only accounts carrying **both** a limit
and a balance — 219 of 283 — and says so on the page, because an account with no
balance on file is not an account that owes nothing. For Al Amoudi it is empty,
and says why, naming the export that would fill it.

### The ageing chart was describing stock that was not there

`/dashboard/ageing` sums `stock_age`. Nothing rebuilt it after the import, so it
still described the generated catalogue. Not stale — **phantom**: every one of
Al Amoudi's 2,148 rows pointed at a part and location with no stock line at all.

| | before | after |
|---|---|---|
| Bucket units, Al Amoudi | 51,237 | **9,339** |
| Units actually on the shelf | 9,339 | 9,339 |
| Rows pointing at nothing | 2,148 | **0** |
| Units older than 180 days | 2,991 | **6,339** |
| E&O provision | AED 831,230 | AED 119,809 |

The page said *"ages are worked out exactly, from receipt history"* over all of
it. The write-down it pointed at was wrong in **both directions**.

Stock turns over first in, first out, so what is left on the shelf is the newest
arrivals: walk a part's receipts backwards from its balance and every unit
carries the day it came in (`lib/domain/ageing.ts`). The buckets always add up to
the balance, which is what lets the page check itself.

Half of Al Amoudi's shelf cannot be dated that way, and is not pretended
otherwise. Their ledger states opening stock as a balance with no arrival behind
it — 4,613 units of 9,339. Those are aged at the earliest day we can *prove* the
stock was there, and the table carries a **"How we know"** column reading "From
the receipts" or "At least this old", line by line. An honest floor beats an
invented date.

The route now refuses to draw when the buckets and the shelf disagree, naming
the arithmetic and the company: *"The age buckets add up to 187,223 units, but
177,128 units are on the shelf — an extra 10,095."* That guard caught Road Stars
sitting 21.4% out and Al Mazaya 3.9%, which nobody had noticed.

`scripts/rebuild-ageing.ts` rebuilds the table from the stock and movements
already loaded, for one company or all of them, without re-running the import
(which would undo the duplicate merge and clear the reorder plan). After it, all
five companies reconcile exactly.

### Undoing an import told the reader a lie

It said *"the figures it brought in no longer count"* and left every queued code
on the unmatched list, because nothing tied a queued row to the import that made
it. Upload the right file afterwards and the same codes queue again, so the
units sitting outside the figures roughly double — and that total is what
somebody reads to judge how much demand the figures are missing.

Migration 0005 adds `import_id`; the undo clears its own rows and says how many,
and work a person has already done matching a code is left alone. Proven through
the real route: 58 queued → 64 after importing six unplaceable codes → **58
after the undo**, with the message *"6 codes it put on the unmatched list have
been taken off, with the 75 units behind them, so uploading the file again will
not count them twice."*

### And about thirty routes claimed to be fresher than they were

`asOf: ctx.todayIso()` stamped today's date on figures whatever their age, so a
page could say "up to date" about a feed that stopped on 30 June while the
company page beside it said otherwise. They now carry the date of what they
read — a part page for an Al Amoudi part reads 30 Jun, the same page for a Road
Stars part reads 11 Dec. Routes whose figures really are true right now (open
tasks, settings, the audit log, a plan just run) were left alone deliberately.


## Budgets, KPIs and the reward scheme: what was not true

### Al Amoudi was being measured against the whole group's budget

Every company sits in one region, Sharjah, so the only budget there was — by
region — was the group's. Read by somebody held to Al Amoudi, the page set
**AED 5.95M of group budget beside AED 1.37M of Al Amoudi's January sales**
and reported the company at about a quarter of budget.

Budgets now carry a **Company** dimension, which is the default. A budget is
compared with actuals only when the reader sees every location it covers;
otherwise the row reads *"Not comparable"* and says why, with a link to the
company view. `budgets/suggest` grouped by region whatever dimension was
asked and saved the result under it, so a scoped reader could have overwritten
the group's region budget with one company's figures — it now groups by the
dimension asked and refuses to save a budget it can only see part of.

On pace was measured against the calendar. With a feed that stopped on
30 June it read "no budget set", which was false; it now paces against the
day the figures reach and, when the feed has stopped, says so. The 12-month
totals count only months that carry both a budget and an actual.

The demo seeder also wrote the month in progress as a month-to-date budget, so
every row read about **210% on pace**. It now writes a whole month.

### Every KPI card was a random number

Nothing in the running product ever worked a KPI out. The seeder wrote
`kpi_snapshots` with `rng.float(72, 97)` every six days — money KPIs such as
cost of sales came out as *AED 0–30* — and nothing replaced them once Al
Amoudi's real data arrived. The "KPI snapshot" job on System status showed a
recent green run; there is no job runner, so every job there was seeded.

`server/kpimeasure.ts` now measures each KPI as the person it belongs to,
through the same scoped routes the pages use, so a KPI cannot disagree with
its page or see past its reader's companies. Each reading is dated by the day
its figures describe — for Al Amoudi, 30 June — and names its source.
Monthly KPIs (sales against target, rolling margin, cost of sales, purchases)
get twelve months of real history read back from `fact_month`. KPIs are
measured when somebody opens them (at most hourly), and **Tasks → Team KPIs →
Measure everyone now** runs it for everybody and records the run honestly.
Seeded rows carry no source and are dropped when a figure is measured.

For Al Amoudi specifically: **Sales against target needs a company budget**.
The import brings none in, so until one is set under Budgets (by company, or
with *Suggest from data*) that KPI reads "Needs data" and says why.

### The reward scheme page

- Each finding is kept against the person it was measured for (migration
  0007). Before, with two people on the sheet, one person's page showed the
  other's contradictory bonus rows and "not on the employee file" warning.
- The person is in the URL, so a page can be linked.
- It leads with an at-a-glance card — the reward answer (or *"Two answers —
  not settled"*), the latest month, and a tile per month — and draws target
  and margin as separate charts with the 100% target marked; on one shared
  0–100 axis both were flat lines.
- `import-kpis.ts` read only workbooks whose XML lists `Id` before `Target`.
  Excel writes that order; LibreOffice, Google Sheets and most libraries do
  not, so a tracker re-saved in any of them read as having no sheets.
