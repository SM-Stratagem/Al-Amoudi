# Al Amoudi's own figures — where they come from and what they mean

Two reports out of their ERP, both Crystal Reports exports in the old Excel
5 format. They are in `data/`, which is git-ignored: real sales, real staff
and real suppliers belong in the database, never in the repository.

    data/amoudi_in_out_ledger.xls          every stock movement, part by part
    data/amoudi_6_months_sales_report.xls  profit by division and salesman

Load them with:

    npm run import:amoudi          # the local demo database
    npm run import:amoudi:neon     # the deployed one

The import clears Al Amoudi's two shops first and rebuilds them, so running
it twice is safe and leaves the same result.

## What each file is good for

| | In-out ledger | Profit report |
|---|---|---|
| Period | 1 Jan – 31 Oct 2026 | 1 Jan – 30 Jun 2026 |
| Catalogue | 4,942 part numbers, names, brands | — |
| Stock | opening balance and every movement | — |
| Purchases | supplier, quantity, cost | — |
| Sales quantity | yes, but partial (see below) | 23,551 units, complete |
| Sales value | **no** — the ledger never records a selling price | AED 2,237,132 |
| Margin | — | 19.30% on sales, by division and salesman |
| Salesman | **no** — never named on a line | yes, six of them |

The two overlap on nothing. Each is used where it is the only source.

## The two defects, and what was done about them

### 1. The dates were corrupt, and are now recovered

Crystal wrote the ledger's date column as a number no reader can render as a
date. Every opening-stock row reads `-4.22785842282147E+185`.

The numbers are exactly linear: every distinct value differs from its
neighbours by a whole multiple of one step, to within floating-point noise.
So they rank cleanly into days, and the only open question is which real day
day zero is.

The business answers it. Al Amoudi trades six days and is quiet on Friday.
Laying the recovered day numbers onto a calendar leaves exactly one weekday
carrying 6% of movements where every other carries 14–18%. For that quiet
day to be Friday, day zero has to be a Thursday — and the ledger's own header
says it begins on 1 January 2026, which is a Thursday. Two facts that know
nothing about each other, agreeing.

Every date in the system for Al Amoudi comes from that recovery.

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
month. Al Amoudi's data ends on 31 October, so every one of those figures was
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
Mazaya's, MARS's and Sabkha's inbound shipments with the supplier and the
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
