/**
 * One part number, one shelf.
 *
 *   npm run merge:dupes            -- say what it would do, change nothing
 *   npm run merge:dupes -- --apply -- do it
 *   npm run merge:dupes:neon -- --apply
 *
 * Al Amoudi's ERP holds 41-110, 41-110., 41-110* and 41-110... as four
 * separate parts. Each carries its own shelf balance, so the quantity in the
 * building is split between them: one copy reads negative while another has
 * the stock, and the reorder plan buys against a fraction of the demand.
 *
 * Two codes are the same part when they match on letters and digits alone —
 * punctuation in these numbers is somebody's keystroke, not meaning. The
 * descriptions bear it out: 20765678T and 20765678-T are both HOSE ASM HTR,
 * 04483443 and 04483443+ are both GASKET TIMING.
 *
 * Nothing is deleted. The codes that lose become superseded by the one that
 * wins, which is how this system already says "that number is now this one",
 * and the whole mapping is written to the imports log so it can be read back.
 */
import { openStore, type Param } from "../server/db.ts";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const neon = argv.includes("--neon");

/** Letters and digits only: what the storeman reads off the box. */
const core = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const dirt = (code: string) => code.length - core(code).length;

/** Every table that names a part, and how a duplicate is folded in. */
const REPOINT = [
  "movements", "lost_sales", "cores", "shipment_lines", "transfer_lines",
  "stock_age", "price_history", "price_rules", "msl_rules", "reorder_drafts", "fitment",
] as const;

type Row = Record<string, unknown>;

async function main() {
  const url = neon ? (process.env.DATABASE_URL ?? process.env.POSTGRES_URL) : undefined;
  if (neon && !url) { console.error("DATABASE_URL is not set."); process.exit(1); }
  const store = await openStore(url ? { url } : undefined);

  const parts = await store.query<{ part_no: string; name: string }>(
    "SELECT part_no, name FROM parts ORDER BY part_no");

  /* group by the bare number */
  const groups = new Map<string, Array<{ part_no: string; name: string }>>();
  for (const p of parts) {
    const k = core(p.part_no);
    if (!k) continue;
    const list = groups.get(k) ?? [];
    list.push(p);
    groups.set(k, list);
  }

  /* how often each code is actually used, to break a tie */
  const used = new Map<string, number>();
  for (const r of await store.query<{ part_no: string; n: number }>(
    "SELECT part_no, COUNT(*) AS n FROM movements GROUP BY part_no")) {
    used.set(r.part_no, Number(r.n));
  }

  /* The cleanest code wins: fewest marks that are not a letter or a digit,
     then the one the business actually moves, then the shortest. A code
     somebody has to type should be the one without the stray dot in it. */
  const pick = (list: Array<{ part_no: string }>) =>
    [...list].sort((a, b) =>
      dirt(a.part_no) - dirt(b.part_no)
      || (used.get(b.part_no) ?? 0) - (used.get(a.part_no) ?? 0)
      || a.part_no.length - b.part_no.length
      || a.part_no.localeCompare(b.part_no))[0].part_no;

  const merges: Array<{ keep: string; drop: string[]; name: string }> = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const keep = pick(list);
    merges.push({ keep, drop: list.map((p) => p.part_no).filter((c) => c !== keep),
                  name: list.find((p) => p.part_no === keep)!.name });
  }
  merges.sort((a, b) => a.keep.localeCompare(b.keep));

  const dropped = merges.flatMap((m) => m.drop);
  if (dropped.length === 0) { console.log("No part number is held under more than one code."); await store.close(); return; }

  console.log(`${merges.length} part numbers are held under ${merges.length + dropped.length} codes.\n`);
  for (const m of merges) {
    console.log(`  ${m.keep.padEnd(18)} <- ${m.drop.join(", ").padEnd(34)} ${m.name.slice(0, 30)}`);
  }

  /* what moves */
  const marks = dropped.map(() => "?").join(",");
  const stock = await store.query<{ n: number; units: number | null }>(
    `SELECT COUNT(*) AS n, SUM(on_hand) AS units FROM stock_lines WHERE part_no IN (${marks})`, dropped);
  const moves = await store.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM movements WHERE part_no IN (${marks})`, dropped);
  console.log(`\n${Number(stock[0]?.n ?? 0)} stock lines (${Number(stock[0]?.units ?? 0)} units) and `
    + `${Number(moves[0]?.n ?? 0)} movements move onto the code that wins.`);

  if (!apply) {
    console.log("\nNothing was changed. Add --apply to do it.");
    await store.close();
    return;
  }

  let folded = 0;
  for (const m of merges) {
    for (const drop of m.drop) {
      /* --- stock: one shelf, so the balances add up ------------------- */
      const lines = await store.query<Row>(
        "SELECT * FROM stock_lines WHERE part_no = ?", [drop]);
      for (const l of lines) {
        const loc = String(l.location_code);
        const mine = await store.one<Row>(
          "SELECT * FROM stock_lines WHERE part_no = ? AND location_code = ?", [m.keep, loc]);
        if (!mine) {
          await store.run("UPDATE stock_lines SET part_no = ? WHERE id = ?", [m.keep, Number(l.id)]);
          continue;
        }
        const add = (a: unknown, b: unknown) => Number(a ?? 0) + Number(b ?? 0);
        const later = (a: unknown, b: unknown) =>
          !a ? (b ?? null) : !b ? a : (String(a) > String(b) ? a : b);
        const bigger = (a: unknown, b: unknown) =>
          a === null || a === undefined ? (b ?? null)
          : b === null || b === undefined ? a : Math.max(Number(a), Number(b));
        await store.run(
          `UPDATE stock_lines SET on_hand = ?, on_order = ?, allocated = ?, min_shelf = ?, max_shelf = ?,
                  carries = ?, as_of = ?, last_demand_on = ?, last_receipt_on = ?, counted_on = ?
            WHERE id = ?`,
          [add(mine.on_hand, l.on_hand), add(mine.on_order, l.on_order), add(mine.allocated, l.allocated),
           bigger(mine.min_shelf, l.min_shelf) as Param, bigger(mine.max_shelf, l.max_shelf) as Param,
           Number(mine.carries) === 1 || Number(l.carries) === 1 ? 1 : 0,
           later(mine.as_of, l.as_of) as Param,
           later(mine.last_demand_on, l.last_demand_on) as Param,
           later(mine.last_receipt_on, l.last_receipt_on) as Param,
           later(mine.counted_on, l.counted_on) as Param,
           Number(mine.id)]);
        await store.run("DELETE FROM stock_lines WHERE id = ?", [Number(l.id)]);
      }

      /* --- the month totals, same shape ------------------------------- */
      const facts = await store.query<Row>("SELECT * FROM fact_month WHERE part_no = ?", [drop]);
      for (const f of facts) {
        const mine = await store.one<Row>(
          "SELECT * FROM fact_month WHERE month = ? AND part_no = ? AND location_code = ?",
          [String(f.month), m.keep, String(f.location_code)]);
        if (!mine) {
          await store.run("UPDATE fact_month SET part_no = ? WHERE id = ?", [m.keep, Number(f.id)]);
          continue;
        }
        const s = (a: unknown, b: unknown) => Number(a ?? 0) + Number(b ?? 0);
        await store.run(
          `UPDATE fact_month SET hits = ?, units = ?, value = ?, cost_value = ?, receipts = ?,
                  returns_units = ?, stockout_days = ? WHERE id = ?`,
          [s(mine.hits, f.hits), s(mine.units, f.units), s(mine.value, f.value),
           s(mine.cost_value, f.cost_value), s(mine.receipts, f.receipts),
           s(mine.returns_units, f.returns_units), s(mine.stockout_days, f.stockout_days),
           Number(mine.id)]);
        await store.run("DELETE FROM fact_month WHERE id = ?", [Number(f.id)]);
      }

      /* --- everything else just points at the winner ------------------ */
      for (const table of REPOINT) {
        await store.run(`UPDATE ${table} SET part_no = ? WHERE part_no = ?`, [m.keep, drop]);
      }
      /* a saved list must not end up holding the same part twice */
      await store.run(
        `DELETE FROM sku_list_items WHERE part_no = ? AND list_code IN
           (SELECT list_code FROM sku_list_items WHERE part_no = ?)`, [drop, m.keep]);
      await store.run("UPDATE sku_list_items SET part_no = ? WHERE part_no = ?", [m.keep, drop]);
      await store.run("UPDATE unmatched_items SET matched_part = ? WHERE matched_part = ?", [m.keep, drop]);
      await store.run("UPDATE unmatched_items SET suggested_part = ? WHERE suggested_part = ?", [m.keep, drop]);

      /* --- the code itself: kept, and pointed at the one that won ----- */
      await store.run(
        "UPDATE parts SET status = 'superseded', superseded_by = ? WHERE part_no = ?", [m.keep, drop]);
      /* anything that superseded the dropped code now supersedes the winner */
      await store.run(
        "UPDATE parts SET superseded_by = ? WHERE superseded_by = ? AND part_no <> ?",
        [m.keep, drop, drop]);
      folded++;
    }
  }

  /* The plan was built per code. Every quantity in it is now wrong, and a
     plan for a code that is superseded reads as a real figure on the board. */
  await store.run(`DELETE FROM plan_lines WHERE part_no IN (${marks})`, dropped);

  const note = `Folded ${folded} duplicate part codes into ${merges.length} numbers. `
    + merges.map((m) => `${m.drop.join("+")}->${m.keep}`).join(" ");
  await store.run(
    `INSERT INTO imports (kind, filename, at, by_name, rows_in, rows_accepted, rows_rejected, state, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)`,
    ["merge_parts", "duplicate part codes", Date.now(), "Merge script",
     folded + merges.length, folded, 0, note.slice(0, 8000)]);

  console.log(`\nFolded ${folded} codes into ${merges.length} part numbers.`);
  console.log("The reorder plan for those parts was cleared — run it again from the reorder sheet.");
  await store.close();
}

await main();
