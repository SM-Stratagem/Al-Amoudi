/**
 * §3.5 Formatters.
 * Every one returns "—" for null / undefined / NaN. Hard rule 1: unknown is
 * never 0, so a formatter never invents a figure it was not given.
 */

export const DASH = "—";

const isNil = (v: unknown): v is null | undefined =>
  v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v));

/* ---------------------------------------------------------------- numbers */

/** What somebody typed in a number box. "50,000" is fifty thousand and "1,5"
 *  is one and a half; null is empty, undefined is not (yet) a number. */
export function parseTyped(raw: string): number | null | undefined {
  const s = raw.replace(/\s/g, "");
  if (s === "") return null;
  const grouped = /^-?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(s) || (s.match(/,/g)?.length ?? 0) > 1;
  const cleaned = grouped ? s.replace(/,/g, "") : s.replace(",", ".");
  return /^-?(\d+\.?\d*|\.\d+)$/.test(cleaned) ? Number(cleaned) : undefined;
}

export function formatNumber(v: number | null | undefined, decimals = 0): string {
  if (isNil(v)) return DASH;
  return v.toLocaleString("en-GB", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** 12,345 — or compact 12.3K once asked. */
export function formatUnits(v: number | null | undefined, opts?: { compact?: boolean }): string {
  if (isNil(v)) return DASH;
  if (opts?.compact && Math.abs(v) >= 1000) {
    return v.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
  }
  return Math.round(v).toLocaleString("en-GB");
}

/** Currency-aware decimals: 3 for KWD/BHD/OMR, 0 for JPY, else 2. */
const THREE_DP = new Set(["KWD", "BHD", "OMR", "JOD", "TND", "LYD"]);
const ZERO_DP = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);

export function currencyDecimals(currency: string): number {
  const c = currency.toUpperCase();
  if (THREE_DP.has(c)) return 3;
  if (ZERO_DP.has(c)) return 0;
  return 2;
}

export function formatMoney(
  v: number | null | undefined,
  currency = "AED",
  opts?: { compact?: boolean; noSymbol?: boolean },
): string {
  if (isNil(v)) return DASH;
  const d = currencyDecimals(currency);
  if (opts?.compact && Math.abs(v) >= 10_000) {
    const body = v.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
    return opts.noSymbol ? body : `${currency} ${body}`;
  }
  const body = v.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d });
  return opts?.noSymbol ? body : `${currency} ${body}`;
}

/** 0.873 -> "87.3%". Pass alreadyPercent for a 0–100 input. */
export function formatPct(
  v: number | null | undefined,
  opts?: { decimals?: number; alreadyPercent?: boolean; signed?: boolean },
): string {
  if (isNil(v)) return DASH;
  const n = opts?.alreadyPercent ? v : v * 100;
  const d = opts?.decimals ?? (Math.abs(n) >= 10 ? 0 : 1);
  const sign = opts?.signed && n > 0 ? "+" : "";
  return `${sign}${n.toFixed(d)}%`;
}

export function formatWeeks(v: number | null | undefined): string {
  if (isNil(v)) return DASH;
  if (v < 0) return "0 weeks";
  if (v >= 52) return "52+ weeks";
  if (v >= 1 && v < 1.05) return "1 week";
  return `${v.toFixed(1)} weeks`;
}

export function formatDays(v: number | null | undefined): string {
  if (isNil(v)) return DASH;
  const n = Math.round(v);
  return n === 1 ? "1 day" : `${formatNumber(n)} days`;
}

export function formatBytes(v: number | null | undefined): string {
  if (isNil(v)) return DASH;
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

/* ------------------------------------------------------------------ dates */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Parses YYYY-MM-DD / YYYY-MM / epoch ms. Returns null rather than guessing. */
export function toDate(v: string | number | null | undefined): Date | null {
  if (isNil(v)) return null;
  if (typeof v === "number") { const d = new Date(v); return Number.isNaN(+d) ? null : d; }
  const s = String(v).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, 1));
  const d = new Date(s);
  return Number.isNaN(+d) ? null : d;
}

/** "30 Sep", with the year added when it is not this year. */
export function formatDateShort(v: string | number | null | undefined): string {
  const d = toDate(v);
  if (!d) return DASH;
  const thisYear = new Date().getUTCFullYear();
  const y = d.getUTCFullYear();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${y === thisYear ? "" : ` ${y}`}`;
}

export function formatDate(v: string | number | null | undefined): string {
  const d = toDate(v);
  if (!d) return DASH;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Sep 2026" from "2026-09". */
export function formatMonth(v: string | null | undefined, opts?: { long?: boolean }): string {
  const d = toDate(v);
  if (!d) return DASH;
  const m = MONTHS[d.getUTCMonth()];
  return opts?.long ? `${m} ${d.getUTCFullYear()}` : `${m} ${String(d.getUTCFullYear()).slice(2)}`;
}

export function formatDateTime(v: string | number | null | undefined): string {
  const d = toDate(v);
  if (!d) return DASH;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${formatDateShort(typeof v === "number" ? v : v!)} ${hh}:${mm}`;
}

export function relativeTime(v: string | number | null | undefined, now = Date.now()): string {
  const d = toDate(v);
  if (!d) return DASH;
  const diff = now - d.getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day} days ago`;
  return formatDateShort(v);
}

/** Positive = in the future. Null when the date cannot be read. */
export function daysFromNow(v: string | number | null | undefined, now = Date.now()): number | null {
  const d = toDate(v);
  if (!d) return null;
  return Math.round((d.getTime() - now) / 86_400_000);
}

export function daysBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  const da = toDate(a); const db = toDate(b);
  if (!da || !db) return null;
  return Math.round((db.getTime() - da.getTime()) / 86_400_000);
}

/* The company's today, not UTC's, and not the reader's laptop clock either
   — a buyer in London looking at Al Amoudi's stock still means Dubai's day.
   The server uses the same zone; see TIMEZONE in server/ctx.ts. */
export const TIMEZONE = "Asia/Dubai";

export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

/** The hour of the day at the company (0-23). The same on the server (UTC on
 *  the host) and in the browser, so a greeting rendered on one and hydrated
 *  on the other agrees. */
export function businessHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", hourCycle: "h23" }).format(now));
}

export function addDaysIso(iso: string, days: number): string {
  const d = toDate(iso);
  if (!d) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function monthOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return String(iso).slice(0, 7);
}

/* ------------------------------------------------------- freshness / as-of */

export type Cadence = "daily" | "monthly" | "file";
export type FreshState = "fresh" | "ageing" | "stale" | "none";

const THRESHOLDS: Record<Cadence, { fresh: number; stale: number }> = {
  daily: { fresh: 2, stale: 7 },
  monthly: { fresh: 45, stale: 75 },
  file: { fresh: 30, stale: 90 },
};

export function freshness(
  asOf: string | number | null | undefined,
  cadence: Cadence = "daily",
  now = Date.now(),
): { state: FreshState; ageDays: number | null; label: string } {
  const d = toDate(asOf);
  if (!d) return { state: "none", ageDays: null, label: "No data yet" };
  const ageDays = Math.max(0, Math.floor((now - d.getTime()) / 86_400_000));
  const t = THRESHOLDS[cadence];
  const state: FreshState = ageDays <= t.fresh ? "fresh" : ageDays <= t.stale ? "ageing" : "stale";
  const label =
    state === "fresh" ? "Up to date" : state === "ageing" ? "Getting old" : "Out of date";
  return { state, ageDays, label };
}

export const SOURCE_LABELS: Record<string, string> = {
  erp: "ERP",
  crm: "CRM",
  counter: "Lost-sale log",
  file: "File import",
  manual: "Entered by hand",
  plan: "Reorder plan",
  shipments: "Shipments",
  seed: "Demo data",
  computed: "Worked out here",
};

export function sourceLabel(source: string | null | undefined): string | null {
  if (!source) return null;
  return SOURCE_LABELS[source] ?? source;
}

export function asOfLabel(asOf: string | number | null | undefined, source?: string | null): string {
  const d = formatDateShort(asOf);
  const s = sourceLabel(source);
  if (d === DASH) return s ? `No data yet · ${s}` : "No data yet";
  return s ? `as of ${d} · ${s}` : `as of ${d}`;
}

/* --------------------------------------------------------------- plurals  */

export function plural(n: number | null | undefined, one: string, many = `${one}s`): string {
  if (isNil(n)) return many;
  return n === 1 ? one : many;
}

export function countLabel(n: number | null | undefined, one: string, many = `${one}s`): string {
  if (isNil(n)) return `${DASH} ${many}`;
  return `${formatNumber(n)} ${plural(n, one, many)}`;
}

/** "a, b and c" */
export function listSentence(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "08:05", in the browser's own time. */
export function formatTime(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return DASH;
  const d = new Date(v);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
