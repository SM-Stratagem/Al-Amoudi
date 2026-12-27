/** Loading Al Amoudi's reports into the database. */
import "./test-db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCtx } from "./ctx.ts";
import { loadLedger, loadSalesReport, type Ledger } from "./amoudi.ts";
import { rebuildFactMonth } from "./ingest.ts";

test("the sales report's markup prices the ledger's sales, and leaves a real price alone", async () => {
  const { store } = await buildCtx();
  const ledger: Ledger = {
    from: "2026-01-01", to: "2026-01-31", span: ["2026-01-05", "2026-01-05"], rows: 3, moves: 1,
    parts: [{ code: "P1", name: "OIL FILTER", partNo: "MK-1", brand: "", moves: [
      { date: "2026-01-05", type: "SALE", location: "ALA-01", docType: "CS", docNo: "1", party: "CASH ON HAND", cost: 10, qty: -1, balance: -1 },
    ] }],
  };
  const by = { filename: "t.xls", by: "test" };
  await loadLedger(store, ledger, by);

  /* The same part sold again that month, with its real price (a sales table, or Wisdom). */
  await store.run(
    `INSERT INTO movements (date, month, part_no, location_code, kind, qty, value, cost_value, source, ext_ref)
     VALUES ('2026-01-20', '2026-01', 'MK-1', 'ALA-01', 'sale', -1, 500, 300, 'file', 'real-1')`);
  await store.tx((t) => rebuildFactMonth(t, { months: ["2026-01"], locations: ["ALA-01"] }));

  await loadSalesReport(store, {
    from: "2026-01-01", to: "2026-01-31", mismatch: null,
    lines: [{ code: "014", name: "KHALID", location: "ALA-01", qty: 1, sales: 125, cost: 100 }],
    total: { qty: 1, sales: 125, cost: 100 },
  }, by);

  const f = await store.one<{ value: number }>(
    "SELECT value FROM fact_month WHERE month = '2026-01' AND part_no = 'MK-1' AND location_code = 'ALA-01'");
  /* The latest report held prices the ledger — the fixture's own may be later than this one. */
  const erp = await store.one<{ value: number }>("SELECT value FROM movements WHERE source = 'erp' AND part_no = 'MK-1'");
  assert.ok(Number(erp?.value) > 10, "the ledger's sale is priced above its cost of 10");
  assert.ok(Math.abs(Number(f?.value) - (Number(erp?.value) + 500)) < 0.01, "the ledger's priced sale plus the real 500");
});
