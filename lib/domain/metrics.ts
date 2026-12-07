/**
 * §9 — fill rate, weeks of stock, movement class, ageing, E&O provision,
 * lost sales, expected reorders and the data-quality score.
 */
import {
  DAYS_PER_MONTH, WEEKS_PER_MONTH, type MovementClass, type Result,
  clamp, mean, unavailable,
} from "./types.ts";

/* ================================================================ fill rate */

export interface CarryLine {
  locationCode: string;
  /** Held or sold in the carries window. */
  carries: boolean;
  onHand: number | null;
  /** Did this location report at all for the period? */
  reported: boolean;
}

export interface FillRate {
  available: true;
  rate: number;
  carrying: number;
  inStock: number;
  notReported: string[];
  negative: string[];
  definition: string;
}

/**
 * A location "carries" a part if it held or sold it in the last 6 months.
 * Fill rate = locations carrying it AND holding stock / locations carrying it.
 * Locations that did not report are LISTED, never counted as out.
 * Negative balances count as out.
 */
export function fillRate(lines: CarryLine[], carriesMonths = 6): Result<Omit<FillRate, "available">> {
  const carrying = lines.filter((l) => l.carries);
  const reported = carrying.filter((l) => l.reported);
  /* These name LOCATIONS, so each is listed once however many of its lines
     are affected. The rate itself still counts every carried line. */
  const notReported = [...new Set(carrying.filter((l) => !l.reported).map((l) => l.locationCode))];

  if (reported.length === 0) {
    return unavailable(
      carrying.length === 0
        ? `No location has held or sold this part in the last ${carriesMonths} months, so there is nothing to measure.`
        : `None of the ${carrying.length} locations that carry this part reported, so the fill rate cannot be worked out. They are listed rather than counted as empty.`,
    );
  }

  const negative = [...new Set(reported.filter((l) => (l.onHand ?? 0) < 0).map((l) => l.locationCode))];
  const inStock = reported.filter((l) => (l.onHand ?? 0) > 0).length;

  return {
    available: true,
    rate: inStock / reported.length,
    carrying: reported.length,
    inStock,
    notReported,
    negative,
    definition: `A location carries a part if it held or sold it in the last ${carriesMonths} months. The fill rate is the share of those locations that have it on the shelf today. Locations that did not report are listed separately, never counted as empty. A negative balance counts as empty.`,
  };
}

/** Lines filled from the shelf at first ask / lines requested. */
export function firstPickRate(opts: {
  linesRequested: number | null;
  linesFilled: number | null;
  recordedLostSales: number | null;
}): Result<{ rate: number; requested: number; filled: number }> {
  if (opts.recordedLostSales === null) {
    return unavailable("First pick needs lost sales to be logged at the counter. Nothing has been logged here yet, so we cannot tell how often a request went unfilled.");
  }
  if (opts.linesRequested === null || opts.linesRequested === 0) {
    return unavailable("No demand lines were recorded for this period, so there is nothing to measure.");
  }
  const filled = opts.linesFilled ?? opts.linesRequested - opts.recordedLostSales;
  return { available: true, rate: clamp(filled / opts.linesRequested, 0, 1), requested: opts.linesRequested, filled };
}

/* ========================================================== weeks of stock */

/** stock / (average monthly demand of the last 3 reported months / 4.345). Never negative. */
export function weeksOfStock(
  onHand: number | null,
  recentMonthlyDemand: Array<number | null>,
  weeksPerMonth = WEEKS_PER_MONTH,
): number | null {
  if (onHand === null) return null;
  const avg = mean(recentMonthlyDemand);
  if (avg === null || avg <= 0) return null;
  return Math.max(0, onHand / (avg / weeksPerMonth));
}

export function daysOfCover(onHand: number | null, dailyDemand: number | null): number | null {
  if (onHand === null || dailyDemand === null || dailyDemand <= 0) return null;
  return Math.max(0, onHand / dailyDemand);
}

export type StockStatus = "out" | "critical" | "low" | "ok" | "over" | "negative" | "unknown";

export function stockStatus(
  onHand: number | null,
  weeks: number | null,
  limits = { critical: 2, low: 4, over: 26 },
): StockStatus {
  if (onHand === null) return "unknown";
  if (onHand < 0) return "negative";
  if (onHand === 0) return "out";
  if (weeks === null) return "unknown";
  if (weeks < limits.critical) return "critical";
  if (weeks < limits.low) return "low";
  if (weeks > limits.over) return "over";
  return "ok";
}

/* ========================================================== movement class */

/**
 * Classed on demand HITS (separate demand lines), not units — one fleet order
 * of 500 filters does not make a part fast-moving.
 */
export function movementClass(opts: {
  hitsPerYear: number | null;
  /** Rank among the location's parts, 0 = busiest. */
  hitRankPct?: number | null;
  thresholds?: { a: number; b: number; c: number };
}): { cls: MovementClass; why: string } {
  const t = opts.thresholds ?? { a: 12, b: 6, c: 2 };
  const h = opts.hitsPerYear;
  if (h === null) return { cls: "N", why: "No demand on record over the window, so it is a candidate for excess and obsolete." };
  if (h <= 0) return { cls: "N", why: "No demand at all over the window." };
  if (h >= t.a && (opts.hitRankPct ?? 0) <= 0.5) {
    return { cls: "A", why: `${h.toFixed(0)} separate demands a year, and in the busiest half of this location's parts.` };
  }
  if (h >= t.b) return { cls: "B", why: `${h.toFixed(0)} separate demands a year.` };
  if (h >= t.c) return { cls: "C", why: `${h.toFixed(0)} separate demands a year.` };
  return { cls: "D", why: `${h.toFixed(1)} separate demands a year — rare.` };
}

/* ================================================================= ageing  */

export type MovementVerdict = "normal" | "slow" | "excess" | "dead" | "unknown";

export function movementVerdict(opts: {
  onHand: number | null;
  monthlyDemand: number | null;
  slowMonths?: number;
  excessMonths?: number;
}): { verdict: MovementVerdict; monthsToSell: number | null; why: string } {
  const slow = opts.slowMonths ?? 6;
  const excess = opts.excessMonths ?? 12;
  if (opts.onHand === null) {
    return { verdict: "unknown", monthsToSell: null, why: "This location's balance is not tracked, so we cannot judge it." };
  }
  if (opts.monthlyDemand === null) {
    return { verdict: "unknown", monthsToSell: null, why: "No demand on record, so we cannot say how long the stock will take to sell." };
  }
  if (opts.monthlyDemand <= 0) {
    return { verdict: "dead", monthsToSell: null, why: "Nothing has sold over the window, so this stock is not moving." };
  }
  const months = opts.onHand / opts.monthlyDemand;
  if (months >= excess) return { verdict: "excess", monthsToSell: months, why: `At the recent pace this stock would take ${months.toFixed(0)} months to sell — past the ${excess}-month limit.` };
  if (months >= slow) return { verdict: "slow", monthsToSell: months, why: `At the recent pace this stock would take ${months.toFixed(0)} months to sell.` };
  return { verdict: "normal", monthsToSell: months, why: `At the recent pace this stock would sell in ${months.toFixed(1)} months.` };
}

export const AGE_BUCKETS = ["0-30", "31-90", "91-180", "181-365", "365+"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export function bucketFor(ageDays: number): AgeBucket {
  if (ageDays <= 30) return "0-30";
  if (ageDays <= 90) return "31-90";
  if (ageDays <= 180) return "91-180";
  if (ageDays <= 365) return "181-365";
  return "365+";
}

/** E&O provision = units x cost x the band for the age (100% for NLA). */
export function provision(opts: {
  buckets: Partial<Record<AgeBucket, number>>;
  unitCost: number | null;
  status?: string;
  bands?: { at180: number; at365: number; at730: number };
}): Result<{ value: number; byBucket: Array<{ bucket: AgeBucket; units: number; pct: number; value: number }> }> {
  if (opts.unitCost === null) {
    return unavailable("We do not hold a cost for this part, so its provision cannot be valued. Add a cost on the Parts page.");
  }
  const b = opts.bands ?? { at180: 25, at365: 50, at730: 100 };
  const nla = opts.status === "nla";
  const pctFor = (bucket: AgeBucket): number => {
    if (nla) return 100;
    if (bucket === "181-365") return b.at180;
    if (bucket === "365+") return b.at365;
    return 0;
  };
  const byBucket = AGE_BUCKETS.map((bucket) => {
    const units = opts.buckets[bucket] ?? 0;
    const pct = pctFor(bucket);
    return { bucket, units, pct, value: units * (opts.unitCost as number) * (pct / 100) };
  }).filter((x) => x.units > 0);
  return { available: true, value: byBucket.reduce((a, x) => a + x.value, 0), byBucket };
}

/* ============================================================= lost sales  */

export interface ComparableLocation { locationCode: string; partDemand: number; totalDemand: number }

/**
 * §5.6 estimated. Expected demand at a location = the part's share of demand
 * at comparable locations that stock it x this location's total demand.
 * Lost = expected - actual, on lines out of or nearly out of stock.
 * Fewer than 2 comparable locations reads "Cannot be measured", never 0.
 */
export function estimatedLostSales(opts: {
  comparables: ComparableLocation[];
  thisLocationTotalDemand: number | null;
  actualDemand: number | null;
  wasOutOfStock: boolean;
  minComparable?: number;
  minUnits?: number;
}): Result<{ expected: number; actual: number; lost: number; share: number; comparables: number }> {
  const minComp = opts.minComparable ?? 2;
  const usable = opts.comparables.filter((c) => c.totalDemand > 0);
  if (usable.length < minComp) {
    return unavailable(
      `Cannot be measured. We compare a location with others in its region that stock the same part, and only ${usable.length} ${usable.length === 1 ? "is" : "are"} comparable — we need at least ${minComp}.`,
    );
  }
  if (opts.thisLocationTotalDemand === null) {
    return unavailable("Cannot be measured. This location did not report its total demand for the period.");
  }
  if (!opts.wasOutOfStock) {
    return unavailable("Nothing was lost here: the part was on the shelf throughout the period.");
  }
  const shares = usable.map((c) => c.partDemand / c.totalDemand);
  const share = shares.reduce((a, b) => a + b, 0) / shares.length;
  const expected = share * opts.thisLocationTotalDemand;
  const actual = opts.actualDemand ?? 0;
  const lost = Math.max(0, expected - actual);
  const minUnits = opts.minUnits ?? 2;
  if (expected < minUnits) {
    return unavailable(`Cannot be measured. We would have expected under ${minUnits} units here, which is too few to call a lost sale.`);
  }
  return { available: true, expected, actual, lost, share, comparables: usable.length };
}

/* ======================================================= expected reorders */

/**
 * Next month's demand = recent monthly average x trend (clamped 0.5-1.5).
 * Expected order = what the customer needs for their target cover minus stock.
 * Likely date = when their cover falls below 4 weeks.
 */
export function expectedReorder(opts: {
  monthlyHistory: Array<number | null>;
  customerStock?: number | null;
  targetCoverMonths?: number;
  today: string;
  lastOrderOn?: string | null;
  typicalIntervalDays?: number | null;
}): Result<{
  nextMonthDemand: number;
  expectedUnits: number | null;
  likelyDate: string | null;
  trend: number;
  confidence: "low" | "medium" | "high";
  why: string;
}> {
  const known = opts.monthlyHistory.filter((v): v is number => typeof v === "number");
  if (known.length < 3) {
    return unavailable(`We need at least three months of orders to expect a next one, and this customer has ${known.length}.`);
  }
  const recent = mean(known.slice(-3));
  const earlier = mean(known.slice(-6, -3)) ?? recent;
  if (recent === null || recent <= 0) {
    return unavailable("This customer has not ordered in the recent months we look at, so there is nothing to project.");
  }
  const trend = clamp(earlier && earlier > 0 ? recent / earlier : 1, 0.5, 1.5);
  const nextMonthDemand = recent * trend;

  const cover = opts.targetCoverMonths ?? 2;
  const expectedUnits = opts.customerStock == null
    ? null
    : Math.max(0, nextMonthDemand * cover - opts.customerStock);

  let likelyDate: string | null = null;
  if (opts.customerStock != null && nextMonthDemand > 0) {
    const daily = nextMonthDemand / DAYS_PER_MONTH;
    const daysTo4Weeks = (opts.customerStock - nextMonthDemand * (4 / WEEKS_PER_MONTH)) / daily;
    const d = new Date(`${opts.today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Math.max(0, Math.round(daysTo4Weeks)));
    likelyDate = d.toISOString().slice(0, 10);
  } else if (opts.lastOrderOn && opts.typicalIntervalDays) {
    const d = new Date(`${opts.lastOrderOn}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Math.round(opts.typicalIntervalDays));
    likelyDate = d.toISOString().slice(0, 10);
  }

  const confidence = known.length >= 12 ? "high" : known.length >= 6 ? "medium" : "low";

  return {
    available: true,
    nextMonthDemand,
    expectedUnits,
    likelyDate,
    trend,
    confidence,
    why: `Their last three months averaged ${recent.toFixed(0)} units a month${trend !== 1 ? `, ${trend > 1 ? "rising" : "falling"} against the three before (x${trend.toFixed(2)})` : ""}. ${
      expectedUnits === null
        ? "We do not hold their own stock, so we cannot size the order itself — only the demand behind it."
        : `They aim to hold ${cover} months, so we expect an order of about ${Math.round(expectedUnits)} units.`
    } Confidence is ${confidence}, from ${known.length} months of history.`,
  };
}

/* ====================================================== data-quality score */

export interface QualityCheck {
  key: string;
  area: string;
  label: string;
  what: string;
  why: string;
  howToFix: string;
  who: string;
  bad: number | null;
  total: number | null;
  /** Money checks read "Not collected" and leave the score alone. */
  notCollected?: boolean;
  link?: string;
}

export interface QualityScore {
  score: number | null;
  byArea: Array<{ area: string; score: number | null; weight: number; checks: number }>;
  worst: QualityCheck[];
}

/** Each check scores 100 x (1 - share of bad items / 20%). Areas average
 *  their checks; the total weights the areas. */
export function qualityScore(
  checks: QualityCheck[],
  weights: Record<string, number>,
  criticalSharePct = 20,
): QualityScore {
  const scoreOf = (c: QualityCheck): number | null => {
    if (c.notCollected) return null;
    if (c.bad === null || c.total === null || c.total === 0) return null;
    const share = (c.bad / c.total) * 100;
    return clamp(100 * (1 - share / criticalSharePct), 0, 100);
  };

  const areas = [...new Set(checks.map((c) => c.area))];
  const byArea = areas.map((area) => {
    const own = checks.filter((c) => c.area === area);
    const scored = own.map(scoreOf).filter((s): s is number => s !== null);
    return {
      area,
      score: scored.length === 0 ? null : scored.reduce((a, b) => a + b, 0) / scored.length,
      weight: weights[area] ?? 0,
      checks: own.length,
    };
  });

  const usable = byArea.filter((a) => a.score !== null && a.weight > 0);
  const totalWeight = usable.reduce((a, b) => a + b.weight, 0);
  const score = totalWeight === 0
    ? null
    : usable.reduce((a, b) => a + (b.score as number) * b.weight, 0) / totalWeight;

  const worst = [...checks]
    .filter((c) => scoreOf(c) !== null)
    .sort((a, b) => (scoreOf(a) as number) - (scoreOf(b) as number))
    .slice(0, 5);

  return { score, byArea, worst };
}

export { mean, clamp, WEEKS_PER_MONTH, DAYS_PER_MONTH };
