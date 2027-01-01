/**
 * §9 Forecast — a monthly forecast per part per location on the real calendar.
 *
 * Spare parts are mostly intermittent, so Croston is a default CANDIDATE, not
 * an exception. A challenger method only replaces the default when it clearly
 * beats it on that part's own history.
 */
import { DAYS_PER_MONTH, clamp, mean, stdev, type Result, unavailable } from "./types.ts";

export type Method =
  | "level" | "seasonal" | "damped" | "smoothing" | "lastyear" | "croston" | "tsb" | "adida" | "imapa" | "blend";

export const METHOD_LABELS: Record<Method, string> = {
  level: "Level average",
  seasonal: "Seasonal average",
  damped: "Damped trend",
  smoothing: "Exponential smoothing",
  lastyear: "Same month last year, grown",
  croston: "Croston (for stop-start demand)",
  tsb: "TSB (stop-start demand that is fading)",
  adida: "ADIDA (stop-start demand, summed into longer periods)",
  imapa: "IMAPA (stop-start demand, several period lengths averaged)",
  blend: "A blend of two methods",
};

export interface History { month: string; units: number | null; hits?: number | null }

export interface Forecast {
  available: true;
  monthly: number;            // expected units per month
  daily: number;
  method: Method;
  methodLabel: string;
  /** Mean absolute error as a share of the mean, from the honest back-test. */
  errorPct: number | null;
  /** Whether it runs high (+) or low (-), as a share of the mean, over the same back-test. */
  biasPct: number | null;
  /** The month's demand as a range read off this part's own months, where there are enough: half the time it is at most p50, and so on. */
  range: { p50: number; p80: number; p95: number } | null;
  intermittent: boolean;
  seasonality: number[] | null;
  steps: Array<{ label: string; value: string; note?: string }>;
  summary: string;
}

/* ---------------------------------------------------------------- cleaning */

/** Caps obvious spikes and lifts stock-out dips, so neither distorts the fit. */
export function cleanHistory(
  history: History[],
  opts?: { stockoutMonths?: Set<string>; spikeFactor?: number },
): History[] {
  const spike = opts?.spikeFactor ?? 4;
  const real = history.map((h) => h.units).filter((v): v is number => typeof v === "number");
  if (real.length < 3) return history;
  const m = real.reduce((a, b) => a + b, 0) / real.length;
  const cap = m * spike;
  return history.map((h) => {
    if (h.units === null || h.units === undefined) return h;
    if (opts?.stockoutMonths?.has(h.month) && h.units < m) {
      /* an empty bin is not low demand; lift it to the usual level and say so */
      return { ...h, units: m };
    }
    return { ...h, units: Math.min(h.units, cap) };
  });
}

/** True when more than 40% of months saw no demand at all. */
export function isIntermittent(history: History[]): boolean {
  const known = history.filter((h) => h.units !== null && h.units !== undefined);
  if (known.length === 0) return true;
  const zeros = known.filter((h) => (h.units as number) <= 0).length;
  return zeros / known.length > 0.4;
}

/* ---------------------------------------------------------------- methods  */

function levelAverage(h: History[]): number | null {
  return mean(h.slice(-6).map((x) => x.units));
}

function exponentialSmoothing(h: History[], alpha = 0.3): number | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  if (vals.length === 0) return null;
  let s = vals[0];
  for (let i = 1; i < vals.length; i++) s = alpha * vals[i] + (1 - alpha) * s;
  return s;
}

function dampedTrend(h: History[], phi = 0.8): number | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  if (vals.length < 4) return null;
  const half = Math.floor(vals.length / 2);
  const a = mean(vals.slice(0, half));
  const b = mean(vals.slice(half));
  if (a === null || b === null) return null;
  const perMonth = (b - a) / Math.max(1, vals.length - half);
  return Math.max(0, b + perMonth * phi);
}

function sameMonthLastYear(h: History[], growth = 1): number | null {
  if (h.length < 13) return null;
  const v = h[h.length - 12].units;
  return typeof v === "number" ? Math.max(0, v * growth) : null;
}

/**
 * Croston: forecast the size of a demand and the gap between demands
 * separately, then divide. The right default for a parts catalogue.
 */
export function croston(h: History[], alpha = 0.2): { rate: number; interval: number } | null {
  const vals = h.map((x) => (typeof x.units === "number" ? x.units : null));
  let size: number | null = null;
  let interval: number | null = null;
  let gap = 0;
  let seen = 0;
  for (const v of vals) {
    if (v === null) { gap += 1; continue; }
    gap += 1;
    if (v <= 0) continue;
    seen += 1;
    size = size === null ? v : alpha * v + (1 - alpha) * size;
    interval = interval === null ? gap : alpha * gap + (1 - alpha) * interval;
    gap = 0;
  }
  if (size === null || interval === null || seen < 2) return null;
  return { rate: size / Math.max(1, interval), interval };
}

/**
 * TSB (Teunter, Syntetos, Babai): like Croston, but the CHANCE of a demand is
 * updated every month, sold or not, so a part that is dying fades towards
 * nought instead of holding its old rate for ever.
 */
export function tsb(h: History[], alphaSize = 0.2, alphaChance = 0.1): number | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  const firstAt = vals.findIndex((v) => v > 0);
  if (firstAt < 0 || vals.filter((v) => v > 0).length < 2) return null;
  let size = vals[firstAt];
  let chance = vals.filter((v) => v > 0).length / vals.length;
  for (const v of vals.slice(firstAt + 1)) {
    if (v > 0) { size = alphaSize * v + (1 - alphaSize) * size; chance = alphaChance + (1 - alphaChance) * chance; }
    else chance = (1 - alphaChance) * chance;
  }
  return size * chance;
}

/** Sum the months into blocks of `k` (newest block complete), smooth the blocks, and give it back per month. */
function aggregated(vals: number[], k: number, alpha = 0.2): number | null {
  const blocks: number[] = [];
  for (let end = vals.length; end - k >= 0; end -= k) blocks.unshift(vals.slice(end - k, end).reduce((a, b) => a + b, 0));
  if (blocks.length < 2) return null;
  let sm = blocks[0];
  for (const b of blocks.slice(1)) sm = alpha * b + (1 - alpha) * sm;
  return sm / k;
}

/**
 * ADIDA (Nikolopoulos et al.): demand summed over the usual gap between
 * demands is no longer stop-start, so it can be smoothed plainly.
 */
export function adida(h: History[]): number | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  const hits = vals.filter((v) => v > 0).length;
  if (hits < 2) return null;
  return aggregated(vals, Math.max(1, Math.min(6, Math.round(vals.length / hits))));
}

/** IMAPA: ADIDA at every block length up to the usual gap, averaged, so no one length has to be right. */
export function imapa(h: History[]): number | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  const hits = vals.filter((v) => v > 0).length;
  if (hits < 2) return null;
  const top = Math.max(1, Math.min(6, Math.round(vals.length / hits)));
  const each = Array.from({ length: top }, (_, i) => aggregated(vals, i + 1)).filter((v): v is number => v !== null);
  return each.length ? each.reduce((a, b) => a + b, 0) / each.length : null;
}

/**
 * The month's demand as a range, read off the part's own months rather than a
 * bell curve: stop-start demand is mostly noughts with the odd large order,
 * which no bell curve describes. Newer months count for more. Null under six
 * months of history.
 */
export function demandRange(h: History[], months = 1): { p50: number; p80: number; p95: number; at: (q: number) => number } | null {
  const vals = h.map((x) => x.units).filter((v): v is number => typeof v === "number");
  if (vals.length < 6) return null;
  /* every run of `months` months in a row, weighted towards the recent ones */
  const k = Math.max(1, Math.round(months));
  const sums: Array<{ v: number; w: number }> = [];
  for (let i = 0; i + k <= vals.length; i++) {
    sums.push({ v: vals.slice(i, i + k).reduce((a, b) => a + b, 0), w: 0.5 + (i + k) / vals.length });
  }
  if (sums.length < 4) return null;
  sums.sort((a, b) => a.v - b.v);
  const total = sums.reduce((a, b) => a + b.w, 0);
  const at = (q: number) => {
    let acc = 0;
    for (const x of sums) { acc += x.w; if (acc / total >= q) return x.v; }
    return sums[sums.length - 1].v;
  };
  return { p50: at(0.5), p80: at(0.8), p95: at(0.95), at };
}

/** Seasonality as a ratio to the 12-month average, pulled toward the group's
 *  pattern when the part's own history is thin or noisy. */
export function seasonality(
  h: History[],
  groupPattern?: number[] | null,
): number[] | null {
  if (h.length < 12) return groupPattern ?? null;
  const byMonth: number[][] = Array.from({ length: 12 }, () => []);
  for (const x of h) {
    if (typeof x.units !== "number") continue;
    const m = Number(x.month.slice(5, 7)) - 1;
    if (m >= 0 && m < 12) byMonth[m].push(x.units);
  }
  const overall = mean(h.map((x) => x.units));
  if (overall === null || overall <= 0) return groupPattern ?? null;
  const years = Math.floor(h.length / 12);
  /* thin history leans on the group; a full two years stands on its own */
  const ownWeight = clamp(years / 2, 0.2, 1);
  return byMonth.map((vals, i) => {
    const own = vals.length === 0 ? null : (vals.reduce((a, b) => a + b, 0) / vals.length) / overall;
    const group = groupPattern?.[i] ?? 1;
    if (own === null) return group;
    return ownWeight * own + (1 - ownWeight) * group;
  });
}

/* ------------------------------------------------------- the honest score  */

/** Re-runs the forecast as of 1, 2 and 3 months ago and compares it with what
 *  actually sold. Returns the mean absolute error as a share of the mean. */
export function backTest(h: History[], pick: (hist: History[]) => number | null): number | null {
  return backTestDetail(h, pick)?.error ?? null;
}

/**
 * The same test over the last six months, with the BIAS as well: a method
 * that is always a little high ties cash up, one always a little low runs
 * out, and the average error alone cannot tell the two apart from noise.
 */
export function backTestDetail(h: History[], pick: (hist: History[]) => number | null, backs = [1, 2, 3, 4, 5, 6]): { error: number; bias: number } | null {
  const base = mean(h.map((x) => x.units));
  if (base === null || base <= 0) return null;
  let abs = 0, signed = 0, n = 0;
  for (const back of backs) {
    if (h.length - back < 4) continue;
    const actual = h[h.length - back].units;
    if (typeof actual !== "number") continue;
    const predicted = pick(h.slice(0, h.length - back));
    if (predicted === null) continue;
    abs += Math.abs(predicted - actual); signed += predicted - actual; n++;
  }
  return n === 0 ? null : { error: abs / n / base, bias: signed / n / base };
}

/* ------------------------------------------------------------- the choice  */

export interface ForecastOptions {
  groupPattern?: number[] | null;
  stockoutMonths?: Set<string>;
  /** The month being forecast, "YYYY-MM"; used to apply seasonality. */
  forMonth?: string;
  minMonths?: number;
  /** Units customers asked for and the shelf could not give, already added to the history; said in the steps. */
  unservedUnits?: number;
}

export function forecast(history: History[], opts: ForecastOptions = {}): Result<Omit<Forecast, "available">> {
  const minMonths = opts.minMonths ?? 3;
  const known = history.filter((h) => h.units !== null && h.units !== undefined);
  if (known.length < minMonths) {
    return unavailable(
      `There are only ${known.length} months of demand on record. We need at least ${minMonths} before we will forecast, rather than guess.`,
    );
  }

  const cleaned = cleanHistory(history, { stockoutMonths: opts.stockoutMonths });
  const intermittent = isIntermittent(cleaned);
  const season = seasonality(cleaned, opts.groupPattern);

  const candidates: Array<{ method: Method; value: number | null; fn: (h: History[]) => number | null }> = [
    { method: "level", value: levelAverage(cleaned), fn: levelAverage },
    { method: "smoothing", value: exponentialSmoothing(cleaned), fn: (h) => exponentialSmoothing(h) },
    { method: "damped", value: dampedTrend(cleaned), fn: (h) => dampedTrend(h) },
    { method: "lastyear", value: sameMonthLastYear(cleaned), fn: (h) => sameMonthLastYear(h) },
  ];
  const cro = croston(cleaned);
  if (cro) candidates.push({ method: "croston", value: cro.rate, fn: (h) => croston(h)?.rate ?? null });
  /* more methods made for stop-start demand, tried only where the demand is stop-start */
  if (intermittent) {
    candidates.push({ method: "tsb", value: tsb(cleaned), fn: (h) => tsb(h) });
    candidates.push({ method: "adida", value: adida(cleaned), fn: adida });
    candidates.push({ method: "imapa", value: imapa(cleaned), fn: imapa });
  }

  /* the default: Croston where demand is stop-start, otherwise the level average */
  const defaultMethod: Method = intermittent && cro ? "croston" : "level";
  const def = candidates.find((c) => c.method === defaultMethod) ?? candidates[0];
  /* Scored on the average miss AND on leaning one way: half the bias is
     added to the error, so a method that is steadily high or low does not
     win on a lucky average. */
  const score = (d: { error: number; bias: number } | null) => (d === null ? null : d.error + 0.5 * Math.abs(d.bias));
  const defDetail = backTestDetail(cleaned, def.fn);
  const defScore = score(defDetail);

  let chosen = def;
  let chosenDetail = defDetail;
  let chosenScore = defScore;
  for (const c of candidates) {
    if (c.method === def.method || c.value === null) continue;
    const d = backTestDetail(cleaned, c.fn);
    const sc = score(d);
    if (sc === null || defScore === null) continue;
    /* "clearly beats it": at least 15% better, not a coin toss */
    if (sc < defScore * 0.85 && (chosenScore === null || sc < chosenScore)) {
      chosen = c; chosenDetail = d; chosenScore = sc;
    }
  }
  const chosenErr = chosenDetail?.error ?? null;

  if (chosen.value === null) {
    return unavailable("We have months on record but none of the methods could fit them. Check the demand history for this part.");
  }

  let monthly = Math.max(0, chosen.value);
  const steps: Array<{ label: string; value: string; note?: string }> = [
    { label: "Months of demand used", value: String(known.length) },
    ...(opts.unservedUnits && opts.unservedUnits > 0 ? [{
      label: "Demand the shelf could not serve", value: `${opts.unservedUnits.toFixed(0)} units added back`,
      note: "Customers asked for these while the shelf was empty. Sales alone would understate what was wanted.",
    }] : []),
    { label: "Demand pattern", value: intermittent ? "Stop-start" : "Steady", note: intermittent ? "Most months see no demand at all, so Croston is the first choice." : undefined },
    { label: "Method chosen", value: METHOD_LABELS[chosen.method], note: chosen.method === def.method ? "The default for this pattern." : "It beat the default by more than 15% on this part's own history." },
    { label: "Base forecast", value: `${monthly.toFixed(1)} a month` },
  ];

  if (season && opts.forMonth) {
    const m = Number(opts.forMonth.slice(5, 7)) - 1;
    const factor = season[m];
    if (Number.isFinite(factor) && factor > 0) {
      monthly = monthly * factor;
      steps.push({
        label: "Seasonal adjustment",
        value: `x ${factor.toFixed(2)}`,
        note: factor > 1.05 ? "This month is usually busier than average for this part group."
          : factor < 0.95 ? "This month is usually quieter than average for this part group."
          : "This month is about average.",
      });
    }
  }

  steps.push({ label: "Forecast", value: `${monthly.toFixed(1)} units a month` });
  if (chosenErr !== null) {
    steps.push({
      label: "How well it has done",
      value: `${(chosenErr * 100).toFixed(0)}% average error`,
      note: "Measured by re-running this forecast as it stood one, two and three months ago and comparing it with what actually sold.",
    });
    const bias = chosenDetail!.bias;
    if (Math.abs(bias) >= 0.1) {
      steps.push({ label: "Which way it leans", value: `${bias > 0 ? "High" : "Low"} by ${(Math.abs(bias) * 100).toFixed(0)}%`,
        note: bias > 0 ? "It has tended to forecast more than sold, which ties up stock." : "It has tended to forecast less than sold, which risks running out." });
    }
  } else {
    steps.push({ label: "How well it has done", value: "Not enough history to score it yet" });
  }
  /* off the months as they were: the large orders the cleaning caps are exactly what a range must show */
  const spread = demandRange(history);
  if (spread && intermittent) {
    steps.push({ label: "A month's demand, as a range", value: `usually up to ${spread.p80.toFixed(0)}, rarely more than ${spread.p95.toFixed(0)}`,
      note: "Read off this part's own months. Half of them saw " + (spread.p50 <= 0 ? "no demand at all." : `${spread.p50.toFixed(0)} or fewer.`) });
  }

  return {
    available: true,
    monthly,
    daily: monthly / DAYS_PER_MONTH,
    method: chosen.method,
    methodLabel: METHOD_LABELS[chosen.method],
    errorPct: chosenErr,
    biasPct: chosenDetail?.bias ?? null,
    range: spread ? { p50: spread.p50, p80: spread.p80, p95: spread.p95 } : null,
    intermittent,
    seasonality: season,
    steps,
    summary: `${METHOD_LABELS[chosen.method]} over ${known.length} months gives ${monthly.toFixed(1)} units a month${chosenErr !== null ? `, with an average error of ${(chosenErr * 100).toFixed(0)}%` : ""}.`,
  };
}

export { stdev };
