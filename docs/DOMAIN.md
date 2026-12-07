# The domain maths

Everything in [`lib/domain/`](../lib/domain) is pure: data in, numbers out, no
database, no clock, no `process.env`. That is why it is the part of this
product with real unit tests —
[`lib/domain/domain.test.ts`](../lib/domain/domain.test.ts) — and why those
tests are worth trusting.

The brief named most of these calculations. Where it did not, the spare-parts
trade decided, and each of those decisions is written down below rather than
buried in a function.

## The one rule everything obeys

**Unknown is `null`. It is never `0`.**

A part with no sales history has `null` demand, not zero demand. A location
that has not reported stock has `null` on hand, not nothing on the shelf. The
distinction matters because the two lead to opposite actions: zero demand means
stop stocking it, unknown demand means go and find out. Every function here
returns `null` with a reason rather than a number it cannot justify, and
`NeedsData` in the UI kit renders that reason.

## Forecasting — `forecast.ts`

Spare parts do not sell like groceries. Most part numbers sell nothing in most
months, then three in one week. A moving average on that history produces a
confident, useless number.

So the forecaster picks a method per part:

- **Croston** when demand is intermittent — more than about a third of months
  are zero. Croston forecasts the *size* of a sale and the *interval* between
  sales separately, which is the only honest way to describe "two or three,
  about every five months".
- **Seasonal** when there are two full years and a repeating shape. Filters,
  wipers and coolant are seasonal in a way a brake caliper is not.
- **Damped trend** otherwise. Undamped trend extrapolates a good quarter into
  an order nobody wanted.

`isIntermittent()` makes the call; `backTest()` holds back the last three
months, forecasts them, and reports the error. A part whose back-test is poor
is labelled as such on the page rather than quietly used. **A forecast with no
stated error is a guess wearing a tie.**

`cleanHistory()` removes months the data itself marks as unreliable — a
location that did not report, a month before the part existed. It does not
remove outliers: one genuine fleet order is information, not noise.

## Safety stock and reorder — `replenish.ts`

```
reorder point = demand over lead time + safety stock
safety stock  = z(service level) × σ(demand) × √(lead time in periods)
order         = up to the review-period target, in supplier pack multiples
```

`zFromServiceLevel()` is an inverse normal, so a 95% target gives 1.645 rather
than a rounded-off constant.

**Lead time has a precedence order** (`leadTime()`), because four sources
disagree and the most specific real one should win:

1. A lead time agreed with the supplier for this part.
2. The observed average for this supplier on this transport mode.
3. The supplier's stated lead time.
4. The group default.

The answer carries which source it came from, and the page shows it. "14 days
(this supplier's last 9 shipments by sea)" is a number somebody can argue with;
"14 days" is not.

**Decisions the brief left open, made here:**

- *A negative balance counts as empty.* A negative on-hand is a counting error,
  and every other screen treats it as nothing on the shelf. Arithmetic on
  "minus six" would order six units nobody needs. `orderPlan()` clamps to zero
  and adds an explicit step to the explanation saying the balance was negative,
  so the reader goes and counts the bin.
- *Pack rounding goes up, never down.* Rounding a shortage down leaves the
  shortage.
- *A part in a supersession chain is planned on the chain's pooled demand*
  (`poolAlongChain()`), not its own. The old number stops selling because the
  new one replaced it, not because demand went away.
- *Budget pressure cuts the lowest-value lines, not every line pro rata.*
  `fitToBudget()` drops whole lines by value-at-risk. Ordering 60% of what each
  branch needs means every branch runs out.

`reorder/why` renders `orderPlan()`'s steps verbatim — the demand it used, the
lead time and its source, the safety stock, what is already on order, the pack
rounding. A planner who cannot see the arithmetic will not trust the number,
and should not.

## Service measures — `metrics.ts`

- `fillRate()` — lines shipped complete, first time, from the location asked.
  Deliberately **not** units shipped ÷ units ordered, which flatters a branch
  that sends nine of ten and makes the customer come back.
- `firstPickRate()` — found where the system said it would be.
- `movementClass()` — A/B/C by demand **hits**, not value. A part asked for
  forty times a year belongs at the front of the shelf whatever it costs.
  Classing by value puts one expensive annual order at the picking face.
- `daysOfCover()`, `weeksOfStock()` — `null` where demand is unknown. A part
  with no demand has infinite cover, which is not a number worth printing.
- `provision()` — excess and obsolete, in ageing bands, against the company's
  own policy percentages. Reported as a provision figure, which is what the
  finance side asks for.
- `estimatedLostSales()` — what was asked for and not supplied, from recorded
  stock-outs crossed with normal demand. Labelled an estimate everywhere it is
  shown.
- `expectedReorder()` — when a customer who buys on a rhythm is due back.
- `qualityScore()` — one figure out of the data-quality checks, with the
  failing checks listed. A score with no list is a number nobody can act on.

## Supersession — `supersession.ts`

Part numbers are replaced, sometimes several times, sometimes in a circle when
somebody mis-keys the replacement.

- `walkForward()` / `walkBackward()` follow the chain from any link.
- `fullChain()` returns the whole chain with the current part marked.
- `findLoops()` finds the circles. They exist in real catalogues, and a walk
  that does not expect them hangs. The demo seed contains three on purpose, so
  the loop detector is exercised by the tests rather than trusted.
- `poolAlongChain()` adds demand along the chain so the replacement inherits
  the history of what it replaced.

## Transfers — `depotSend()`, `fillToTargetCover()`

A branch short of a part and a depot holding too many is the cheapest
replenishment there is. `depotSend()` proposes the move only when it leaves the
sending location above its own cover floor — a transfer that creates a second
stock-out has moved the problem, not solved it.
