/**
 * §9 — every formula lives here as a pure function, and every one of them
 * can explain itself in plain words. The explanation is GENERATED from the
 * same function, never hand-written: in this product the explanation is the
 * feature (§15).
 *
 * Hard rule 1 runs through all of it: unknown is null, never 0. A result we
 * cannot compute is `{ available: false, reason }`, which the page prints.
 */

export interface Unavailable { available: false; reason: string }
export type Result<T> = (T & { available: true }) | Unavailable;

export const unavailable = (reason: string): Unavailable => ({ available: false, reason });

export const isAvailable = <T>(r: Result<T>): r is T & { available: true } => r.available;

/** A step in a "why this number?" explanation. */
export interface Step { label: string; value: string; note?: string }

export interface Explained<T> { value: T; steps: Step[]; summary: string }

export type MovementClass = "A" | "B" | "C" | "D" | "N";
export type ShipMode = "sea" | "air" | "road" | "vor";

export const WEEKS_PER_MONTH = 4.345;
export const DAYS_PER_MONTH = 30.44;

/** Mean of the finite values; null when there are none. Never 0 by default. */
export function mean(values: Array<number | null | undefined>): number | null {
  const real = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (real.length === 0) return null;
  return real.reduce((a, b) => a + b, 0) / real.length;
}

export function sum(values: Array<number | null | undefined>): number | null {
  const real = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (real.length === 0) return null;
  return real.reduce((a, b) => a + b, 0);
}

export function stdev(values: Array<number | null | undefined>): number | null {
  const real = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (real.length < 2) return null;
  const m = real.reduce((a, b) => a + b, 0) / real.length;
  const v = real.reduce((a, b) => a + (b - m) ** 2, 0) / (real.length - 1);
  return Math.sqrt(v);
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Inverse normal CDF (Acklam), for turning a service level into a z-score. */
export function zFromServiceLevel(p: number): number {
  const pp = clamp(p, 0.5001, 0.9999);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let q: number, r: number;
  if (pp < pl) {
    q = Math.sqrt(-2 * Math.log(pp));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
           ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (pp <= 1 - pl) {
    q = pp - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
           (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  q = Math.sqrt(-2 * Math.log(1 - pp));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
          ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

/** Deterministic pseudo-random, so the seed and the tests never drift. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
