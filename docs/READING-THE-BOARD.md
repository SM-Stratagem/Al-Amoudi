# Reading the board

A route through ESSAY Control Center for Al Amoudi, in the order that makes
sense, with what each screen is actually telling you — and where to be careful.

Sign in at <https://alamoudi.sm-stratagem.si> as **owner**, password
`demo-5ac98ebd`. The company switcher is in the top bar; most of this assumes
it is set to **Al Amoudi**.

---

## The one rule

**A dash is a gap. A number is a measurement.**

Everywhere in this product, a figure nobody has told us comes back as `—` or
"Needs data" with a reason, never as nought. If you see `AED 0.00` it means
zero, not missing.

Under most figures there is a small chip: **"as of 31 Oct · ERP · Out of
date"**. That is the date of the *feed the figure came from*, not today's date.
Al Amoudi's ERP export stops on **31 October 2026**, so most of your figures
carry that date and say they are behind. That is correct — it is the data that
stopped, not the trade.

---

## 1. Today

`/dashboard` — the six tiles.

Three of them will read `—` for Al Amoudi: anything about today or this month.
The banner says why: *"Nothing has been recorded since 2026-10-31."* Stock in
trade still shows a figure, because that one is still known.

**What to take from it:** nothing here is wrong; it is the shape of a company
whose feed stopped six weeks ago. If you re-export the ledger, this page fills
in.

> **Careful:** the **Fill rate** tile reads about 45%. Do not act on it. Fill
> rate is "lines we carry that have stock" ÷ "lines we carry", and your export
> does not say which lines you *choose* to carry — the importer treated every
> part that has ever appeared as carried. A part you stopped stocking in 2019
> still counts against you. See *What to trust* at the end.

---

## 2. The group

`/dashboard/group` — all five companies side by side.

Al Amoudi against Road Stars, Mazaya, MARS and Sabkha on the same measures.
Columns that read `—` mean that company has not reported that thing, which is
different from reporting nothing.

**What to take from it:** where Al Amoudi sits against its sisters on stock
value, fill rate and lines turned away.

---

## 3. Where is my stock

`/dashboard/stock` — every part, worst first.

The top of this list is the most useful screen in the product for you right
now. It opens on **negative balances**.

**163 lines read below zero, 420 units between them.**

A negative balance is always a counting error: stock went out without being
booked in, or an opening balance was wrong. Each one also hides demand, because
a part showing −5 looks like it needs ordering when it may be sitting on the
shelf.

**What to do:** count the shelf on the worst twenty and post an adjustment.
That is the single highest-value hour anybody can spend in here.

Click any part number to open its own page.

---

## 4. A part

`/dashboard/parts/41-110` — or click any part anywhere.

Everything known about one part: 24 months of demand, stock at every location,
what it fits, what it supersedes, open orders, returns, and the last 25
movements straight off your ledger.

`41-110` is worth opening first. It is a spark plug that your ERP held as
**four separate parts** — `41-110`, `41-110.`, `41-110*` and `41-110...` — each
with its own shelf balance of 35, 168, 8 and 22. They are one line of **233**
now, and the three old codes are kept and marked superseded, so a counter hand
typing the old number still lands on the right part.

**What to take from it:** this happened to **108 part numbers across 227
codes**. 55 of those codes read empty or negative while another spelling of the
same number held the stock — **351 units filed under the wrong code**.

---

## 5. Cover, ageing and E&O

`/dashboard/ageing` → the **Ageing** tab.

This page was completely wrong until this week and is now the one that needs
reading most carefully.

Look at the **"How we know"** column on every row:

- **"From the receipts"** — we found dated arrivals and walked them backwards
  from the balance. This age is measured.
- **"At least this old"** — your ledger states that part's opening stock as a
  balance with no arrival behind it, so the best we can honestly say is that it
  was already there on 1 January 2026, the first day your ledger covers.

That difference matters more than it looks:

| | units |
|---|---|
| Over 180 days, **dated from receipts** | **1,267** |
| Over 180 days, **floored at 1 Jan** | 4,579 |
| On the shelf | 9,339 |

**Trust the 1,267.** The 4,579 are genuinely at least that old, but the floor is
set by where your ledger starts, not by the stock's real age — give them a
longer ledger and some of them will turn out to be much older, and a few much
newer.

**The one to chase today:** `19433493`, **0 W 20 DEXOS ENG OIL 4 LTR — 92 units,
AED 7,121 at cost**, and that one *is* dated from receipts. Engine oil should
turn in weeks.

If the page ever refuses to draw and says the buckets and the shelf disagree,
believe it — that is the guard working, and it means the ageing is stale.

---

## 6. Reorder sheet

`/dashboard/reorder`

**798 lines to order, 501 of them critical or high.** Filter by supplier down
the left: AL GHANDI AUTO, GENUINE AMERICAN PARTS CENTRE, FEBEST, AL TAYER,
WESTERN MOTORS — your real suppliers, read out of your own ledger.

If the figures look stale, press **Run the plan now**.

> **Careful:** demand here is measured from the ledger you sent, which holds
> about **31%** of the units your profit report counts. Quantities are therefore
> understated. Treat the *ordering* as right and the *quantities* as a floor.

---

## 7. A supplier

`/dashboard/suppliers/ALGHAN` — or click any supplier name.

What you buy from them, how long they actually take against what they promised,
what is on order, and which of their parts the plan wants.

Most of your 37 suppliers will show a banner saying nobody has given them terms,
a minimum order, a contact or a lead time — because your in-out ledger names
*who was bought from* and nothing else about them. The page even flags that the
country reading "AE" is an assumption, not something your ledger states.

---

## 8. Customers and credit

`/dashboard/customers` and `/dashboard/credit`

Your customers include two accounts in **Oman** — Al Mayasi and Muharak Al
Ethqan — and **your own sister companies**: Road Stars, Mazaya, MARS and
Sabkha all buy from Al Amoudi. Worth knowing what margin you are giving them.

The credit book will be **empty for Al Amoudi** and says exactly why: your
exports carry movements and margin, and neither names an account balance or a
limit. A customer accounts export — one row per customer with the limit, the
balance, the overdue value and the terms — would fill it.

---

## 9. Data quality

`/dashboard/quality` → **All the checks**.

This is the honest inventory of what is wrong with the data, scored and ranked.
Two checks are yours specifically:

- **"One part number, several codes"** — now **Clean, 0**, after the merge.
- **"Parts somebody marked as duplicates"** — **37 parts** with the word
  `DUPLICATE` typed into the *brand* column. Somebody at the counter has been
  tracking this by hand in the only field the ERP left them. Those 37 are
  duplicates of a *different* part number, not a different spelling of the same
  one, so the data cannot say which pairs with which. A person has to.

---

## 10. The reward scheme

`/dashboard/kpis`

**Switch the company to Road Stars or the whole group first** — the one person
on the scheme works at Road Stars, so with the switcher on Al Amoudi the page
correctly says there is nobody to show.

Three things it will tell you before it shows a figure:

1. **Your tracker contradicts itself.** The "Quarter" row and the "Year" row
   cover the same twelve months, the same four eligible months, the same latest
   status — and one answers YES, the other NO. Whichever label gets read first
   decides whether the bonus is paid.
2. **The money columns change basis in April.** Cost of sales falls 7.4-fold and
   purchases 9.9-fold between March and April, while sales target moves 26.8% —
   inside its normal range. The business did not shrink; the measurement
   changed, exactly as your own note in the margin says. The chart draws two
   separate runs so nobody reads it as a collapse.
3. **Two thirds of your own rule has never fired.** The formula in the sheet is
   `IF(OR(D2<80, E2="Fail", F2<15, H2>G2), "Review", "Eligible")`. Over twelve
   months, sales target never fell below 80 (lowest 90.25) and margin never
   below 15 (lowest 15.51). Only the **discipline gate** and **purchases
   exceeding cost of sales** have ever moved a month to Review. The other two
   bars are carried untested.

Nothing in the system recalculates that status. It holds the decision you
recorded.

---

## 11. Ask AI

The button bottom-right of any page.

On the live site this currently answers with the **built-in answerer** — it
reads your real figures but writes plainer prose — because the model key is not
on the server yet. When a key is added it will say which model answered, what it
cost, and how many look-ups it made.

It can also **save a custom view** or **raise a task** if you ask it to keep
something. It cannot change or delete anything.

---

## Categories

**Stock → Categories.** Every part group (Tyres & Wheels, Cooling & Heating…) with
units and sales for the last twelve months. Open one for its month-by-month
sales, the brands inside it, its best parts and its biggest customers; each of
those opens the part or customer page. It is the step between the group page
and one part. Figures follow your own company and location access.

---

## Signing in

Two ways in. **Email and password**, or **a code** sent by text message or
WhatsApp to the mobile number registered on your account (choose "Sign in with
a code sent to my phone"). A code works once and lasts five minutes. Five wrong
passwords or codes lock the account for 15 minutes. Forgotten your password?
"Forgot your password?" sends a code to your registered number and lets you
choose a new one; it also signs you out everywhere else. No number on file:
whoever manages people adds it under **People → the person → Sign in with a
code**. My account lists your signed-in devices and can end the others.

---

## What to trust, and what to treat carefully

**Measured straight from your two files — trust these:**

- 163 negative lines, 420 units
- 108 part numbers under 227 codes; 351 units filed under the wrong code
- Margins of 24.82% on cost at the shop, 21.28% at the branch
- Your customers, your suppliers, your six salesmen and their six-month figures
- Everything on the reward scheme page
- The ledger holding 31% of the units your profit report counts

**Needed an assumption — read with care:**

- **Fill rate (45%)** — the "lines we carry" denominator was assumed, not taken
  from your export. Treat it as unreliable for Al Amoudi.
- **Ageing beyond 1,267 units** — the rest is floored at your ledger's start
  date rather than dated.
- **A sale's value** — your ledger records cost and never a selling price, so
  value is cost × the margin your profit report measured. It reconciles to your
  report for January to June; it is still a derived figure.

**The single biggest limit:** your in-out ledger export stopped at 16,383 rows,
which is Excel 5's hard limit. It ends mid-catalogue at part code `42337957T`.
Everything above is measured on about a third of your trade. Re-exporting it as
`.xlsx`, or in date slices, is worth more than any other single thing on this
list.

---

## In order, if you only have an hour

1. **Where is my stock** → count the worst twenty negatives and adjust.
2. **Ageing** → the 92 units of 0W-20 engine oil, and anything else marked
   "From the receipts" over 180 days.
3. **Data quality** → the 37 parts somebody marked DUPLICATE.
4. **Reorder sheet** → filter to AL GHANDI and look at the 50 critical lines.
5. Ask whoever runs the ERP for a **full `.xlsx` export** of the in-out ledger.
