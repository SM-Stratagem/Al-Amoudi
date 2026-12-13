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
