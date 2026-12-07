/**
 * §9 Forecast — a monthly forecast per part per location on the real calendar.
 *
 * Spare parts are mostly intermittent, so Croston is a default CANDIDATE, not
 * an exception. A challenger method only replaces the default when it clearly
 * beats it on that part's own history.
 */
import { DAYS_PER_MONTH, clamp, mean, stdev, type Result, unavailable } from "./types.ts";

export type Method =
  | "level" | "seasonal" | "damped" | "smoothing" | "lastyear" | "croston" | "blend";

export const METHOD_LABELS: Record<Method, string> = {
  level: "Level average",
  seasonal: "Seasonal average",
  damped: "Damped trend",
  smoothing: "Exponential smoothing",
  lastyear: "Same month last year, grown",
  croston: "Croston (for stop-start demand)",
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
  const errs: number[] = [];
  const base = mean(h.map((x) => x.units));
  if (base === null || base <= 0) return null;
  for (const back of [1, 2, 3]) {
    if (h.length - back < 4) continue;
    const past = h.slice(0, h.length - back);
    const actual = h[h.length - back].units;
    if (typeof actual !== "number") continue;
    const predicted = pick(past);
    if (predicted === null) continue;
    errs.push(Math.abs(predicted - actual));
  }
  if (errs.length === 0) return null;
  return (errs.reduce((a, b) => a + b, 0) / errs.length) / base;
}

/* ------------------------------------------------------------- the choice  */

export interface ForecastOptions {
  groupPattern?: number[] | null;
  stockoutMonths?: Set<string>;
  /** The month being forecast, "YYYY-MM"; used to apply seasonality. */
  forMonth?: string;
  minMonths?: number;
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

  /* the default: Croston where demand is stop-start, otherwise the level average */
  const defaultMethod: Method = intermittent && cro ? "croston" : "level";
  const def = candidates.find((c) => c.method === defaultMethod) ?? candidates[0];
  const defErr = backTest(cleaned, def.fn);

  let chosen = def;
  let chosenErr = defErr;
  for (const c of candidates) {
    if (c.method === def.method || c.value === null) continue;
    const err = backTest(cleaned, c.fn);
    if (err === null || defErr === null) continue;
    /* "clearly beats it": at least 15% better, not a coin toss */
    if (err < defErr * 0.85 && (chosenErr === null || err < chosenErr)) {
      chosen = c; chosenErr = err;
    }
  }

  if (chosen.value === null) {
    return unavailable("We have months on record but none of the methods could fit them. Check the demand history for this part.");
  }

  let monthly = Math.max(0, chosen.value);
  const steps: Array<{ label: string; value: string; note?: string }> = [
    { label: "Months of demand used", value: String(known.length) },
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
  } else {
    steps.push({ label: "How well it has done", value: "Not enough history to score it yet" });
  }

  return {
    available: true,
    monthly,
    daily: monthly / DAYS_PER_MONTH,
    method: chosen.method,
    methodLabel: METHOD_LABELS[chosen.method],
    errorPct: chosenErr,
    intermittent,
    seasonality: season,
    steps,
    summary: `${METHOD_LABELS[chosen.method]} over ${known.length} months gives ${monthly.toFixed(1)} units a month${chosenErr !== null ? `, with an average error of ${(chosenErr * 100).toFixed(0)}%` : ""}.`,
  };
}

export { stdev };
