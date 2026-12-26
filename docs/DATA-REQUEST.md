# Data needed to go live

**For: ESSAY Group (Retail Division) — Road Stars, Al Mazaya, Al Amoudi,
MARS.** Send this to whoever can run exports out of Wisdom.

The product starts empty: a new database holds the group, its four companies
and seven stores, and nothing else. Everything in this list is already built
to read these files, uploaded in the Data Centre or sent by the Wisdom reader
(see [WISDOM-CONNECT.md](WISDOM-CONNECT.md)). Nothing else has to be written
for the first four.

Everything below is **read-only**. Nothing writes back to the ERP.

---

## The short version

Three files unlock about 80% of the product:

| # | File | Grain | Period |
|---|---|---|---|
| 1 | **Sales invoice lines** | one row per invoice line | **12 months** |
| 2 | **Item master** | one row per part number | current |
| 3 | **Stock on hand** | one row per part × location | today's snapshot |

With only those three, the product shows real demand, real forecasts, real
reorder suggestions, real fill rate, real sales by salesman and a real
ageing picture at group, store and branch level.

Everything after that makes the numbers *more correct*. Start with the three.

**Format:** CSV or Excel, one file per dataset, UTF-8, ISO dates
(`YYYY-MM-DD`), no merged cells, no totals rows, headers on row 1. A direct
read-only SQL connection is better than files and removes the manual step —
see `wisdom-integration-discovery.md`.

**Period:** 12 months beats 6. Spare parts are seasonal — batteries and
cooling in summer, wipers and brakes in winter — and with 6 months the
forecaster cannot tell a season from a trend. 24 months is better still if
it comes out of the same report.

---

## 1. Sales invoice lines — the single most valuable file

One row per invoice line, 12 months, all seven stores, **including credit
notes and returns as negative rows**.

| Field | Needed | Why |
|---|---|---|
| Invoice date | **yes** | every trend, every forecast |
| Invoice number | **yes** | to group lines into documents. Lines per invoice is a real counter measure and it needs the true document number — if every line gets its own, the figure is meaningless and we will leave it blank rather than show it |
| Line number | yes | to detect edits and re-sends |
| Location / branch code | **yes** | the whole store and branch view |
| Part number | **yes** | joins to everything |
| Quantity | **yes** | demand |
| Unit of measure | yes | a "1" that means a box of 10 ruins a forecast |
| Net value | **yes** | sales figures |
| VAT | yes | so net stays net |
| Discount | yes | real margin |
| Cost of sale | strongly | margin, and the money side of ageing |
| Customer code and name | **yes** | who buys what, credit, reorder prediction |
| **Salesman code and name** | **yes** | daily sales by salesman. This column does not exist in any export we have seen, and without it that screen has nothing to read |
| Document type | yes | invoice / credit note / cash sale |
| Vehicle, plate or VIN, if captured | **if it exists** | see §9 — this is how we solve parts-by-vehicle cheaply |

**Rough volume.** Lines per day across the group × 300 trading days. At 200
lines a day that is 60,000 rows for a year; at 1,000 it is 300,000. Either
is comfortable.

---

## 2. Item master

One row per part number, current state.

**Essential:** part number · description · product group or category ·
brand · unit · status (current / obsolete / superseded).

**Strongly wanted:** cost · selling price · supplier code · pack size (inner
and outer) · superseded-by part number · barcode · **OEM / cross-reference
numbers**.

**If each company has its own database (see below):** we also need, for the
part numbers that appear in more than one company, whatever links them — a
group code, an OEM reference, a barcode, or a manually kept cross-reference
list. Without it "how many do we hold across the division" cannot be
answered, only "how many does each company hold".

> Without cost on an item, every money figure that touches it reads "—"
> rather than a wrong number, and a reorder sheet with parts missing a cost
> shows no money total. Cost is the highest-value single column after the
> sales file.

---

## 3. Stock on hand

One row per part × location, as at a stated date and time.

**Essential:** part number · location code · quantity on hand.

**Wanted:** quantity on order · allocated or reserved · minimum and maximum
shelf levels · date last counted · date last received.

A daily snapshot is what keeps the figures current. One opening snapshot
plus the movements file (§5) also works and is lighter to run.

---

## 4. Locations — the group structure

Small file, written once. One row per location:

```
company_code, company_name, location_code, location_name, type, parent_code, city, opened_on
```

What is built, to be corrected:

| Company | Store | Type | Area (Sharjah) |
|---|---|---|---|
| Road Stars | Road Stars — Industrial Area (`RDS-01`) | store | Industrial Area 4 |
| Road Stars | Road Stars — Al Saja'a branch (`RDS-BR`) | branch | Al Saja'a |
| Al Mazaya | Al Mazaya — Industrial Area (`MZY-01`) | store | Industrial Area 11 |
| Al Mazaya | Al Mazaya — Al Nahda branch (`MZY-BR`) | branch | Al Nahda |
| Al Amoudi | Al Amoudi — Industrial Area (`ALA-01`) | store | Industrial Area 6 |
| Al Amoudi | Al Amoudi — Industrial Area 10 branch (`ALA-BR`) | branch | Industrial Area 10 |
| MARS | MARS — Industrial Area (`MRS-01`) | store | Industrial Area 2 |

The areas and map positions are a starting point — **please correct them**,
because the network map plots from them. Settings → Locations changes any of
them without a deployment, and each store's ERP code goes there too.

This file decides the group / company / branch roll-up, so it is worth
getting right before anything else is loaded. There is no central warehouse
in the model: each company's shop is its own hub and supplies its branch. If
the group does run a shared warehouse, say so now rather than later.

### The salesman list, and why it is separate

The product keeps **employees** apart from **users**. A user is somebody who
signs in; an employee is anybody the group employs. Almost nobody on a
counter signs in to a dashboard, so attributing sales to logins would have
covered a third of the people who actually sell.

So the people file (§8) is not the same as the sign-ins below.

### Who signs in, and what each role sees

Nobody has a sign-in on a new database. The owner makes their own at
`/setup`, then adds everyone else under Team & access, by username or phone
number, each with a role and, where it should be narrower, a company, region
or store:

| Role | Sees |
|---|---|
| Owner | Everything, including who else gets in |
| Super owner | Every figure in every company; cannot grant access or change settings |
| Accounts | Cost, margin, stock value, provision, budgets, the audit log. Cannot approve orders |
| Operations | Stock, orders, transfers, shipments, the counter. Holds costs, because you cannot order to a budget without them |
| HR | People only. No stock, no sales, no costs |
| Employee | Their own day: check-in, leave, papers, tasks. No stock, no sales, no other person |

Tell us who should be limited to which company or store and it is set the
same day.

### How Wisdom holds the four companies — and why it barely matters

Versatile's own page lists Wisdom 9 as **"Multi User/Company/Division/
Location/Units"**, so multi-company is built in. There are only two ways a
VB-over-SQL product of that era does it:

| | What you would see | What the connector does |
|---|---|---|
| **A — one database, a company column** | one database, every table carrying a `CompanyCode` or `CoID` | one connection, map that column to `company_code` |
| **B — one database per company** | several databases on the one SQL Server, e.g. `WISDOM_ROADSTAR`, `WISDOM_MAZAYA` | one connection each, stamp the company code on the way in |

"All on one server" is true of both: a single SQL Server instance hosts many
databases happily. So the question is not which server, it is whether there
is one database or four.

**Either way the model downstream is identical** — a `company_code` on every
row, rolling up group → store → branch. B costs a few more lines in the
connector and nothing in the product.

**The one thing that does bite.** If it is B, the same physical part may
carry a different part number in Roadstar than in Mazaya, and the same
customer a different code. Group-level questions — "how many of this part do
we hold across the division", "what does this customer buy from all of us" —
then need a cross-reference before they mean anything. That is a data
problem, not a software one, and it is worth knowing early.

**How to settle it in five minutes**, in rough order of ease:

1. Open Wisdom. Is there a **"change company"** option at sign-in or on the
   menu bar? If users pick a company after logging in, it is almost
   certainly A.
2. On any machine running the Wisdom client, look at its connection settings
   or `.ini` / config file — it names the database or databases.
3. From SQL Server: `SELECT name FROM sys.databases ORDER BY name;` — one
   Wisdom database or four, answered outright.
4. Ask Versatile. They will know in one reply.

Until it is settled, assume B and build for a company code. It costs nothing
if the answer turns out to be A.

---

## 5. Stock movements other than sales

One row per movement, 12 months: receipts, transfers between locations,
adjustments, write-offs, returns to supplier.

`date · document · type · location · part number · quantity (signed) · value · reference`

Without it: stock age is estimated rather than known, and transfers between
the seven stores are invisible.

---

## 6. Purchasing

**Receipts (GRN), 12 months** — `date · GRN number · supplier · location ·
part number · quantity · unit cost · PO number`. This is what makes stock
ageing exact and lead times real rather than assumed.

**Open purchase orders, current** — `PO number · date · supplier · location ·
part number · quantity ordered · quantity received · expected date · status`.
Without it the reorder sheet re-orders what is already on the water.

---

## 7. Customers and suppliers

**Customers:** code · name · type (workshop, garage, fleet, dealer, counter)
· payment terms · credit limit · balance · overdue · status · salesman.

**Suppliers:** code · name · country · currency · usual shipping mode ·
agreed lead time in days · minimum order value.

---

## 8. People — for salesman performance and HR ops

**Purchases, to sit beside sales (your own daily sheet does this):**
goods received by date and shop — supplier · GRN or purchase invoice number ·
part number · quantity · landed cost · **and the buyer, if the ERP records
one**. Your sheet puts "Today Purchases", "Purchase MTD" and purchases as a
percentage of sales on the same row as the salesman, with a cap of 0.8. The
app does all three, but the per-salesman column only fills in if the receipt
carries a buyer. Without it the figures still work at shop level.

Purchase **returns** separately, or flagged, so the net is right — your
February analysis sheet keeps a return column and it matters.

**Salesmen and counter staff (needed for the sales-by-salesman view):**
employee code · name · company · location · role · start date · monthly
target if one exists · who they report to.

The monthly target is worth chasing: without it the board can say who sold
the most, but not who is ahead of where they should be ten days into the
month, which is the figure a counter manager actually uses.

This is the file that makes §1's salesman column mean something. On its own
it is barely personal data — a name and a branch — so it is usually the
quickest of all of these to approve.

**HR ops (separate file, separate approval):**

| Field | Why |
|---|---|
| Employment status | active / on leave / left |
| Attendance or clock-in by day | who is in, who is late |
| Leave taken and leave balance | the leave screen |
| Leave requests with their decisions | approvals |
| **Visa expiry date** | the ninety-day window — the one hard legal deadline attached to a person in a UAE operation, and the single most useful thing on the HR screen |
| Pay **band** | not a salary |
| Who each person reports to | the team view on a person's record |
| Leaving date for anybody who has left | twelve-month turnover, joiners against leavers |

> **Do not send salaries, passport or Emirates ID numbers, dates of birth,
> medical records or anything about dependants.** The product holds a pay
> band rather than a figure, and nothing personal beyond a name, a phone and
> a visa date. If an export is easier to produce with those columns in,
> strip them before sending rather than after.

---

## 9. Parts by vehicle — the hard one, and the cheap way through it

Fitment data (which part fits which vehicle) is the one thing an ERP export
will not give you. The usual answer is to licence a catalogue such as
TecDoc, which costs real money and is still generic.

**Before buying anything, answer one question: does the invoice capture the
vehicle?** A plate, a VIN, a make and model, even a free-text note.

If it does, 12 months of invoices *is* a fitment map — built from what
actually sells in the UAE, to the vehicles your customers actually run,
weighted by volume. That is worth more than a generic catalogue and costs
nothing but the export.

If it does not, the order to work in is:

1. **OEM cross-references from the item master** (§2). An OEM number is the
   bridge to any catalogue, now or later.
2. **Supplier catalogues.** Most brands publish applications data for their
   own range; a handful of suppliers covers most of the moving lines.
3. **Top 500 parts only.** Roughly 500 part numbers will be most of the
   demand. Fitment for those is a week of work, not a project.
4. **TecDoc** last, once you know what the gap actually is.

Until then, parts-by-vehicle runs on whatever exists, and says honestly what
it does not cover.

---

## What we are not asking for

**Warranty claims.** Removed from the product on your instruction — the
table, the screens, the exports and the priority list. No warranty data is
needed.

**Anything about pay or identity.** See §8.

**A vehicle catalogue.** See §9 — ask whether the invoice already captures
the vehicle before anybody prices TecDoc.

---

## How to send it

Smallest useful first delivery, in this order:

1. Locations (§4) — tiny, decides the structure
2. Item master (§2)
3. Sales invoice lines (§1) — 12 months
4. Stock on hand (§3)

That is enough to go live on real numbers. The rest can follow in any order.

Redacted or anonymised customer names are fine for a first pass if that is
faster to approve — the part numbers, quantities, dates, locations and
salesmen are what the product reasons about.

**One company is enough to start.** If Road Stars is quicker to export than
the rest, send Road Stars. The group view simply shows one company until the
others arrive, which is more honest than four companies of invented data.

**Seven stores, four companies.** Road Stars, Al Mazaya and Al Amoudi each
have a main store and a branch; MARS has one shop. If a store is wrong,
Settings → Locations changes it without a deployment. We hold no trading name
or address for the Amoudi branch — send it with the rest and it stops being a
placeholder.

**Please also send** one signed or trusted report we can reconcile against:
sales by branch by month, and stock value by branch, for the same period. If
our figures do not match theirs, we want to find out on day one.
