/** Deterministic randomness, so everyone sees the same demo company. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  private r: () => number;
  constructor(seed: number) { this.r = mulberry32(seed); }
  next(): number { return this.r(); }
  int(lo: number, hi: number): number { return lo + Math.floor(this.r() * (hi - lo + 1)); }
  float(lo: number, hi: number): number { return lo + this.r() * (hi - lo); }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.r() * xs.length)]; }
  weighted<T>(xs: ReadonlyArray<readonly [T, number]>): T {
    const total = xs.reduce((a, [, w]) => a + w, 0);
    let t = this.r() * total;
    for (const [v, w] of xs) { t -= w; if (t <= 0) return v; }
    return xs[xs.length - 1][0];
  }
  chance(p: number): boolean { return this.r() < p; }
  shuffle<T>(xs: T[]): T[] {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.r() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  /** Poisson draw, for demand hits in a month. */
  poisson(lambda: number): number {
    if (lambda <= 0) return 0;
    if (lambda > 30) {
      /* normal approximation keeps big lambdas fast */
      const u1 = Math.max(1e-9, this.r()), u2 = this.r();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      return Math.max(0, Math.round(lambda + z * Math.sqrt(lambda)));
    }
    const L = Math.exp(-lambda);
    let k = 0, p = 1;
    do { k++; p *= this.r(); } while (p > L);
    return k - 1;
  }
  /** Quantity on a demand line: small, geometric, occasionally larger. */
  geometric(p: number, max = 40): number {
    let k = 1;
    while (k < max && this.r() > p) k++;
    return k;
  }
  /** Power-law draw in [1, max]. */
  powerLaw(max: number, alpha = 2.2): number {
    const u = this.r();
    const v = Math.pow(1 - u * (1 - Math.pow(max, 1 - alpha)), 1 / (1 - alpha));
    return Math.max(1, Math.min(max, Math.round(v)));
  }
}

/* The company's today, not UTC's. Al Amoudi trades at UTC+4, so between
   midnight and 4am local a UTC date is still yesterday — which is how a
   re-seed run at 00:14 Dubai time produced data dated the day before.
   PF_TIMEZONE overrides it for a company somewhere else. Mirrors
   server/ctx.ts; en-CA formats as YYYY-MM-DD. */
export const TIMEZONE = process.env.PF_TIMEZONE ?? "Asia/Dubai";

export function companyToday(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(at);
}

export function monthsEndingNow(count: number, today = new Date()): string[] {
  /* anchor on the company's month, for the same reason */
  const [y, m] = companyToday(today).split("-").map(Number);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

export function daysInMonth(month: string): number {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The last usable day of a month: never past today, so the demo never
 *  carries a date in the future. */
export function lastDayOf(month: string, today = new Date()): number {
  const full = daysInMonth(month);
  /* The company's day, not UTC's. Read in UTC, the hours either side of
     midnight in Dubai put the seeder a day behind the rest of the product:
     the dashboard asks for "today" and the data stops at yesterday, so the
     day's sales column is empty and the only thing dated today is a
     handful of credit notes, which reads as a day in the red. */
  const here = companyToday(today);
  if (month !== here.slice(0, 7)) return full;
  return Math.min(full, Number(here.slice(8, 10)));
}

export function dayIso(month: string, day: number): string {
  return `${month}-${String(day).padStart(2, "0")}`;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round(
    (new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000,
  );
}
