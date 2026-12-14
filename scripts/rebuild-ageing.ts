/**
 * Rebuild `stock_age` from the stock and movements already loaded.
 *
 *   npm run ageing:rebuild                -- say what it would do, write nothing
 *   npm run ageing:rebuild -- --apply
 *   npm run ageing:rebuild:neon -- --apply
 *
 * The ageing page draws its chart from `stock_age`, which only the Al Amoudi
 * importer rebuilds. Everywhere else it is whatever the seeder left, so it
 * describes stock that is not on the shelf — and the page, rightly, now refuses
 * to draw rather than show a confident split of stock that is not there.
 *
 * Re-running the whole import would fix it and cost far too much: that script
 * replaces the catalogue, which undoes the duplicate-code merge and clears the
 * reorder plan. This touches one derived table and nothing else, so it is safe
 * to run against a live database and safe to run again.
 */
import { openStore, type Param } from "../server/db.ts";
import { ageOnHand } from "../lib/domain/ageing.ts";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const neon = argv.includes("--neon");
const only = argv.find((a) => a.startsWith("--company="))?.split("=")[1];

const url = neon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
if (neon && !url) { console.error("DATABASE_URL is not set."); process.exit(1); }

const store = await openStore(url ? { url } : undefined);

const locs = await store.query<{ code: string; company_code: string; name: string }>(
  "SELECT code, company_code, name FROM locations WHERE active = 1");
const companyOf = new Map(locs.map((l) => [l.code, l.company_code]));
const wanted = new Set(
  locs.filter((l) => !only || l.company_code === only).map((l) => l.code));
if (wanted.size === 0) { console.error(`No active location belongs to ${only}.`); process.exit(1); }

/* The balance, and every movement that could date it. */
const lines = await store.query<{ part_no: string; location_code: string; on_hand: number; as_of: string | null }>(
  "SELECT part_no, location_code, on_hand, as_of FROM stock_lines WHERE on_hand > 0");
const moves = await store.query<{ part_no: string; location_code: string; date: string; qty: number }>(
  "SELECT part_no, location_code, date, qty FROM movements");

const lots = new Map<string, Array<{ date: string; qty: number }>>();
const firstSeen = new Map<string, string>();          /* per location */
for (const m of moves) {
  if (!wanted.has(m.location_code)) continue;
  const key = `${m.part_no}|${m.location_code}`;
  (lots.get(key) ?? lots.set(key, []).get(key)!).push({ date: String(m.date), qty: Number(m.qty) });
  const seen = firstSeen.get(m.location_code);
  if (!seen || String(m.date) < seen) firstSeen.set(m.location_code, String(m.date));
}

/* The day the balance is true for: the shelf's own date, not the clock. */
const asOfOf = new Map<string, string>();
for (const l of lines) {
  if (!wanted.has(l.location_code)) continue;
  const d = l.as_of ? String(l.as_of) : null;
  const held = asOfOf.get(l.location_code);
  if (d && (!held || d > held)) asOfOf.set(l.location_code, d);
}

const rows: Param[][] = [];
const tally = new Map<string, { aged: number; fifo: number; floor: number; lines: number }>();
for (const l of lines) {
  if (!wanted.has(l.location_code)) continue;
  const co = companyOf.get(l.location_code) ?? "?";
  const key = `${l.part_no}|${l.location_code}`;
  const asOf = asOfOf.get(l.location_code) ?? firstSeen.get(l.location_code);
  const knownFrom = firstSeen.get(l.location_code);
  if (!asOf || !knownFrom) continue;                   /* nothing on record to date it by */
  const aged = ageOnHand({ onHand: Number(l.on_hand), movements: lots.get(key) ?? [], asOf, knownFrom });
  for (const b of aged.buckets) rows.push([l.part_no, l.location_code, b.bucket, b.units, aged.basis]);
  const t = tally.get(co) ?? { aged: 0, fifo: 0, floor: 0, lines: 0 };
  t.aged += aged.fromReceipts + aged.beforeReceipts;
  t.fifo += aged.fromReceipts;
  t.floor += aged.beforeReceipts;
  t.lines += 1;
  tally.set(co, t);
}

/* What it looks like today, so the change is legible before it is made. */
const before = await store.query<{ company_code: string; units: number }>(
  `SELECT l.company_code, SUM(sa.units) AS units FROM stock_age sa
     JOIN locations l ON l.code = sa.location_code GROUP BY l.company_code`);
const shelf = await store.query<{ company_code: string; units: number }>(
  `SELECT l.company_code, SUM(sl.on_hand) AS units FROM stock_lines sl
     JOIN locations l ON l.code = sl.location_code
    WHERE sl.on_hand > 0 AND l.active = 1 GROUP BY l.company_code`);
const by = (rs: typeof before) => new Map(rs.map((r) => [r.company_code, Math.round(Number(r.units))]));
const wasUnits = by(before), shelfUnits = by(shelf);

console.log("company   aged now      was    on shelf   dated   at a floor");
for (const [co, t] of [...tally].sort()) {
  console.log(
    `${co.padEnd(9)} ${String(Math.round(t.aged)).padStart(8)} ${String(wasUnits.get(co) ?? 0).padStart(8)}`
    + ` ${String(shelfUnits.get(co) ?? 0).padStart(11)} ${String(Math.round(t.fifo)).padStart(7)}`
    + ` ${String(Math.round(t.floor)).padStart(12)}`);
}

if (!apply) {
  console.log(`\n${rows.length} bucket rows would be written. Nothing was changed; add --apply to do it.`);
  await store.close();
} else {
  const codes = [...wanted];
  const marks = codes.map(() => "?").join(",");
  await store.run(`DELETE FROM stock_age WHERE location_code IN (${marks})`, codes);
  const COLS = ["part_no", "location_code", "bucket", "units", "basis"];
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    await store.run(
      `INSERT INTO stock_age (${COLS.join(", ")}) VALUES `
      + chunk.map(() => `(${COLS.map(() => "?").join(", ")})`).join(", "),
      chunk.flat() as Param[]);
  }
  console.log(`\n${rows.length} bucket rows written. The ageing page can draw again for these companies.`);
  await store.close();
}
